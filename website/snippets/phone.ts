import { FedServer } from '@fedtiny/phone';
import { createBleTransport } from '@fedtiny/phone/ble-plx';

// Events arrive whole, with the device's own score.
const device = await createBleTransport().connect(deviceId, {
  onEvent: (event) => askTheUser(event.payload, event.score),
  onDisconnect: () => reconnect(),
});

// One call per round: download, train on this phone, upload.
const server = new FedServer(url);
await server.register('my phone', 'android');
await server.round(async ({ spec, weights }) => ({
  weights: await train(spec, weights, labelledEvents),
  numSamples: labelledEvents.length,
}));

// Hand the new global model to the device.
const { version, weights } = await server.weights();
await device.uploadModel(version, weights);
