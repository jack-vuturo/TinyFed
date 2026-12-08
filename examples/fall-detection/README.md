# Fall detection, built on TinyFed

The reference application for the [TinyFed library](../../README.md): federated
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

| Folder      | What this example adds                                             | What TinyFed does for it                                  |
| ----------- | ------------------------------------------------------------------ | --------------------------------------------------------- |
| `firmware/` | IMU sampling, impact trigger, the fall model's forward pass        | Bluetooth, event delivery, staged model updates           |
| `mobile/`   | The app's screens, "Did you fall?" prompts, IMU decoding, storage  | Board link, server client, training rounds, TensorFlow.js trainer |
| `server/`   | The model spec (`fall_model.py`), the website (`site.html`) and a short `wsgi.py`         | Registry, FedAvg rounds, API, SQLite or Postgres                   |

Movement recordings never leave the phone. An update contains the model
weights, the number of answers used, and four accuracy/loss numbers.

## How the learning loop behaves

- **A new deployment asks a lot.** Version 1 is deliberately biased towards
  "fall", and a board with no model asks about every impact of 2 g or more. The
  "No" answers teach it which impacts to stop asking about.
- **Missed falls need the wearer.** The board reports every hard impact, including
  ones it did not ask about. They are listed under Activity on the home screen, where a missed
  fall can be marked. This is the only way the model learns it was too quiet.
- **Updates are automatic.** A few seconds after an answer, the phone trains and
  sends an update. When enough phones have reported, the server publishes a new
  version; the phone picks it up within 30 seconds and sends it to the board.

## 1. Server

```bash
cd examples/fall-detection/server
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt   # installs lib/server from this repo
.venv/bin/python wsgi.py            # http://<this-machine>:5000, example page at /example
```

On a Mac, port 5000 is usually taken by AirPlay Receiver; use
`.venv/bin/flask --app wsgi run --host 0.0.0.0 --port 5055` instead.

For anything beyond a bench test run it under gunicorn behind HTTPS:
`.venv/bin/gunicorn -b 0.0.0.0:5000 wsgi:app`.

Settings are the library's `FED_*` environment variables, listed in the
[main README](../../README.md#server).

The model and training settings live in `SPEC` in `server/fall_model.py` (alert threshold, learning rate, answers needed
before a phone trains). The spec is stored in the database on first start;
delete the database file to apply a changed spec. The layer sizes are also
compiled into the firmware (`fall_model.h`), so changing the architecture
means reflashing boards. Weights update over Bluetooth.

`/example` is this example's own page (`site.html`): how the sensor works, the
live model, and an admin control that makes a new model version on demand
(`FED_ADMIN_TOKEN`). From a checkout of this repository the same server also
serves the TinyFed documentation at `/` and `/docs`, rendered from the
[`website`](../../website) folder; without that folder, `/` redirects to
`/example`.

By default everything is kept in one SQLite file (`FED_DATABASE`, `fed.sqlite3`).
Hosts with no disk of their own, such as Vercel, need Postgres instead: set
`DATABASE_URL` (or `FED_DATABASE`) to a `postgresql://` URL, and optionally
`FED_DB_SCHEMA` to keep the tables in their own schema.

Tests: `.venv/bin/python -m pytest`

## 2. Firmware

One command does all of this section, from the repository's root:

```bash
./tinyfed flash            # Nano 33 BLE Sense Rev1
./tinyfed flash --rev 2    # Rev2
```

It finds or downloads `arduino-cli`, installs the board package and the
libraries, compiles the sketch against `lib/device` and uploads it. It has
compiled this sketch for both board revisions; its upload step has not been
tried on a real board yet.

To do it by hand instead, install the TinyFed device library: in the Arduino IDE choose **Sketch >
Include Library > Add .ZIP Library** and pick a zip of this repository's
`lib/device` folder (or copy that folder to `Arduino/libraries/FedTiny`). Then
open `firmware/FedTinyFall/FedTinyFall.ino` (keep `fall_model.h` beside it),
install the **ArduinoBLE** library and the IMU library for your board (**Arduino_LSM9DS1** for Rev1; for Rev2 install
**Arduino_BMI270_BMM150** and uncomment `NANO33_BLE_SENSE_REV2`), then upload.
The board advertises as `FedTiny-XXXX`.

**Pairing.** A sensor belongs to one phone. With no owner it is in pairing mode:
the LED blinks once a second and the app lists it under "Find my sensor". The
first phone to connect becomes the owner; after that the LED is steady while
that phone is connected and off otherwise, and any other phone is refused. The
link is not encrypted: pairing stops mix-ups between wearers, not a determined
attacker.

**The button.** Once the sensor is paired, one press of the board's button
reports a fall event, so the phone asks "Did you fall?". The light flickers for
3 seconds after a press; a second press in that time forgets the phone and
returns to pairing mode, as "Forget this sensor" in the app's settings does.
Leave about a second between the two presses: a quick double-tap starts the
board's bootloader instead (press once more to leave it). Button events are
shown in the app but never trained on.

The board's only button is its reset button, so the sketch cannot tell how long
it is held; it only sees that the board restarted. That is why re-pairing is a
second press. The owner is kept in memory that survives a restart but not a loss
of power, so unplugging the board also unpairs it. For a real press-and-hold,
use the push button on the **Tiny Machine Learning Kit's shield** (pin 13, shared
with the LED), or wire a push button between a free pin and **GND** and set
`BUTTON_PIN` in the sketch to that pin (it is off by default, because D2 is not
free when the shield is fitted): a short press reports a fall event and holding
it for 2 seconds re-pairs.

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

- **Home** is the whole app on one screen: whether you are covered, a "Did you
  fall?" prompt when the sensor asks, today's bumps, how learning is going, and
  every bump the sensor reported, where answers can be given or changed.
  "Find my sensor" lists sensors in pairing mode; the app remembers the one it
  paired with and reconnects by itself. "Try it without a sensor" uses a
  practice sensor that simulates falls and bumps. Practice answers stay on the
  phone and are never trained on.
- **Settings**: the sensor (disconnect, forget, raw signal), Sync now, and the
  learning group. The app joins the group in `expo.extra.serverUrl` (app.json)
  by itself; "Use a different group" takes another server address (for example
  `192.168.1.20:5000`).

Background behaviour:

- **Android** runs a foreground service while a board is connected, which shows a
  permanent "Watching for falls" notification. Android requires this.
- **iOS** uses the Bluetooth background mode with state restoration: if iOS
  closes the app to free memory, it keeps the sensor connection and starts the
  app again in the background when the sensor sends something. The app then asks
  the sensor to repeat its last event. It stops if the app is force-quit from
  the app switcher, and after a phone restart until the app is opened once.
- The notification has **Yes, I fell** and **No, I'm fine** buttons that answer without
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
npx expo start --web                                      # the app in a browser, practice sensor only
```

The practice sensor is TinyFed's in-memory device with this app's model on top, so
it goes through the same protocol code as a real board.

`firmware-check` compiles the firmware's hardware-independent code on a PC and
confirms that the board's forward pass matches TensorFlow.js, that a model
upload from the phone is accepted (and a corrupted one rejected), that event
packets reassemble exactly, and that the impact trigger fires where expected.

## What this app puts in TinyFed's fields

The protocol itself is in the [main README](../../README.md#bluetooth-protocol).
The library leaves four fields to the application; this one fills them like so
(`mobile/src/lib/fall/codec.ts` and the sketch):

| Field | Contents |
| ----- | -------- |
| Info record, app bytes | `uint16` x3: sample rate Hz, accel LSB/g, gyro LSB per 10 °/s |
| Event payload | The 2-second window: 100 samples of `int16` ax, ay, az, gx, gy, gz (1,200 bytes, 68 packets) |
| Event score and ask flag | P(fall) as 0-255; ask when it reaches the threshold, or always with no model |
| Model config | One byte: the alert threshold as 0-255 |
| Live stream | `uint16` sequence, then `int16` ax, ay, az, gx, gy, gz, at 50 Hz while the app is showing movement |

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
