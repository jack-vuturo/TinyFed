---
title: How a round works
description: The path of an event from the sensor to a new model on every device, and what happens when a step fails.
---

A **round** is one turn of the loop: phones train on what they have, the server averages their results, and the new model reaches the devices. Rounds are not scheduled. A round closes when enough phones have reported.

## 1. The device raises an event

Your sketch decides when something is worth reporting and fills a fixed-size buffer with whatever bytes describe it. It also provides two things about the event:

- A **score** from 0 to 255: the device's own verdict from its current model. Its meaning is yours.
- An **ask** flag: set it when the device wants this event labelled now.

The library sends the event to the phone in 20-byte packets, a few per pass of `loop()`. If no phone is connected, the event is kept and delivered on reconnect along with its age in seconds. A newer event replaces one that is still waiting.

Before any model has been uploaded, `model.version` is 0. A sketch usually asks about everything in that state, which is how a new deployment collects its first labels.

## 2. The phone gets a label

The phone library reassembles the packets and calls your `onEvent` with the payload, the score and the ask flag. If packets stop arriving partway through, the library asks the device to send the event again, up to three times.

What happens next is your app's business. The [fall-detection example](/docs/examples/fall-detection) shows a "Did you fall?" notification and stores the answer with the recording. TinyFed never sees the label.

## 3. The phone trains and submits

When your app decides it has enough labelled events, it calls `server.round(train)`:

1. The library downloads the current global model and its spec.
2. It calls your `train` function with them. You return new weights, the number of samples used, and any metrics.
3. It submits the result with the version it started from.

A phone has one pending update per model version. Submitting again before the round closes replaces the earlier one.

## 4. The server averages

When updates from `FED_MIN_CLIENTS` different phones are waiting (2 by default), the server closes the round. With `base` as the current global weights and `w_k`, `n_k` as phone *k*'s weights and sample count:

```text
delta_k  = clip(w_k - base, FED_CLIP_NORM)        # L2 norm capped at 10 by default
weight_k = min(n_k, FED_MAX_SAMPLES_WEIGHT)       # at most 500 by default
new      = base + sum(weight_k * delta_k) / sum(weight_k)
```

This is federated averaging (FedAvg) with two guard rails: clipping limits how far one update can move the model, and the sample cap stops one phone with a large dataset from dominating. Metrics are averaged with the same weights and stored with the new version.

## 5. The model reaches the devices

Each phone notices the new version the next time it asks, downloads the weights, and calls `uploadModel`. The device stages the incoming weights beside the model it is running. It switches over only when every weight has arrived and a checksum matches. A dropped connection abandons the staged copy, and the device keeps running the old model.

## When something goes wrong

| Situation | What happens |
| --------- | ------------ |
| The phone is out of range when an event happens | The device keeps the event and delivers it on reconnect, with its age. |
| Event packets are lost | The phone asks for the event again after 1.5 seconds, up to 3 times. Duplicates are ignored. |
| Another round closed while a phone was training | The server answers `409` with the current version. `round()` downloads the newer model and trains once more. |
| A model upload is interrupted | The device discards the partial upload and keeps its current model. `uploadModel` rejects, so the app can retry. |
| An update contains NaN, the wrong number of weights, or bad base64 | The server rejects it with `400` and stores nothing. |
| The device loses power | Its model is gone, because models live in RAM. It reports version 0 until the phone reconnects and uploads again. |
| Too few phones ever report | The round stays open. An operator can close it with [`POST /api/admin/aggregate`](/docs/http-api#close-a-round). |
