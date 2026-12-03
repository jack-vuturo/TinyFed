# FedTiny

Federated fall detection. An Arduino Nano 33 BLE Sense runs a small fall model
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

| Folder      | What it is                                                             |
| ----------- | ---------------------------------------------------------------------- |
| `firmware/` | Arduino sketch: impact trigger, on-board model, BLE                    |
| `mobile/`   | Expo (React Native) app: connect, answer prompts, train, update board  |
| `server/`   | Flask server: model registry, FedAvg rounds, dashboard                 |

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
cd server
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python wsgi.py            # http://<this-machine>:5000, dashboard at /
```

For anything beyond a bench test run it under gunicorn behind HTTPS:
`.venv/bin/gunicorn -b 0.0.0.0:5000 wsgi:app`.

Settings are environment variables:

| Variable                 | Default       | Meaning                                                      |
| ------------------------ | ------------- | ------------------------------------------------------------ |
| `FED_MIN_CLIENTS`        | `2`           | Different phones that must report before a round is averaged |
| `FED_ENROLL_KEY`         | empty         | If set, phones must enter this key to register               |
| `FED_ADMIN_TOKEN`        | empty         | Enables `POST /api/admin/aggregate` to close a round early   |
| `FED_CLIP_NORM`          | `10`          | L2 clip on each phone's weight change (`0` turns it off)     |
| `FED_MAX_SAMPLES_WEIGHT` | `500`         | Cap on one phone's weight in the average                     |
| `FED_DATABASE`           | `fed.sqlite3` | SQLite file holding models, phones and updates               |

The model and training settings live in `DEFAULT_SPEC` in
`server/fedserver/model.py` (alert threshold, learning rate, answers needed
before a phone trains). The spec is stored in the database on first start;
delete the database file to apply a changed spec. The layer sizes are also
compiled into the firmware (`fedtiny_core.h`), so changing the architecture
means reflashing boards. Weights update over Bluetooth.

Tests: `.venv/bin/python -m pytest`

### API

| Method and path             | Purpose                                                    |
| --------------------------- | ---------------------------------------------------------- |
| `POST /api/clients/register`| Returns a `token` for this phone                            |
| `GET /api/model`            | Version, spec, and how many phones have reported            |
| `GET /api/model/weights`    | Current global weights (base64 little-endian float32)       |
| `POST /api/updates`         | Submit locally trained weights (Bearer token). `409` if trained on an old version |
| `GET /api/status`           | Rounds and phones, for the dashboard                        |
| `POST /api/admin/aggregate` | Average the pending updates now (admin token)               |

## 2. Firmware

Open `firmware/FedTinyFall/FedTinyFall.ino` in the Arduino IDE (keep
`fedtiny_core.h` beside it), install the **ArduinoBLE** library and the IMU
library for your board (**Arduino_LSM9DS1** for Rev1; for Rev2 install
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
cd mobile
npm install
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

- Every push to `main` that touches `mobile/` attaches an APK to the workflow run:
  **Actions** tab, open the run, download **FedTiny-android** under Artifacts.
- Pushing a tag such as `v1.0.0` also publishes the APK as a GitHub Release.
- **Run workflow** on the Actions tab builds on demand.

To install, copy the APK to the phone, open it, and allow installing from that
source. The APK is arm64 only and signed with the standard debug key, so it is
for installing directly on phones, not for Google Play.

### Checks that run without phones or boards

```bash
cd mobile
npx tsx scripts/simulate.ts http://127.0.0.1:5000 4 8    # 4 simulated wearers, 8 rounds of prompts and answers
gcc -std=c99 -O2 -o /tmp/ft_host ../firmware/test/host.c -lm
npx tsx scripts/firmware-check.ts /tmp/ft_host            # firmware C code vs the phone's TypeScript
npx tsx scripts/protocol-check.ts                         # packet decoding
npx expo start --web                                      # the app in a browser, demo board only
```

`firmware-check` compiles the firmware's hardware-independent core on a PC and
confirms that the board's forward pass matches TensorFlow.js, that a model
upload from the phone is accepted (and a corrupted one rejected), that event
packets reassemble exactly, and that the impact trigger fires where expected.

## Bluetooth protocol

Service `fed10000-7a1c-4b6e-9d2f-1e5a3c0b8d41`. All values little-endian; every
packet fits the default 23-byte MTU.

| Characteristic | Properties | Payload |
| -------------- | ---------- | ------- |
| `fed10001-...` | notify | Live trace: `uint16` sequence, then `int16` ax, ay, az, gx, gy, gz |
| `fed10002-...` | read   | `uint16` x6: rate Hz, accel LSB/g, gyro LSB per 10 °/s, model version, parameter count, window |
| `fed10003-...` | notify | Fall event in 68 packets: `u8` event id, `u8` index, payload. Index 0: `u16` model version, `u8` score, `u8` flags (bit 0 = ask), `u16` window bytes, `u16` age in seconds. Others: the window, 18 bytes each |
| `fed10004-...` | write  | `0x01` begin (`u16` version, `u16` count, `u8` threshold), `0x02` data (`u16` index, 1-4 `float32`), `0x03` commit (`u32` byte sum), `0x04` resend last event |

A model upload is staged on the board and replaces the running model only when
every weight has arrived and the checksum matches.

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
