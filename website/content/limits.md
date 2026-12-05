---
title: Limits
description: What TinyFed cannot do, the numbers that bound it, and where each limit comes from.
---

## It has only been tested in simulation

The firmware logic is checked on a PC against the phone code, and the example app runs against a simulated device. Nothing has been run on a physical board and phone yet. [Testing without hardware](/docs/testing#what-is-not-covered) lists exactly what that leaves unmeasured.

TinyFed is a class project. Treat it as a tested starting point for prototypes and research, not as a finished product.

## Hard numbers

| Limit | Value | Where it comes from |
| ----- | ----- | ------------------- |
| Weights per model | 65,535 | The protocol addresses weights with 16 bits |
| Event payload | 4,590 bytes | 255 packets of 18 bytes; the packet index is one byte |
| Packet size | 20 bytes | Fits Bluetooth LE's default 23-byte MTU |
| Application info | 12 bytes | What is left of one packet after the info header |
| Model config | 15 bytes | What is left of the begin command |
| Weights per write | 4 | So 1,200 weights take about 300 writes |
| Metrics per update | 32 | A server-side cap |
| Request body | 2 MB | A server-side cap |
| Device RAM | about `8 × weights` bytes | The running model and the staged one |

## One model per server

A server holds one model, and every device on it must have the same weight count. To run two models, run two servers, or two databases behind two apps.

## Models live in device RAM

After a power cycle a device has no model and reports version 0 until its phone reconnects and uploads one. The library does not write weights to flash. The pairing owner is kept in RAM too.

## A device needs its phone

A device can score events alone, but nothing is labelled, trained or updated while its phone is away. Only the most recent event is kept for delivery; an older undelivered one is replaced.

## Trust

- The server trusts registered phones to send honest weights. Clipping and the sample cap bound one phone's influence per round and do nothing against many colluding phones.
- There is no secure aggregation and no differential privacy. The server can see each phone's individual update.
- The Bluetooth link is not encrypted, and the pairing key crosses it in the clear.

[Privacy and trust](/docs/privacy) goes through each of these.

## Averaging is plain FedAvg

Rounds close when a fixed number of phones have reported. There is no client sampling, no server-side optimizer and no handling for phones whose data differs sharply from the rest. A phone that trained on an old version has its update refused and trains again.

## Training runs in JavaScript

The optional TensorFlow.js trainer uses the pure-JavaScript CPU backend. That suits models of around a thousand weights. Much larger models will train slowly on a phone, and you may want your own `train` function on a native backend.

## Not a safety device

The fall-detection example has not been tested with real falls. It does not call for help. Do not rely on it.
