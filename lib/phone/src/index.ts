/**
 * @fedtiny/phone: the phone in the middle of a FedTiny deployment.
 *
 *   device  <-- BLE: events up, models down -->  phone  <-- HTTP: weights -->  server
 *
 * - `openLink` / `Transport`: the session with a device.
 * - `FedServer`: the session with the server, including a whole training round.
 *
 * This entry point has no native or ML dependencies. Two optional ones do:
 *   `@fedtiny/phone/ble-plx`  a Transport for react-native-ble-plx
 *   `@fedtiny/phone/tfjs`     a ready-made trainer for layer-spec models in TensorFlow.js
 */
export * from './base64';
export * from './link';
export * from './protocol';
export * from './server';
export * from './sim';
export * from './transport';
