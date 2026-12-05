import { FedServer } from '@fedtiny/phone';
import { createBleTransport } from '@fedtiny/phone/ble-plx';

const device = await createBleTransport().connect(deviceId, {
  onEvent: (event) => askTheUser(event.payload, event.score),
  onDisconnect: () => reconnect(),
});
// ---
const server = new FedServer(url);
await server.register('my phone', 'android');
await server.round(async ({ spec, weights }) => ({
  weights: await train(spec, weights, labelledEvents),
  numSamples: labelledEvents.length,
}));
// ---
const { version, weights } = await server.weights();
await device.uploadModel(version, weights);
