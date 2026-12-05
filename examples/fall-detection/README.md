# Fall detection, built on FedTiny

The reference application for the [FedTiny library](../../README.md): federated
fall detection. An Arduino Nano 33 BLE Sense runs a small fall model
on the board. When it feels a hard impact it scores the two seconds around it
and tells the wearer's phone. The phone asks **"Did you fall?"**; the answer
labels that recording, the phone retrains on its answered events, and sends only
the resulting weights to a Flask server. The server averages the phones' weights
(FedAvg) into a new global model, which each phone downloads and writes back to
its board.

```
 Board                         Phone                               Server
 impact -> model scores it --> "Did you fall?"  Yes / No
                               train on answers (TensorFlow.js) --> FedAvg
 new weights over BLE <------- download new global model <--------- new version
```

| Folder      | What this example adds                                             | What FedTiny does for it                                  |
| ----------- | ------------------------------------------------------------------ | --------------------------------------------------------- |
| `firmware/` | IMU sampling, impact trigger, the fall model's forward pass        | Bluetooth, event delivery, staged model updates           |
| `mobile/`   | The app's screens, "Did you fall?" prompts, IMU decoding, storage  | Board link, server client, training rounds, TensorFlow.js trainer |
| `server/`   | The model spec (`fall_model.py`) and a five-line `wsgi.py`         | Registry, FedAvg rounds, dashboard, API                   |

Movement recordings never leave the phone. An update contains the model
weights, the number of answers used, and four accuracy/loss numbers.

## How the learning loop behaves

- **A new deployment asks a lot.** Version 1 is deliberately biased towards
  "fall", and a board with no model asks about every impact of 2 g or more. The
  "No" answers teach it which impacts to stop asking about.
- **Missed falls need the wearer.** The board reports every hard impact, including
  ones it did not ask about. They are listed on the Events tab, where a missed
  fall can be marked. This is the only way the model learns it was too quiet.
- **Updates are automatic.** A few seconds after an answer, the phone trains and
  sends an update. When enough phones have reported, the server publishes a new
  version; the phone picks it up within 30 seconds and sends it to the board.

## 1. Server

```bash
cd examples/fall-detection/server
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt   # installs lib/server from this repo
.venv/bin/python wsgi.py            # http://<this-machine>:5000, dashboard at /
```

For anything beyond a bench test run it under gunicorn behind HTTPS:
`.venv/bin/gunicorn -b 0.0.0.0:5000 wsgi:app`.

Settings are the library's `FED_*` environment variables, listed in the
[main README](../../README.md#server).

The model and training settings live in `SPEC` in `server/fall_model.py` (alert threshold, learning rate, answers needed
before a phone trains). The spec is stored in the database on first start;
delete the database file to apply a changed spec. The layer sizes are also
compiled into the firmware (`fall_model.h`), so changing the architecture
means reflashing boards. Weights update over Bluetooth.

Tests: `.venv/bin/python -m pytest`

## 2. Firmware

First install the FedTiny device library: in the Arduino IDE choose **Sketch >
Include Library > Add .ZIP Library** and pick a zip of this repository's
`lib/device` folder (or copy that folder to `Arduino/libraries/FedTiny`). Then
open `firmware/FedTinyFall/FedTinyFall.ino` (keep `fall_model.h` beside it),
install the **ArduinoBLE** library and the IMU library for your board (**Arduino_LSM9DS1** for Rev1; for Rev2 install
**Arduino_BMI270_BMM150** and uncomment `NANO33_BLE_SENSE_REV2`), then upload.
The board advertises as `FedTiny-XXXX`; the LED is on while a phone is connected.

- The model is held in RAM. After a power cycle the board has no model and asks
  about every impact until the phone reconnects and uploads it again (automatic).
- The most recent event is kept until a phone has received it, so a fall that
  happens out of Bluetooth range is delivered on reconnect.

## 3. Phone app

Bluetooth, notifications and the background service use native modules, so the
app needs a development build. It does not run in Expo Go.

```bash
cd examples/fall-detection/mobile
npm install               # also copies lib/phone from this repo; run again after changing it
npx expo run:android      # or: npx expo run:ios   (or eas build --profile development)
```

- **Board**: scan and connect to a `FedTiny-XXXX` board. The app remembers it
  and reconnects by itself. "Use the demo board" simulates falls and bumps for
  trying the app without hardware.
- **Events**: pending "Did you fall?" prompts, and every impact the board
  reported, where answers can be given or changed.
- **Train**: enter the server address (for example `192.168.1.20:5000`). From
  then on updates are sent automatically.

Background behaviour:

- **Android** runs a foreground service while a board is connected, which shows a
  permanent "Watching for falls" notification. Android requires this.
- **iOS** uses the Bluetooth background mode. It stops if the app is force-quit
  from the app switcher.
- The notification has **Yes, I fell** and **No** buttons that answer without
  opening the app.

Plain `http://` to a LAN address is enabled for bench use (Android cleartext,
iOS local networking). Use HTTPS for a server on the internet.

### Ready-made Android builds

GitHub Actions builds an installable APK (`.github/workflows/android-build.yml`):

- Every push to `main` that touches the app or `lib/phone` attaches an APK to the workflow run:
  **Actions** tab, open the run, download **FedTiny-android** under Artifacts.
- Pushing a tag such as `v1.0.0` also publishes the APK as a GitHub Release.
- **Run workflow** on the Actions tab builds on demand.

To install, copy the APK to the phone, open it, and allow installing from that
source. The APK is arm64 only and signed with the standard debug key, so it is
for installing directly on phones, not for Google Play.

### Checks that run without phones or boards

```bash
cd examples/fall-detection/mobile
npx tsx scripts/simulate.ts http://127.0.0.1:5000 4 8    # 4 simulated wearers, 8 rounds of prompts and answers
gcc -std=c99 -O2 -o /tmp/ft_host ../firmware/test/host.c -lm
npx tsx scripts/firmware-check.ts /tmp/ft_host            # firmware C code vs the phone's TypeScript
npx tsx scripts/codec-check.ts                            # this app's packet decoding
npx expo start --web                                      # the app in a browser, demo board only
```

The demo board is FedTiny's in-memory device with this app's model on top, so
it goes through the same protocol code as a real board.

`firmware-check` compiles the firmware's hardware-independent code on a PC and
confirms that the board's forward pass matches TensorFlow.js, that a model
upload from the phone is accepted (and a corrupted one rejected), that event
packets reassemble exactly, and that the impact trigger fires where expected.

## What this app puts in FedTiny's fields

The protocol itself is in the [main README](../../README.md#bluetooth-protocol).
The library leaves four fields to the application; this one fills them like so
(`mobile/src/lib/fall/codec.ts` and the sketch):

| Field | Contents |
| ----- | -------- |
| Info record, app bytes | `uint16` x3: sample rate Hz, accel LSB/g, gyro LSB per 10 °/s |
| Event payload | The 2-second window: 100 samples of `int16` ax, ay, az, gx, gy, gz (1,200 bytes, 68 packets) |
| Event score and ask flag | P(fall) as 0-255; ask when it reaches the threshold, or always with no model |
| Model config | One byte: the alert threshold as 0-255 |
| Live stream | `uint16` sequence, then `int16` ax, ay, az, gx, gy, gz, at 50 Hz while the Board tab is open |

## Limits worth knowing

- **This is not a safety device.** It has not been tested with real falls. Bluetooth
  reaches a few metres, the phone must be nearby and running, and a missed fall
  produces no alert at all.
- **The feedback is one-sided.** People answer "No" far more often than "Yes", and
  silence is never labelled unless the wearer marks a missed fall. In simulation
  the model briefly stopped alerting altogether after the first round before
  recovering. Expect to tune the alert threshold and class weighting on real data.
- **Trust.** The server trusts registered phones. Clipping and the sample cap limit
  how far one phone can pull the model, but there is no secure aggregation or
  differential privacy, and the server can see each phone's individual update.
- **Training backend.** Phone training runs on TensorFlow.js's pure-JavaScript CPU
  backend, which suits the 1,210-parameter model.
