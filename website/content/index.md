---
title: Introduction
description: TinyFed is a library for federated learning on TinyML devices that reach the world through a phone.
---

A microcontroller can run a small model, but it cannot train one and it has no internet connection. A phone can do both, and it has a person who can say what just happened. TinyFed connects the three places the work has to happen:

```text
 TinyML device                    Phone                           Server
 lib/device  <--- Bluetooth --->  lib/phone  <----- HTTP ----->   lib/server
 events up, model weights down    label, train, relay             FedAvg, model registry
```

1. The device notices something and sends it to the phone as an **event**.
2. The phone gets the event labelled, by asking its user or however your app does it, and **trains** on its labelled events.
3. The phone sends only the resulting **weights** to the server, which averages the phones' weights into a new global model.
4. Each phone downloads the new model and writes it to its device.

Raw data stays on the phone. TinyFed treats the model as a flat array of float32 weights and an event as a block of bytes, so it works for any model that fits on the device, with any sensor.

## The three libraries

| Library | Language | What it is |
| ------- | -------- | ---------- |
| [Device](/docs/device) (`lib/device`) | C99 and C++ | An Arduino library: event delivery and staged model updates over Bluetooth LE |
| [Phone](/docs/phone) (`lib/phone`) | TypeScript | The package `@fedtiny/phone`: the device link, the server client and the training round |
| [Server](/docs/server) (`lib/server`) | Python | The package `fedtiny`: a Flask server with a model registry, FedAvg rounds and a dashboard |

Two examples use all three: [Minimal](/docs/examples/minimal), about 150 lines in total, and [Fall detection](/docs/examples/fall-detection), a complete app with firmware, an Expo phone app and a server.

!!! note "A note on names"
    The project is called TinyFed. Its packages and identifiers were written under the earlier name and still read `fedtiny`, `@fedtiny/phone` and `FedTiny.h`. Use those spellings in code.

## What you write, and what TinyFed does

| Part | You supply | TinyFed handles |
| ---- | ---------- | --------------- |
| **Device** | The model's forward pass, when to raise an event, what bytes go in it | Advertising, the Bluetooth service, chunked event delivery with resend, holding an event until a phone is in range, receiving a model in pieces and switching to it only if it arrived whole |
| **Phone** | How to decode an event, how to get a label, a `train` function | Scanning, connecting and reconnecting, reassembling events, uploading models and confirming them, registering with the server, the download-train-upload round, retrying when a round moved on |
| **Server** | The initial weights and a JSON spec for your phones | Phone enrolment and tokens, validating and storing updates, sample-weighted averaging with clipping, versioning, the dashboard |

## When TinyFed fits

TinyFed is a good fit when:

- The device is too small to train on, but can run inference. The model has at most 65,535 weights.
- Each device has a phone nearby that belongs to the same person.
- Labels come from the phone: a person answering a prompt, or something else the phone can observe.
- You want the training data to stay on the phone that collected it.

It is the wrong tool when devices have their own internet connection and enough memory to train, or when you need cryptographic privacy guarantees. Read [Limits](/docs/limits) before you commit to it.

!!! warning "Tested in simulation only"
    The firmware logic is checked on a PC against the phone code, and the example app runs against a simulated device. Nothing in this repository has been run on a physical board and phone yet. See [Testing without hardware](/docs/testing) for what the checks do cover.

## Where to go next

- [Quickstart](/docs/quickstart): run a server and two simulated phones on your own machine.
- [How a round works](/docs/rounds): the full loop, including what happens when things go wrong.
- [Flash a board](/docs/flash): put the firmware on an Arduino Nano 33 BLE Sense with one command.
