---
title: Simulated device
description: A TinyFed device in memory that speaks the real protocol, for demo modes and tests without hardware.
---

`SimulatedDevice` behaves like a board running the device library. It implements the same packet formats, the same staged model upload and the same pairing rules, behind the `Gatt` interface. `openLink` talks to it exactly as it would to hardware, so everything above the Bluetooth radio is exercised for real.

Use it for:

- A demo or practice mode in your app, so people can try it before they own a device.
- Automated tests of your app's event handling and model relay.
- Simulating many wearers against a real server.

## Create one

```ts
import { SimulatedDevice, openLink } from '@fedtiny/phone';

const device = new SimulatedDevice({ numParams: 3, eventBytes: 8 });

const link = await openLink(device, (event) => {
  console.log(event.score, event.ask, event.payload);
});
```

| Option | Meaning |
| ------ | ------- |
| `numParams` | The weight count, as compiled into real firmware |
| `eventBytes` | The size of every event payload |
| `appInfo` | Up to 12 application bytes for the info record |
| `pairing` | Use [pairing](/docs/pairing): the device belongs to the first phone that shows it a key |
| `onModel` | Called after a complete, verified upload has replaced the model |

## Play the sketch's part

Your code does what a sketch would do: decide when an event happens, fill its bytes and score it.

```ts
const payload = new Uint8Array(Float32Array.of(x, y).buffer);
device.emitEvent(payload, 0.8, 0x01);        // score 0..1, flags (bit 0 = ask)
```

After a model upload the device's state is readable, so your simulated "firmware" can score with the current weights:

```ts
const device = new SimulatedDevice({
  numParams, eventBytes,
  onModel: (d) => console.log('now running version', d.modelVersion),
});

const score = device.modelVersion ? myModel(device.weights, window) : 1;
```

| Member | Description |
| ------ | ----------- |
| `emitEvent(payload, score, flags, ageSeconds = 0, lose = [])` | Reports an event. `lose` drops those packet indexes, to exercise the phone's resend handling. |
| `weights` | The model in use. All zeros until one is uploaded. |
| `modelVersion` | `0` until a model is uploaded |
| `config` | The application bytes that arrived with the current model |
| `stream(bytes)` / `streamWanted` | The live stream |
| `disconnect()` | The phone went away: the next one has to show its key again |
| `reset()` | What a board's reset button does: no owner and no model |

## Wrap it in a transport

To use a simulated device where your app expects a `Transport`, wrap it. This is all the fall-detection app's practice sensor does:

```ts
import { type Transport, openLink } from '@fedtiny/phone';

function simulatedTransport(device: SimulatedDevice): Transport {
  return {
    available: true,
    scan: (onFound) => {
      onFound({ id: 'sim', name: 'Practice-0001', rssi: -50, pairing: true });
      return () => {};
    },
    connect: async (_id, { onEvent }, options) => {
      const link = await openLink(device, onEvent, { key: options?.key });
      return { ...link, disconnect: async () => { link.close(); device.disconnect(); } };
    },
    cancel: async () => {},
  };
}
```

## How faithful is it?

The simulator is a second implementation of the protocol, written in TypeScript. The device's real C core is kept honest separately: `lib/phone/scripts/device-check.ts` compiles `fedtiny_core.h` on a PC and checks it against the phone library byte for byte, including a corrupted upload and a resent event. See [Testing without hardware](/docs/testing).

What the simulator cannot tell you is anything about the radio: range, throughput, connection drops, or how long an upload takes on a real link.
