---
title: Phone library
description: The TypeScript package that links a phone to its device and to the server, and runs the training round between them.
---

`@fedtiny/phone` is the middle of a TinyFed system. It has two halves that do not depend on each other: a session with a **device**, and a session with the **server**. Your app sits between them, holding the labelled events.

The main entry point has no native and no machine-learning dependencies, so it runs in React Native, in Node and in a browser. Two optional entry points add them:

| Entry point | Adds | Needs |
| ----------- | ---- | ----- |
| `@fedtiny/phone` | Device link, server client, simulator | Nothing |
| `@fedtiny/phone/ble-plx` | A Bluetooth transport for React Native | `react-native-ble-plx` |
| `@fedtiny/phone/tfjs` | A ready-made trainer for [layer-spec](/docs/models#layer-specs) models | `@tensorflow/tfjs-core`, `-layers`, `-backend-cpu` |

## Install

The package is not on npm. Depend on it by path from a checkout of the repository:

```json package.json
{
  "dependencies": {
    "@fedtiny/phone": "file:../path/to/lib/phone"
  }
}
```

```text .npmrc
install-links=true
```

`install-links` makes npm copy the package instead of linking it, so Metro and Node resolve its dependencies from your app. Run `npm install` again after changing `lib/phone`. The package is TypeScript source, which Metro, `tsx` and bundlers consume directly.

## Talk to a device

```ts
import { createBleTransport } from '@fedtiny/phone/ble-plx';

const ble = createBleTransport();

// 1. Find it.
const stop = ble.scan(
  (found) => console.log(found.name, found.rssi, found.pairing),
  (message) => showError(message),
);

// 2. Connect. Events arrive whole.
const device = await ble.connect(found.id, {
  onEvent: (event) => saveForLabelling(event),
  onDisconnect: () => reconnect(),
});

console.log(device.info.modelVersion, device.info.numParams);
```

Each event your `onEvent` receives is complete:

| Field | Meaning |
| ----- | ------- |
| `payload` | The event's bytes exactly as the device stored them |
| `score` | The device's verdict, scaled to 0..1 |
| `ask` | The device wants this event labelled now |
| `flags` | All eight flag bits; bits 1 to 7 belong to your application |
| `modelVersion` | The model that produced the score; 0 means the device had none |
| `ageSeconds` | How long the event waited for a phone |
| `eventId` | The device's 8-bit counter |

To reconnect after a drop, connect with `wait: true`. The attempt then has no timeout and completes whenever the device is back in range:

```ts
await ble.connect(deviceId, handlers, { wait: true, key });
```

## Talk to the server

```ts
import { FedServer } from '@fedtiny/phone';

const server = new FedServer<MySpec>('https://my-server.example');

// Once per install. Store the token: it is shown only this once.
const { token } = await server.register('Sam’s phone', 'android');

// On later launches:
const server = new FedServer<MySpec>(url, storedToken);
```

A whole round is one call. `train` is your function:

```ts
const result = await server.round(async ({ version, spec, weights }) => {
  const trained = await myTraining(spec, weights, myLabelledEvents);
  return {
    weights: trained,
    numSamples: myLabelledEvents.length,
    metrics: { accuracy_after: 0.91 },
  };
});

if (result.server.aggregated) console.log('New version', result.server.current_version);
```

If another round closed while this phone was training, `round()` downloads the newer model and calls `train` once more.

## Relay a model to the device

```ts
const info = await server.modelInfo();
if (info.version !== lastVersionOnDevice) {
  const { version, weights } = await server.weights();
  await device.uploadModel(version, weights, {
    onProgress: (fraction) => setProgress(fraction),
  });
}
```

`uploadModel` resolves only after the device has confirmed it switched to the new version. It rejects if the weight count does not match the firmware or the device did not accept the upload.

A model travels four weights per Bluetooth write, so 1,200 weights take about 300 writes.

## Polling

The library does not run timers. Your app decides when to ask the server for a newer model and when to train. The fall-detection app checks every 30 seconds and trains a few seconds after each answer.

## iOS background

Pass a restore identifier to keep the connection when iOS closes the app in the background:

```ts
const ble = createBleTransport({ restoreStateIdentifier: 'my-app-ble' });
```

iOS then relaunches the app when the device sends something, and the library asks the device to repeat its last event. This needs the Bluetooth background mode in your app's configuration.

## Another Bluetooth stack

`createBleTransport` is a thin adapter. To use a different stack, implement the three-method `Gatt` interface over one connected device and pass it to `openLink`:

```ts
import { openLink, type Gatt } from '@fedtiny/phone';

const gatt: Gatt = {
  read: (characteristic) => myStack.read(characteristic),
  write: (characteristic, value) => myStack.writeWithResponse(characteristic, value),
  monitor: (characteristic, onValue) => myStack.subscribe(characteristic, onValue),
};
const link = await openLink(gatt, onEvent, { key });
```

Every type and function is listed in the [API reference](/docs/phone-api).
