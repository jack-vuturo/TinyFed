/// <reference types="node" />
/**
 * The smallest FedTiny phone: two simulated phones, each with a simulated
 * device, learn y = 1 + 2x - 3x^2 together without sharing their data.
 *
 * It shows the three things an application supplies and nothing else:
 *   1. what an event's bytes mean        (here: one x and one y, as float32)
 *   2. how to train on labelled events   (here: plain gradient descent, no ML library)
 *   3. what to send the device with the weights (here: nothing)
 *
 *   python server.py &                                   # in this folder
 *   cd ../../lib/phone && npm install
 *   npx tsx ../../examples/minimal/phone.ts http://127.0.0.1:5001
 */
import assert from 'node:assert/strict';

import { DeviceEvent, FedServer, SimulatedDevice, Trainer, openLink } from '../../lib/phone/src/index';

type Spec = { name: string; learning_rate: number; steps: number };
const truth = (x: number) => 1 + 2 * x - 3 * x * x;
const predict = (w: Float32Array, x: number) => w[0] + w[1] * x + w[2] * x * x;

async function makePhone(url: string, name: string, xs: number[]) {
  const server = new FedServer<Spec>(url);
  await server.register(name, 'example');

  // The device reports events; the phone collects them as training data.
  const data: { x: number; y: number }[] = [];
  const device = new SimulatedDevice({ numParams: 3, eventBytes: 8 });
  const link = await openLink(device, (event: DeviceEvent) => {
    const [x, y] = new Float32Array(event.payload.buffer, event.payload.byteOffset, 2);
    data.push({ x, y });
  });
  for (const x of xs) device.emitEvent(new Uint8Array(Float32Array.of(x, truth(x)).buffer), 0, 0);

  // The application's whole training step.
  const train: Trainer<Spec> = async ({ spec, weights }) => {
    const w = weights.slice();
    for (let step = 0; step < spec.steps; step++) {
      const grad = [0, 0, 0];
      for (const { x, y } of data) {
        const error = predict(w, x) - y;
        [1, x, x * x].forEach((feature, i) => (grad[i] += (2 * error * feature) / data.length));
      }
      grad.forEach((g, i) => (w[i] -= spec.learning_rate * g));
    }
    const mse = data.reduce((sum, { x, y }) => sum + (predict(w, x) - y) ** 2, 0) / data.length;
    return { weights: w, numSamples: data.length, metrics: { mse } };
  };

  return { server, device, link, train };
}

async function main() {
  const url = process.argv[2] ?? 'http://127.0.0.1:5001';
  // Each phone only ever sees part of the curve.
  const phones = [
    await makePhone(url, 'left', [-1, -0.8, -0.6, -0.4, -0.2, 0]),
    await makePhone(url, 'right', [0, 0.2, 0.4, 0.6, 0.8, 1]),
  ];

  for (let round = 1; round <= 30; round++) {
    for (const phone of phones) await phone.server.round(phone.train);
    // Relay the new global model to each device, as an app would on its next poll.
    for (const phone of phones) {
      const { version, weights } = await phone.server.weights();
      await phone.link.uploadModel(version, weights);
    }
  }

  const [device] = phones.map((p) => p.device);
  console.log(`device runs model v${device.modelVersion}: y = ${[...device.weights].map((w) => w.toFixed(2)).join(', ')}`);
  [1, 2, -3].forEach((want, i) => assert.ok(Math.abs(device.weights[i] - want) < 0.15, `weight ${i} is ${device.weights[i]}`));
  assert.deepEqual([...phones[1].device.weights], [...device.weights]);
  console.log('both devices hold the federated model, close to y = 1 + 2x - 3x^2');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
