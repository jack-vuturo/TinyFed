---
title: Pairing
description: Optional pairing makes a device belong to one phone, so two people's devices never get mixed up.
---

Without pairing, a TinyFed device serves any phone that connects. That is fine on a bench. In a room with several devices and several phones it is not: a phone could collect another person's events and train on them. Pairing gives each device one owner.

!!! warning "Pairing is not security"
    The Bluetooth link is not encrypted and the key travels in the clear. Pairing stops mix-ups between devices. It does not stop someone who is deliberately listening.

## How it works

Each phone makes up an 8-byte key once and keeps it. A device is always in one of three states:

| State | Meaning | What the device does |
| ----- | ------- | -------------------- |
| **Pairing mode** | No phone owns it | Says so in its advertisement. The first phone to send a key becomes the owner. |
| **Locked** | Owned, and no phone has proved itself on this connection | Sends no events and accepts no models. Drops the connection after 5 seconds. |
| **Unlocked** | The connected phone sent the owner's key | Serves that phone normally. |

A reset of the device, or the owner's **forget** command, returns it to pairing mode.

## Turn it on

On the device, call `enablePairing()` before `begin()`:

```cpp
FedTinyDevice fed(model, event, sizeof(event));

void setup() {
  FEDTINY_MODEL_INIT(&model, net, NUM_PARAMS);
  fed.enablePairing();
  fed.onPairingChanged([](bool paired) { digitalWrite(LED_BUILTIN, paired); });
  fed.begin("MyDevice");
}
```

On the phone, make a key once, store it, and pass it whenever you connect:

```ts
import { makePairingKey, NotOwnerError } from '@fedtiny/phone';

const key = (await loadKey()) ?? (await saveKey(makePairingKey()));

try {
  const device = await ble.connect(deviceId, handlers, { key });
} catch (e) {
  if (e instanceof NotOwnerError) showMessage('That device is paired with another phone.');
}
```

The same key claims a device in pairing mode and unlocks a device the phone already owns, so the app does not need to know which case it is in.

## Finding devices to pair

While scanning, each found device has a `pairing` field. It is `true` when the device will accept this phone: it is in pairing mode, or it does not use pairing at all. Show only those when the user is setting up a new device.

```ts
const stop = ble.scan((found) => {
  if (found.pairing) addToList(found);
}, showError);
```

## Forgetting

Either side can end the relationship:

```ts
await device.forget();   // phone: the device returns to pairing mode and disconnects
```

```cpp
fed.forgetOwner();       // device: for a button, say
```

## Surviving a restart

The owner is kept in RAM, like the model. A sketch that wants to stay with its phone across a restart can save `fed.ownerKey()` somewhere that survives one and hand it back:

```cpp
fed.enablePairing(savedKeyOrNull);   // 8 bytes, or nullptr for pairing mode
```

The fall-detection firmware does this with memory that survives a press of the reset button but not a loss of power. See [its page](/docs/examples/fall-detection#the-button).

## On the wire

Pairing uses two commands on the control characteristic and one byte of the info record. The details are in the [Bluetooth protocol](/docs/protocol#pairing).
