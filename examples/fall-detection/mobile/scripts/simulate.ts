/// <reference types="node" />
/**
 * Simulates the whole feedback loop against a running server, using the exact
 * training code the app ships:
 *
 *   impact -> board scores it with the current global model -> if it alerts, the
 *   wearer answers "Did you fall?" -> the phone trains on its answered events ->
 *   the server averages -> every board gets the new model.
 *
 * Quiet events are only labelled when the wearer notices a missed fall, so the
 * model sees exactly the biased feedback a real deployment would.
 *
 *   npx tsx scripts/simulate.ts [serverUrl] [phones] [rounds] [noise] [wrongAnswers]
 *
 * noise adds sensor noise to every sample of every window, training and held-out
 * alike: its value is the standard deviation in g on the accelerometer, and 60
 * times that in deg/s on the gyroscope. wrongAnswers is the share of answers the
 * wearer gets wrong (taps the wrong button). Both default to 0.
 */
import { FedServer } from '@fedtiny/phone';
import { Classifier, LabelledWindow, classifierTrainer, tfReady } from '@fedtiny/phone/tfjs';

import { FallSpec } from '../src/lib/fall/codec';
import { EventKind, makeRng, makeWearer, synthEventWindow } from '../src/lib/fall/synthetic';

const [url = 'http://127.0.0.1:5000', phonesArg = '4', roundsArg = '8', noiseArg = '0', wrongArg = '0'] =
  process.argv.slice(2);
const NOISE = Number(noiseArg);
const WRONG_RATE = Number(wrongArg);
const EVENTS_PER_ROUND = 12;
const ANSWER_RATE = 0.9; // prompts the wearer actually answers
const NOTICE_RATE = 0.5; // missed falls the wearer goes back and marks

async function main() {
  await tfReady();
  const info = await new FedServer<FallSpec>(url).modelInfo();
  const { labels, input, detection } = info.spec;
  const [NOT_FALL, FALL] = labels;
  const noiseRng = makeRng(4242);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - noiseRng())) * Math.cos(2 * Math.PI * noiseRng());
  const make = (kind: EventKind, wearer: ReturnType<typeof makeWearer>, rng: () => number) => {
    const data = synthEventWindow(kind, input.window, input.sample_rate_hz, wearer, rng);
    if (NOISE > 0) for (let i = 0; i < data.length; i++) data[i] += gauss() * NOISE * (i % input.channels < 3 ? 1 : 60);
    return data;
  };
  console.log(`server v${info.version}, ${info.num_params} params, averaging every ${info.min_clients} phones`);
  if (NOISE > 0 || WRONG_RATE > 0)
    console.log(`sensor noise ${NOISE} g / ${NOISE * 60} deg/s, ${Math.round(WRONG_RATE * 100)}% of answers wrong`);

  const enrol = async (i: number) => {
    const server = new FedServer<FallSpec>(url);
    await server.register(`sim-phone-${i + 1}`, 'simulation', process.env.FED_ENROLL_KEY ?? '');
    return server;
  };
  const phones = await Promise.all(
    Array.from({ length: Number(phonesArg) }, async (_, i) => {
      const rng = makeRng(100 + i);
      return {
        rng,
        wearer: makeWearer(rng),
        fallRate: 0.1 + 0.07 * i, // some wearers fall more than others
        server: await enrol(i),
        labelled: [] as LabelledWindow[],
      };
    }),
  );

  // Wearers no phone has seen, to measure the global model.
  const heldRng = makeRng(999);
  const held = Array.from({ length: 200 }, (_, i) => {
    const kind: EventKind = i % 2 ? 'fall' : 'bump';
    return { kind, data: make(kind, makeWearer(heldRng), heldRng) };
  });
  const globalModel = async () => new Classifier(info.spec, (await new FedServer(url).weights()).weights);
  const report = async (name: string) => {
    const model = await globalModel();
    const alerts = (kind: EventKind) =>
      held.filter((e) => e.kind === kind && model.score(e.data) >= detection.alert_threshold).length;
    console.log(`${name}: catches ${alerts('fall')}% of falls, alerts on ${alerts('bump')}% of harmless impacts`);
    model.dispose();
  };

  await report('before any answers');
  for (let round = 1; round <= Number(roundsArg); round++) {
    const board = await globalModel(); // what every board is running this round
    let asked = 0;
    for (const phone of phones) {
      for (let n = 0; n < EVENTS_PER_ROUND; n++) {
        const kind: EventKind = phone.rng() < phone.fallRate ? 'fall' : 'bump';
        const data = make(kind, phone.wearer, phone.rng);
        const truth = kind === 'fall' ? FALL : NOT_FALL;
        const answer = phone.rng() < WRONG_RATE ? (truth === FALL ? NOT_FALL : FALL) : truth;
        if (board.score(data) >= detection.alert_threshold) {
          asked++;
          if (phone.rng() < ANSWER_RATE) phone.labelled.push({ label: answer, data });
        } else if (kind === 'fall' && phone.rng() < NOTICE_RATE) {
          phone.labelled.push({ label: FALL, data });
        }
      }
    }
    board.dispose();
    let version = info.version;
    for (const phone of phones) {
      if (phone.labelled.length < info.spec.training.min_samples) continue;
      version = (await phone.server.round(classifierTrainer(phone.labelled))).server.current_version;
    }
    const prompts = `${asked} prompts for ${phones.length * EVENTS_PER_ROUND} impacts`;
    await report(`round ${round} (${prompts}) -> v${version}`);
  }
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
