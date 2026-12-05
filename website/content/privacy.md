---
title: Privacy and trust
description: What TinyFed keeps on the phone, what it sends, and what it does not protect against.
---

Federated learning keeps raw data where it was collected. That is a real improvement over uploading recordings, and it is also less than it sounds. This page is the precise version.

## What stays on the phone

- Every event payload: the sensor data the device recorded.
- Every label.
- The phone's pairing key.

The library has no code path that sends any of these to the server. Your `train` function receives the global model and returns weights; the events it trains on never pass through TinyFed.

## What the phone sends

Each update contains:

| Field | Contents |
| ----- | -------- |
| `weights_b64` | The full weight vector after training on this phone |
| `num_samples` | How many labelled events were used |
| `base_version` | The global version the phone started from |
| `metrics` | Up to 32 named numbers your `train` function chose to report |

Registration sends a display name and a platform string that your app chooses. Do not put anything identifying in the name if that matters to you.

## What the server can see

The server stores each phone's most recent update for the open round, and sees it individually before averaging. Model weights can leak information about the data that produced them, particularly for a phone with very few samples. The server operator therefore has to be trusted not to study individual updates.

`GET /api/status` is public and lists each phone's name, platform, last-seen time and update count. It does not expose weights.

## What limits a misbehaving phone

The server trusts any registered phone to send honest weights. Three settings limit the damage one phone can do:

| Setting | Effect |
| ------- | ------ |
| `FED_CLIP_NORM` (default 10) | Caps the L2 norm of each phone's change to the model |
| `FED_MAX_SAMPLES_WEIGHT` (default 500) | Caps how much weight one phone carries in the average |
| `FED_ENROLL_KEY` | If set, a phone must present this shared key to register |

Updates with NaN or infinite values, or the wrong length, are rejected outright.

## What TinyFed does not provide

- **Secure aggregation.** Updates are not masked or encrypted from the server.
- **Differential privacy.** No noise is added to updates or to the averaged model.
- **Protection against poisoning.** Clipping bounds one phone's influence per round but does not detect a determined attacker, especially one who registers many phones.
- **An encrypted Bluetooth link.** Events and models cross the air in the clear. [Pairing](/docs/pairing) prevents mix-ups, not eavesdropping.
- **Transport security by itself.** Use HTTPS for any server that is not on your own bench. Plain HTTP exposes phone tokens and updates to the network.

If your application needs any of these, treat TinyFed as the transport and add them on top, or choose a different system.
