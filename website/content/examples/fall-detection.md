---
title: Fall detection
description: The reference application. A wrist-worn sensor, an Expo phone app and a server, all built on TinyFed.
---

An Arduino Nano 33 BLE Sense runs a small fall model on the board. When it feels a hard impact it scores the two seconds around it and tells the wearer's phone. The phone asks **"Did you fall?"**. The answer labels that recording, the phone retrains on its answered events, and the server averages the phones' weights into a model that every wearer's sensor then runs.

```text
 Board                         Phone                               Server
 impact -> model scores it --> "Did you fall?"  Yes / No
                               train on answers (TensorFlow.js) --> FedAvg
 new weights over BLE <------- download new global model <--------- new version
```

The example's own page shows the shared model live: its version, how many phones have reported, and accuracy by round. [Open the live example](/example).

!!! warning "This is not a safety device"
    It has not been tested with real falls, and its results come from simulated movement. Bluetooth reaches a few metres, the phone must be nearby and running, and it does not call for help.

## What the example adds

Everything in `examples/fall-detection` is application code. The split shows how little of a real app is TinyFed's concern, and how much it takes off your hands.

| Folder | The example writes | TinyFed does |
| ------ | ------------------ | ------------ |
| `firmware/` | IMU sampling, the impact trigger, the model's forward pass | Bluetooth, event delivery, staged model updates, pairing |
| `mobile/` | Screens, the "Did you fall?" prompts, IMU decoding, storage | The board link, the server client, training rounds, the TensorFlow.js trainer |
| `server/` | The model spec, the example's web page, a short `wsgi.py` | Registry, FedAvg rounds, the API, SQLite or Postgres |

## The model

A 1-D convolutional network with 1,210 weights, described once as a [layer spec](/docs/models#layer-specs) in `server/fall_model.py`:

| | |
| --- | --- |
| Input | 100 samples (2 seconds at 50 Hz) of 6 channels: acceleration and rotation on three axes |
| Layers | conv1d (8 filters), conv1d (16 filters), global average pooling, dense (16), dense (2, softmax) |
| Labels | `not_fall`, `fall` |
| Training | Adam, learning rate 0.01, 8 epochs, batch size 16, classes balanced, at least 4 answers |

The same architecture is compiled into the firmware (`fall_model.h`), so changing the layers means reflashing boards. Weights update over Bluetooth.

## How the learning loop behaves

- **A new deployment asks a lot.** Version 1 is deliberately biased towards "fall", and a board with no model asks about every impact of 2 g or more. The "No" answers teach it which impacts to stop asking about.
- **Missed falls need the wearer.** The board reports every hard impact, including ones it did not ask about. The app lists them, and a missed fall can be marked there. This is the only way the model learns it was too quiet.
- **Updates are automatic.** A few seconds after an answer, the phone trains and submits. When enough phones have reported, the server publishes a new version; each phone picks it up within 30 seconds and sends it to its board.

## Run it

::: steps
### Start the server

It serves the example's page at `/example` and the TinyFed API under `/api`. From a checkout of the repository it also serves these docs at `/`.

```bash
cd examples/fall-detection/server
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/flask --app wsgi run --host 0.0.0.0 --port 5055
```

### Flash the board

One command installs the Arduino tooling, compiles and uploads. See [Flash a board](/docs/flash). You can skip this and use the app's practice sensor.

```bash
./tinyfed flash
```

### Build the phone app

Bluetooth, notifications and the background service use native modules, so the app needs a development build. It does not run in Expo Go.

```bash
cd examples/fall-detection/mobile
npm install
npx expo run:android      # or: npx expo run:ios
```

### Or try it in a browser

The app runs in a browser with its practice sensor only: a simulated device that produces falls and bumps. Practice answers stay on the device and are never trained on.

```bash
npx expo start --web
```
:::

The app joins the learning group in `expo.extra.serverUrl` in `app.json`. **Settings > Use a different group** takes another address, such as `192.168.1.20:5055`.

## Pairing and the light

A sensor belongs to one phone, using TinyFed's [pairing](/docs/pairing).

| The light | Meaning |
| --------- | ------- |
| Blinks once a second | Pairing mode. The app lists the sensor under "Find my sensor". |
| Steady | Its phone is connected |
| Off | Paired, and its phone is away |

## The button

Once the sensor is paired, one press of the board's button reports a fall event, so the phone asks "Did you fall?". The light flickers for 3 seconds after a press. A second press in that time forgets the phone and returns to pairing mode, as "Forget this sensor" in the app does. Button events are shown in the app and never trained on.

Leave about a second between the two presses. A quick double-tap starts the board's bootloader instead; press once more to leave it.

The board's only button is its reset button, so the sketch cannot tell how long it is held, only that the board restarted. The owner's key is kept in memory that survives a restart and not a loss of power, so unplugging the board also unpairs it. For a real press-and-hold, wire a push button between pin **D2** and **GND**: a short press reports a fall event, and holding it for 2 seconds re-pairs.

## What the app puts in TinyFed's fields

TinyFed leaves five fields to the application. This example fills them like so:

| Field | Contents |
| ----- | -------- |
| Info record, application bytes | Three `uint16`: sample rate in Hz, accelerometer units per g, gyroscope units per 10 °/s |
| Event payload | The 2-second window: 100 samples of `int16` ax, ay, az, gx, gy, gz. 1,200 bytes, 68 packets. |
| Event score and ask flag | P(fall) as 0 to 255. Ask when it reaches the threshold, or always with no model. |
| Model config | One byte: the alert threshold as 0 to 255 |
| Live stream | A `uint16` sequence number, then `int16` ax, ay, az, gx, gy, gz, at 50 Hz while the app is showing movement |

Flag bit 1 marks events made with the button, so the app can keep them out of training.

## Background behaviour

- **Android** runs a foreground service while a board is connected, with a permanent "Watching for falls" notification. Android requires this.
- **iOS** uses the Bluetooth background mode with state restoration. If iOS closes the app, it keeps the sensor connection and starts the app again when the sensor sends something. This stops if the app is force-quit, and after a phone restart until the app is opened once.
- The notification has **Yes, I fell** and **No, I'm fine** buttons that answer without opening the app.

## Checks

These run without phones or boards.

```bash
cd examples/fall-detection/mobile
npx tsx scripts/simulate.ts http://127.0.0.1:5055 4 8    # 4 simulated wearers, 8 rounds
gcc -std=c99 -O2 -o /tmp/ft_host ../firmware/test/host.c -lm
npx tsx scripts/firmware-check.ts /tmp/ft_host            # the firmware's C code against the app
npx tsx scripts/codec-check.ts                            # the app's packet decoding
```

| Check | What it proves |
| ----- | -------------- |
| `simulate` | Several simulated wearers, answering prompts with the biased feedback a real deployment would give, improve a shared model through a real server |
| `firmware-check` | The board's forward pass matches TensorFlow.js, a model upload is accepted and a corrupted one rejected, event packets reassemble exactly, and the impact trigger fires where expected |
| `codec-check` | The app decodes its own packet layouts correctly |

## Things this example taught us

- **The feedback is one-sided.** People answer "No" far more often than "Yes", and silence is never labelled unless the wearer marks a missed fall. In simulation the model briefly stopped alerting altogether after the first round before recovering. Expect to tune the alert threshold and class weighting on real data.
- **Start loud.** Biasing version 1 towards asking is what gets a new deployment its first labels.
