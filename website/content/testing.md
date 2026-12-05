---
title: Testing without hardware
description: Every check in the repository runs on a PC. This is what each one proves, and what none of them can.
---

TinyFed has not been run on a physical board and phone. What it has instead is a set of checks that exercise each part alone and against the others. `.github/workflows/checks.yml` runs all of them on every pull request.

## What is covered

| Check | What it proves |
| ----- | -------------- |
| Server tests | Registration, validation, FedAvg arithmetic, clipping, stale updates, admin aggregation, on SQLite and optionally Postgres |
| Phone protocol and client checks | Packet encoding and decoding, event reassembly, the link's resend logic, the server client's round and its 409 retry |
| Device core against the phone | The device's real C code, compiled on a PC, agrees with the phone library byte for byte |
| Minimal example end to end | A real server, two phones and two simulated devices converge on the right model |
| Fall-detection checks | The firmware's forward pass matches TensorFlow.js, and simulated wearers improve a shared model |
| Sketch compilation | Both Arduino sketches build for the Nano 33 BLE |
| Command line tool tests | `tinyfed flash` installs, compiles and uploads in the right order, against a stand-in `arduino-cli` |

## Run them

::: steps
### Server

Unit tests for the API and the averaging.

```bash
cd lib/server
pip install -e '.[test]'
python -m pytest
```

### Phone library

Type checking, then the wire formats, the link and the server client.

```bash
cd lib/phone
npm install
npm run typecheck
npm test
```

### Device core against the phone

Compiles `fedtiny_core.h` with a small host program and drives it from the phone library. It covers model uploads from 1 to 5,000 weights, damaged uploads, events from 1 to 4,590 bytes with packet loss and resend, the info record and pairing.

```bash
cd lib/phone
gcc -std=c99 -O2 -o /tmp/fedtiny_host ../device/test/host.c
npx tsx scripts/device-check.ts /tmp/fedtiny_host
```

### All three parts together

The [quickstart](/docs/quickstart), as a test: it fails if the devices do not end up with the right weights.

```bash
(cd examples/minimal && python server.py &)
cd lib/phone
npx tsx ../../examples/minimal/phone.ts http://127.0.0.1:5001
```

### The command line tool

```bash
python -m pytest cli
```
:::

The fall-detection example has its own checks, including a simulation of several wearers. They are listed on [its page](/docs/examples/fall-detection#checks).

## What is not covered

No check here involves a radio or a sensor. These remain unmeasured:

- **Bluetooth behaviour on real hardware**: range, throughput, how long an event or a model upload takes, how the link behaves when it drops midway.
- **ArduinoBLE itself**: the wrapper in `FedTiny.h` compiles for the board, but only the C core beneath it is executed by tests.
- **Phone operating systems**: background execution, permissions and reconnection on real Android and iOS devices.
- **Uploading firmware**: the command line tool's upload step is tested against a stand-in, not a board.
- **Model quality on real data**: the fall-detection results come from synthetic movement.

If you run TinyFed on hardware, these are the things to watch first.

## Testing your own app

Use [`SimulatedDevice`](/docs/simulation) in place of a board, and a real server with a temporary database:

```python
app = create_app(model, {"DATABASE": str(tmp_path / "test.sqlite3"), "MIN_CLIENTS": 2, "TESTING": True})
client = app.test_client()
```
