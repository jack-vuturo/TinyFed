/// <reference types="node" />
/**
 * Cross-checks the firmware's C core against the phone's TypeScript, using the
 * PC build of firmware/test/host.c:
 *   - the board's forward pass gives the same P(fall) as TensorFlow.js
 *   - a model upload encoded by the phone is accepted and installed by the board
 *   - event packets built by the board are reassembled correctly by the phone
 *   - the impact trigger fires where expected
 *
 *   gcc -std=c99 -O2 -o /tmp/ft_host ../firmware/test/host.c -lm
 *   npx tsx scripts/firmware-check.ts /tmp/ft_host
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ModelSpec } from '../src/lib/fed/model';
import { Classifier } from '../src/lib/fed/round';
import { tfReady } from '../src/lib/fed/tf';
import { makeRng, makeWearer, synthEventWindow } from '../src/lib/imu/synthetic';
import { CHANNELS, DEFAULT_INFO, EventAssembler, boardVersion, encodeModelUpload } from '../src/lib/protocol';

const host = process.argv[2];
if (!host) throw new Error('usage: firmware-check.ts <path to compiled host binary>');
const dir = mkdtempSync(join(tmpdir(), 'ft-'));
const file = (name: string) => join(dir, name);
const run = (...args: string[]) => execFileSync(host, args).toString().trim();
const bytesOf = (a: Float32Array | Int16Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
const framed = (packets: Uint8Array[]) => Buffer.concat(packets.map((p) => Buffer.concat([Buffer.of(p.length), p])));
const unframe = (buf: Buffer) => {
  const out: Uint8Array[] = [];
  for (let i = 0; i < buf.length; i += 1 + buf[i]) out.push(new Uint8Array(buf.subarray(i + 1, i + 1 + buf[i])));
  return out;
};

const spec: ModelSpec = {
  name: 'check',
  input: { window: 100, channels: 6, sample_rate_hz: 50, channel_scale: [4, 4, 4, 500, 500, 500] },
  labels: ['not_fall', 'fall'],
  layers: [
    { type: 'conv1d', filters: 8, kernel: 5, stride: 2, activation: 'relu' },
    { type: 'conv1d', filters: 16, kernel: 5, stride: 2, activation: 'relu' },
    { type: 'global_avg_pool1d' },
    { type: 'dense', units: 16, activation: 'relu' },
    { type: 'dense', units: 'num_labels', activation: 'softmax' },
  ],
  detection: { alert_threshold: 0.5 },
  training: { optimizer: 'adam', learning_rate: 0.01, epochs: 1, batch_size: 16, min_samples: 1 },
};

/** Quantise to the int16 the board works in, and back to what the phone would decode. */
function quantise(window: Float32Array) {
  const raw = new Int16Array(window.length);
  const back = new Float32Array(window.length);
  for (let i = 0; i < window.length; i++) {
    const lsb = i % CHANNELS < 3 ? DEFAULT_INFO.accelLsbPerG : DEFAULT_INFO.gyroLsbPerDps;
    raw[i] = Math.max(-32768, Math.min(32767, Math.round(window[i] * lsb)));
    back[i] = raw[i] / lsb;
  }
  return { raw, back };
}

async function main() {
  await tfReady();
  const rng = makeRng(7);
  const wearer = makeWearer(rng);

  // 1. Forward pass: board vs TensorFlow.js, over several random models and windows.
  let worst = 0;
  for (let trial = 0; trial < 20; trial++) {
    const weights = Float32Array.from({ length: 1210 }, () => (rng() - 0.5) * 1.5);
    const { raw, back } = quantise(synthEventWindow(trial % 2 ? 'fall' : 'bump', 100, 50, wearer, rng));
    writeFileSync(file('w.bin'), bytesOf(weights));
    writeFileSync(file('win.bin'), bytesOf(raw));
    const board = Number(run('predict', file('w.bin'), file('win.bin')));
    const classifier = new Classifier(spec, weights);
    const phone = classifier.score(back);
    classifier.dispose();
    worst = Math.max(worst, Math.abs(board - phone));
  }
  assert.ok(worst < 1e-4, `board and phone disagree by ${worst}`);
  console.log(`forward pass: board matches TensorFlow.js (largest difference ${worst.toExponential(1)})`);

  // 2. Model upload: phone encodes, board installs, then scores with the new model.
  const weights = Float32Array.from({ length: 1210 }, () => (rng() - 0.5) * 1.5);
  const { raw, back } = quantise(synthEventWindow('fall', 100, 50, wearer, rng));
  writeFileSync(file('win.bin'), bytesOf(raw));
  const commands = encodeModelUpload(70000, weights, 0.5);
  assert.ok(commands.every((c) => c.length <= 20), 'a command exceeds the default BLE payload');
  writeFileSync(file('up.framed'), framed(commands));
  const classifier = new Classifier(spec, weights);
  const expectedScore = Math.round(classifier.score(back) * 255);
  classifier.dispose();
  const [result, version, threshold, score] = run('upload', file('up.framed'), file('win.bin')).split(' ').map(Number);
  assert.deepEqual([result, version, threshold], [1, boardVersion(70000), 128]);
  assert.ok(Math.abs(score - expectedScore) <= 1, `score ${score} vs ${expectedScore}`);
  console.log(`model upload: ${commands.length} writes accepted, board scores with the new weights`);

  // A corrupted or incomplete upload must leave the board without the new model.
  const corrupt = commands.map((c) => c.slice());
  corrupt[5][4] ^= 0xff;
  writeFileSync(file('bad.framed'), framed(corrupt));
  assert.equal(run('upload', file('bad.framed'), file('win.bin')).split(' ')[1], '0');
  writeFileSync(file('short.framed'), framed([...commands.slice(0, 100), commands[commands.length - 1]]));
  assert.equal(run('upload', file('short.framed'), file('win.bin')).split(' ')[1], '0');
  console.log('model upload: corrupted and incomplete uploads are rejected');

  // 3. Event packets: board builds them, phone reassembles them.
  run('event', file('win.bin'), file('ev.framed'));
  const packets = unframe(readFileSync(file('ev.framed')));
  assert.equal(packets.length, 68);
  const inOrder = new EventAssembler();
  const event = packets.map((p) => inOrder.accept(p, DEFAULT_INFO)).find(Boolean)!;
  assert.deepEqual(
    { id: event.boardEventId, v: event.modelVersion, alert: event.alert, age: event.ageSeconds, score: Math.round(event.score * 255) },
    { id: 7, v: 42, alert: true, age: 3, score: 200 },
  );
  assert.deepEqual(event.window, back);
  // Lose the header and two data packets, then resend everything: one event, same content.
  const lossy = new EventAssembler();
  const first = packets.filter((_, i) => ![0, 13, 67].includes(i)).map((p) => lossy.accept(p, DEFAULT_INFO));
  assert.ok(first.every((e) => e === null) && lossy.pending);
  const second = packets.map((p) => lossy.accept(p, DEFAULT_INFO)).filter(Boolean);
  assert.equal(second.length, 1);
  assert.deepEqual(second[0]!.window, back);
  console.log('event transfer: 68 packets reassemble exactly, including after loss and resend');

  // 4. Trigger: impacts at samples 300 and 360 (ignored, too soon) and 700.
  const total = 900;
  const stream = new Int16Array(total * CHANNELS);
  for (let i = 0; i < total; i++) stream[i * CHANNELS + 2] = 8192; // 1 g at rest
  for (const at of [300, 360, 700]) stream[at * CHANNELS + 1] = 3 * 8192;
  stream[20 * CHANNELS] = 3 * 8192; // too early: not enough history yet
  writeFileSync(file('s.bin'), bytesOf(stream));
  assert.deepEqual(run('detect', file('s.bin'), String(total), file('d.bin')).split('\n').map(Number), [349, 749]);
  const windows = new Int16Array(new Uint8Array(readFileSync(file('d.bin'))).buffer);
  assert.equal(windows[50 * CHANNELS + 1], 3 * 8192); // impact sits in the middle of the window
  assert.equal(windows[(100 + 50) * CHANNELS + 1], 3 * 8192);
  console.log('trigger: fires one second after each impact, impact centred, repeats suppressed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
