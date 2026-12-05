# TinyFed

**[Website and documentation](https://tinyfed.vercel.app)** · [Quickstart](https://tinyfed.vercel.app/docs/quickstart) · [Live example](https://tinyfed.vercel.app/example)

A library for federated learning on TinyML devices that reach the world through
a phone. It manages the two connections such a system needs, and nothing about
your model:

```
 TinyML device                    Phone                           Server
 lib/device  <--- Bluetooth --->  lib/phone  <----- HTTP ----->   lib/server
 events up, model weights down    label, train, relay             FedAvg, model registry
```

1. The device notices something and sends it to the phone as an **event**.
2. The phone gets the event labelled (by asking its user, or however your app
   does it) and **trains** on its labelled events.
3. The phone sends only the resulting **weights** to the server, which averages
   the phones' weights (FedAvg) into a new global model.
4. Each phone downloads the new model and writes it to its device.

Raw data stays on the phone. The library treats the model as a flat array of
float32 weights and an event as a block of bytes, so it works for any model that
fits on the device, with any sensor.

The code spells the name `fedtiny`: the Python package, `@fedtiny/phone`,
`FedTiny.h` and the `FedTiny-XXXX` Bluetooth name are all TinyFed.

**Documentation:** the [`website`](website) folder is the documentation site,
with a quickstart, a guide to each part, the HTTP API and the Bluetooth
protocol. The fall-detection example's server serves it at `/`, beside the
example's own page at `/example`. To read it locally:

```bash
pip install -r requirements.txt
flask --app app run --port 5055        # http://127.0.0.1:5055
```

**Flash a board with one command.** `./tinyfed flash` sets up an Arduino Nano
33 BLE Sense from nothing: it finds or downloads `arduino-cli`, installs the
board package and libraries, compiles the fall-detection sketch against
`lib/device` and uploads it. It needs only Python 3.

```bash
./tinyfed flash                 # the fall-detection sensor, Rev1 board
./tinyfed flash --rev 2         # Nano 33 BLE Sense Rev2
./tinyfed flash minimal         # the minimal example's sketch
./tinyfed doctor                # what is installed, which boards are plugged in
```

| Folder | What it is |
| ------ | ---------- |
| [`lib/device`](lib/device) | Arduino library (C99 core + ArduinoBLE wrapper): event delivery, staged model updates |
| [`lib/phone`](lib/phone) | TypeScript package `@fedtiny/phone`: device link, server client, training rounds |
| [`lib/server`](lib/server) | Python package `fedtiny`: Flask server with model registry, FedAvg rounds, dashboard |
| [`examples/fall-detection`](examples/fall-detection) | The full reference app: wrist-worn fall detector, Expo phone app, server |
| [`examples/minimal`](examples/minimal) | The smallest possible use of all three parts, about 150 lines in total |
| [`website`](website) | The documentation site: Markdown pages and the small Python package that renders them |
| [`cli`](cli) | `tinyfed`, the command that sets up and flashes a board |

## What you write, and what the library does

| You supply | The library handles |
| ---------- | ------------------- |
| **Device:** the model's forward pass, when to raise an event, what bytes go in it | Advertising, the BLE service, chunked event delivery with resend, holding an event until a phone is in range, receiving a model in pieces and switching to it only if it arrived whole |
| **Phone:** how to decode an event, how to get a label, a `train` function | Scanning, connecting and reconnecting, reassembling events, uploading models and confirming them, registering with the server, the download-train-upload round, retrying when a round moved on |
| **Server:** the initial weights and a JSON spec for your phones | Client enrolment and tokens, validating and storing updates, sample-weighted averaging with clipping, versioning, the dashboard |

## Server

```python
import numpy as np
from fedtiny import ModelDef, create_app

app = create_app(ModelDef(
    initial_weights=np.zeros(3, dtype=np.float32),      # version 1, any length
    spec={"name": "my-model", "learning_rate": 0.05},   # handed to phones unchanged
))
```

```bash
pip install -e lib/server
```

The server never runs the model. The spec is yours: put in it whatever your
phones need to build and train the model. If the model is a small stack of
conv1d and dense layers, `fedtiny.layers.layer_model(spec)` works out the
weight count and initial weights from a layer list, and the phone library's
TensorFlow.js trainer builds the same network from it (see the fall-detection
example).

Settings are environment variables, or keys of the second argument to
`create_app` without the `FED_` prefix:

| Variable                 | Default       | Meaning                                                      |
| ------------------------ | ------------- | ------------------------------------------------------------ |
| `FED_MIN_CLIENTS`        | `2`           | Different phones that must report before a round is averaged |
| `FED_ENROLL_KEY`         | empty         | If set, phones must send this key to register                |
| `FED_ADMIN_TOKEN`        | empty         | Enables `POST /api/admin/aggregate` to close a round early   |
| `FED_CLIP_NORM`          | `10`          | L2 clip on each phone's weight change (`0` turns it off)     |
| `FED_MAX_SAMPLES_WEIGHT` | `500`         | Cap on one phone's weight in the average                     |
| `FED_DATABASE`           | `fed.sqlite3` | SQLite file holding models, phones and updates               |

The model and spec are stored in the database on first start. A database
belongs to one model: starting the server with a model of a different size is
refused, so use a new file for a new model.

| Method and path             | Purpose                                                    |
| --------------------------- | ---------------------------------------------------------- |
| `POST /api/clients/register`| Returns a `token` for this phone                            |
| `GET /api/model`            | Version, spec, weight count, and how many phones have reported |
| `GET /api/model/weights`    | Current global weights (base64 little-endian float32)       |
| `POST /api/updates`         | Submit locally trained weights (Bearer token), with `num_samples` and any named `metrics`. `409` if trained on an old version |
| `GET /api/status`           | Rounds and phones, for the dashboard at `/`                 |
| `POST /api/admin/aggregate` | Average the pending updates now (admin token)               |

## Phone

```ts
import { FedServer, openLink } from '@fedtiny/phone';
import { createBleTransport } from '@fedtiny/phone/ble-plx';

// Device side: events arrive as bytes with the device's own score.
const ble = createBleTransport();
const device = await ble.connect(deviceId, {
  onEvent: (event) => saveForLabelling(event.payload, event.score, event.ask),
  onDisconnect: () => reconnect(),
});

// Server side: one call per federated round. `train` is yours.
const server = new FedServer(url);
await server.register('my phone', 'android');
await server.round(async ({ spec, weights }) => {
  const trained = await myTraining(spec, weights, myLabelledEvents);
  return { weights: trained, numSamples: myLabelledEvents.length, metrics: { accuracy } };
});

// Relay the new global model to the device.
const { version, weights } = await server.weights();
await device.uploadModel(version, weights);
```

The main entry point has no native or ML dependencies. Two optional entry
points add them:

- `@fedtiny/phone/ble-plx`: a `Transport` for
  [react-native-ble-plx](https://github.com/dotintent/react-native-ble-plx).
  For another BLE stack, implement the three-method `Gatt` interface and pass it
  to `openLink`.
- `@fedtiny/phone/tfjs`: `classifierTrainer(samples)`, a ready-made `train`
  function for layer-spec classifiers in TensorFlow.js.

On iOS, pass `createBleTransport({ restoreStateIdentifier })` to keep the device
connection when iOS closes the app in the background; the app is started again
when the device sends something, and the last event is requested again.

`SimulatedDevice` is a TinyFed device in memory that speaks the real protocol,
for demo modes and tests without hardware.

To use it in an app in this repository, depend on
`"@fedtiny/phone": "file:<path to>/lib/phone"` and add `install-links=true` to
the app's `.npmrc`, as the fall-detection app does. The package is TypeScript
source, which Metro, `tsx` and bundlers consume directly.

## Device

```cpp
#include <FedTiny.h>

FEDTINY_MODEL_BUFFERS(net, NUM_PARAMS);
fedtiny_model_t model;
uint8_t event[EVENT_BYTES];
FedTinyDevice fed(model, event, sizeof(event));

void setup() {
  FEDTINY_MODEL_INIT(&model, net, NUM_PARAMS);
  fed.begin("MyDevice");                       // advertises as MyDevice-XXXX
}

void loop() {
  fed.poll();
  if (somethingHappened() && !fed.eventBusy()) {
    fillEvent(fed.eventBuffer());
    uint8_t score = model.version ? myModel(model.weights, event) : 255;
    fed.sendEvent(score, score > 128 ? FEDTINY_FLAG_ASK : 0);
  }
}
```

`./tinyfed flash <your sketch folder>` compiles a sketch against `lib/device`
and uploads it. To use the Arduino IDE instead, install `lib/device` as a
library (**Sketch > Include Library > Add .ZIP Library** with a zip of the
folder, or copy it to `Arduino/libraries/FedTiny`), along with **ArduinoBLE**. New weights land in
`model.weights` once a complete, checksummed upload has arrived;
`model.version` is 0 until then. `fedtiny_core.h` is plain C99 with no Arduino
dependency, for other BLE stacks and for testing on a PC.

Limits that come from the protocol: at most 65,535 weights, and at most 4,590
bytes per event. A model travels four weights per Bluetooth write, so 1,200
weights take about 300 writes.

## Bluetooth protocol

Service `fed10000-7a1c-4b6e-9d2f-1e5a3c0b8d41`, protocol version 2. All values
little-endian; every packet fits the default 23-byte MTU.

| Characteristic | Properties | Payload |
| -------------- | ---------- | ------- |
| `fed10001-...` | notify | Live stream: application-defined, up to 20 bytes per packet |
| `fed10002-...` | read   | Info: `u8` protocol, `u8` pairing state (0 = no pairing; else bit 2 set, bit 0 pairing mode, bit 1 this phone unlocked), `u16` model version, `u16` weight count, `u16` event bytes, then up to 12 application bytes |
| `fed10003-...` | notify | Event packets: `u8` event id, `u8` index, payload. Index 0: `u16` model version, `u8` score, `u8` flags (bit 0 = ask for a label), `u16` payload bytes, `u16` age in seconds. Others: the payload, 18 bytes each |
| `fed10004-...` | write  | `0x01` begin (`u16` version, `u16` count, 0-15 application config bytes), `0x02` data (`u16` index, 1-4 `float32`), `0x03` commit (`u32` byte sum), `0x04` resend last event, `0x05` pair (8-byte phone key), `0x06` forget the phone |

A model upload is staged on the device and replaces the running model only when
every weight has arrived and the checksum matches.

**Pairing** is optional (`fed.enablePairing()` on the device, a `key` when the
phone connects). A device that uses it belongs to one phone. With no owner it is
in pairing mode and advertises manufacturer data `FT` plus its state; the first
phone to send a key becomes the owner. After that only a phone presenting the
same key is served, and any other connection gets no data and is dropped after
5 seconds. A reset, or the owner's forget command, returns it to pairing mode.
The owner is kept in RAM, like the model, and the link is not encrypted: pairing
stops mix-ups between devices, not a determined attacker.

## Checks that run without phones or boards

`.github/workflows/checks.yml` runs all of these on every pull request, and
compiles both Arduino sketches for the Nano 33 BLE.

```bash
cd lib/server && pip install -e '.[test]' && python -m pytest       # server API and FedAvg
cd lib/phone && npm install && npm run typecheck && npm test        # wire formats, link, server client
gcc -std=c99 -O2 -o /tmp/fedtiny_host ../device/test/host.c
npx tsx scripts/device-check.ts /tmp/fedtiny_host                    # device C core vs phone, byte for byte

(cd ../../examples/minimal && python server.py &)                    # all three parts, end to end
npx tsx ../../examples/minimal/phone.ts http://127.0.0.1:5001

cd ../.. && python -m pytest cli                                     # the flash command, with a stand-in arduino-cli
python -m website.build /tmp/tinyfed-site                            # every docs page renders
```

The fall-detection example has its own, including a simulation of several
wearers: see [its README](examples/fall-detection/README.md).

## Limits worth knowing

- **Tested in simulation only.** The firmware logic is checked on a PC against
  the phone code and the app runs against a simulated device, but nothing here
  has been run on a physical board and phone yet. `./tinyfed flash` compiles
  both sketches, and its upload step has not been tried on a real board.
- **One model per server**, and every device on a server must have the same
  weight count.
- **Trust.** The server trusts registered phones. Clipping and the sample cap
  limit how far one phone can pull the model, but there is no secure
  aggregation or differential privacy, and the server can see each phone's
  individual update.
- **Models live in device RAM.** After a power cycle a device has no model
  until its phone reconnects and uploads one.
