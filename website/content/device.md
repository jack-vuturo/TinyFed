---
title: Device library
description: The Arduino library that reports events to a phone and receives new model weights over Bluetooth LE.
---

`lib/device` is an Arduino library with two layers. `FedTiny.h` is a C++ wrapper for boards that use the ArduinoBLE library. `fedtiny_core.h` underneath it is plain C99 with no Arduino dependency: the packet formats and the model-upload state machine, for other Bluetooth stacks and for testing on a PC.

## Install

The quickest route is [`tinyfed flash`](/docs/flash), which compiles against `lib/device` directly and installs nothing.

For the Arduino IDE, choose **Sketch > Include Library > Add .ZIP Library** with a zip of the `lib/device` folder, or copy the folder to `Arduino/libraries/FedTiny`. Install **ArduinoBLE** as well.

## A complete sketch

```cpp MySketch.ino
#include <FedTiny.h>

#define NUM_PARAMS 3
#define EVENT_BYTES 8

FEDTINY_MODEL_BUFFERS(net, NUM_PARAMS);     // weights, staging area, receive bitmap
fedtiny_model_t model;
uint8_t event[EVENT_BYTES];
FedTinyDevice fed(model, event, sizeof(event));

void setup() {
  FEDTINY_MODEL_INIT(&model, net, NUM_PARAMS);
  if (!fed.begin("MyDevice")) {             // advertises as MyDevice-XXXX
    while (true) delay(1000);               // Bluetooth failed to start
  }
}

void loop() {
  fed.poll();                               // every pass, without long delays
  if (somethingHappened() && !fed.eventBusy()) {
    fillEvent(fed.eventBuffer());
    uint8_t score = model.version ? myModel(model.weights, event) : 255;
    fed.sendEvent(score, score > 128 ? FEDTINY_FLAG_ASK : 0);
  }
}
```

Three parts are yours: `somethingHappened()` is the trigger, `fillEvent()` writes the bytes, and `myModel()` is the forward pass over `model.weights`.

## The model

`fedtiny_model_t` holds the running model and any upload in progress.

| Field | Meaning |
| ----- | ------- |
| `weights` | The model in use: `num_params` floats. Read these in your forward pass. |
| `num_params` | The weight count the firmware was built for |
| `version` | The version in use. `0` means no model has been uploaded yet. |
| `config`, `config_len` | Up to 15 application bytes that arrived with the weights |

`FEDTINY_MODEL_BUFFERS(name, n)` declares the three static buffers a model of `n` weights needs, and `FEDTINY_MODEL_INIT(&model, name, n)` wires them up. Memory use is `8 × n` bytes for the two weight arrays plus `n / 8` for the receive bitmap.

!!! note "Models live in RAM"
    After a power cycle `model.version` is 0 until a phone uploads again. Decide what your sketch does with no model. Asking about every event is a reasonable default.

## Events

An event is a fixed-size block of bytes, the size you passed to the constructor, at most 4,590 bytes.

```cpp
if (!fed.eventBusy()) {
  memcpy(fed.eventBuffer(), &reading, sizeof(reading));
  fed.sendEvent(score, FEDTINY_FLAG_ASK);
}
```

- **score** is 0 to 255 and arrives on the phone scaled to 0..1.
- **flags** bit 0 (`FEDTINY_FLAG_ASK`) asks for a label now. Bits 1 to 7 are yours.
- The event is kept until a phone has received it. A newer event replaces one that is waiting, but not one that is partway through being sent, which is what `eventBusy()` reports.
- `poll()` sends one packet at a time, at least 20 ms apart, by default. `setPacketsPerPoll(n)` and `setPacketGapMs(ms)` change that. Packets written back to back were lost on the way to an iPhone.

## Reacting to a new model

```cpp
fed.onModelUpdated([](const fedtiny_model_t &m) {
  threshold = m.config_len ? m.config[0] : 128;
});
```

The callback runs after a complete, verified model has replaced the old one. You never see a half-written model.

## Live stream

For showing live sensor data on the phone's screen, there is an unacknowledged stream of packets up to 20 bytes each. It is separate from events and carries whatever you like.

```cpp
if (fed.streamWanted()) fed.stream(packet, sizeof(packet));
```

`streamWanted()` is true only while a phone is subscribed, so the sketch can skip building packets otherwise.

## Application info

`begin()` takes up to 12 bytes that the phone reads when it connects. Use them for whatever the app needs to decode events: sensor scales, a sample rate, a firmware variant.

```cpp
const uint8_t info[] = {50, 0, 0x00, 0x20};   // your own layout
fed.begin("MyDevice", info, sizeof(info));
```

## Reference

`FedTinyDevice(model, eventBuffer, eventBytes)` constructs the device. Use one per sketch.

| Method | Description |
| ------ | ----------- |
| `bool begin(namePrefix, appInfo = nullptr, appInfoLen = 0)` | Starts Bluetooth and advertises as `<prefix>-XXXX`. Returns `false` if the radio did not start or the event size is too large. |
| `void poll()` | Services Bluetooth and sends pending event packets. Call every pass of `loop()`. |
| `bool connected()` | A phone is connected |
| `bool ready()` | A phone this device serves is connected: any phone without pairing, the owner with it |
| `const char *name()` | The advertised name |
| `uint8_t *eventBuffer()` / `uint16_t eventBytes()` | The event buffer and its size |
| `bool eventBusy()` | An event is partway through being sent |
| `bool sendEvent(score, flags)` | Queues the event in the buffer. Returns `false` while busy. |
| `bool sendEvent(payload, score, flags)` | Copies `payload` into the buffer, then queues it |
| `void setPacketsPerPoll(n)` | Event packets sent at a time. Default 1. |
| `void setPacketGapMs(ms)` | Shortest gap between event packets. Default 20 ms. |
| `bool streamWanted()` / `void stream(data, len)` | The live stream |
| `void onModelUpdated(callback)` | Called after a verified model replaces the old one |
| `void enablePairing(ownerKey = nullptr)` | Call before `begin()`. See [Pairing](/docs/pairing). |
| `bool pairingMode()` | Pairing is on and no phone owns the device |
| `const uint8_t *ownerKey()` | The owner's 8-byte key, or `nullptr` |
| `void forgetOwner()` | Returns to pairing mode and drops the phone |
| `void onPairingChanged(callback)` | Called with `true` when claimed, `false` when forgotten |

## Using the C core directly

`fedtiny_core.h` is header-only and needs nothing but `<stdint.h>`, `<stdbool.h>` and `<string.h>`. On another Bluetooth stack you provide the four characteristics and call:

| Function | When |
| -------- | ---- |
| `fedtiny_info(out, &model, eventBytes, appInfo, appInfoLen)` | To build the info record the phone reads |
| `fedtiny_event_packets(payloadBytes)` and `fedtiny_event_packet(...)` | To split an event into notifications |
| `fedtiny_control(&model, data, len)` | On every write to the control characteristic. Returns `FEDTINY_COMMITTED` when a model has been installed and `FEDTINY_RESEND` when the phone wants the last event again. |
| `fedtiny_upload_abort(&model)` | When the phone disconnects |
| `fedtiny_pairing_*` | If you use pairing |

`lib/device/test/host.c` drives these functions from a PC and is the best worked example. The wire formats are in the [Bluetooth protocol](/docs/protocol).
