import { ModelSpec } from '../fed/model';
import { Classifier } from '../fed/round';
import { tfReady } from '../fed/tf';
import { DEFAULT_INFO, boardVersion } from '../protocol';
import { makeRng, makeWearer, synthEventWindow, synthSample } from './synthetic';
import { ImuTransport } from './types';

export const DEMO_DEVICE_ID = 'demo';

// A real board has the architecture compiled in; the demo borrows the spec.
let spec: ModelSpec | null = null;
export function setDemoSpec(next: ModelSpec | null) {
  spec = next;
}

/** A simulated board, so the app can be tried without hardware. */
export const demoTransport: ImuTransport = {
  available: true,
  scan: () => () => {},
  cancel: async () => {},
  connect: async (_id, { stream, onEvent }) => {
    const rng = makeRng(Date.now());
    const wearer = makeWearer(rng);
    const rate = DEFAULT_INFO.sampleRateHz;
    let timer: ReturnType<typeof setInterval> | null = null;
    let model: { version: number; classifier: Classifier; threshold: number } | null = null;
    let eventId = 0;

    return {
      info: { ...DEFAULT_INFO },
      disconnect: async () => {
        if (timer) clearInterval(timer);
        model?.classifier.dispose();
      },
      setLive: async (on) => {
        if (timer) clearInterval(timer);
        timer = null;
        if (!on) return;
        const started = Date.now();
        let sent = 0;
        timer = setInterval(() => {
          // Timers are coarse, so emit however many samples are due.
          const due = Math.min(Math.floor(((Date.now() - started) * rate) / 1000), sent + 25);
          for (; sent < due; sent++) stream.push(synthSample(sent / rate, wearer, rng));
        }, 1000 / rate);
      },
      uploadModel: async (serverVersion, weights, alertThreshold, onProgress) => {
        if (!spec) throw new Error('The demo board has no model description yet.');
        await tfReady();
        for (const fraction of [0.3, 0.7, 1]) {
          await new Promise((r) => setTimeout(r, 150));
          onProgress(fraction);
        }
        model?.classifier.dispose();
        model = { version: boardVersion(serverVersion), classifier: new Classifier(spec, weights.slice()), threshold: alertThreshold };
      },
      simulate: (kind) => {
        const window = synthEventWindow(kind, spec?.input.window ?? 100, rate, wearer, rng);
        // Like the firmware: with no model, every impact is treated as a possible fall.
        const score = model ? model.classifier.score(window) : 1;
        onEvent({
          boardEventId: eventId++ & 255,
          modelVersion: model?.version ?? 0,
          score,
          alert: !model || score >= model.threshold,
          ageSeconds: 0,
          window,
        });
      },
    };
  },
};
