---
title: Flash a board
description: Set up an Arduino Nano 33 BLE Sense for the first time with one command.
---

`tinyfed flash` does the Arduino setup for you. It installs the tooling that is missing, finds the board, compiles the sketch against this repository's device library, and uploads it.

!!! warning "Not yet run against a physical board"
    The command's logic is tested with a stand-in for `arduino-cli`, and both bundled sketches compile with it for both board revisions. The upload step has not been exercised on real hardware. If it fails for you, the manual route at the end of this page does the same thing by hand.

## Before you start

- An Arduino Nano 33 BLE Sense (Rev1 or Rev2) or Nano 33 BLE, and a USB cable that carries data.
- Python 3.9 or newer. The tool uses only the standard library.
- A checkout of the repository.

## Flash the fall-detection sensor

::: steps
### Plug in the board

Connect it over USB. If the board has never been programmed, or an earlier upload failed, press its button twice quickly. The orange light pulses when it is ready.

### Run the command

From the root of the repository. On Windows, run `python tinyfed flash`.

```bash
./tinyfed flash
```

### Answer one question

The fall-detection sketch reads the IMU, and Rev1 and Rev2 boards carry different IMU chips. A Rev2 has "Rev2" printed on its underside. To skip the question, pass `--rev 1` or `--rev 2`.

```text
Which Nano 33 BLE Sense do you have? [1/2]
```

### Wait for the upload

The first run downloads the Arduino board support, a few hundred megabytes. Later runs skip everything that is already installed.

```text Output
[1/5] Arduino tooling
  ok  arduino-cli 1.5.1
[2/5] Board support and libraries
  ok  arduino:mbed_nano is installed
  ok  ArduinoBLE is installed
  ok  Arduino_LSM9DS1 is installed
  ok  FedTiny device library, used straight from lib/device
[3/5] Compile
  ok  Compiled
[4/5] Find the board
  ok  Board on /dev/cu.usbmodem1101
[5/5] Upload
  ok  Uploaded
```
:::

When it finishes, the board advertises over Bluetooth as `FedTiny-XXXX` and its light blinks once a second while it waits to be [paired](/docs/pairing).

## Flash something else

```bash
./tinyfed flash minimal             # the minimal example
./tinyfed flash path/to/MySketch    # your own sketch folder
```

Your own sketch needs no setup beyond `#include <FedTiny.h>`: the device library is passed to the compiler straight from `lib/device`. The tool installs `ArduinoBLE`, `Arduino_LSM9DS1` and `Arduino_BMI270_BMM150` when a sketch includes them. Install any other library with `arduino-cli lib install`.

## What it installs, and where

| What | Where | When |
| ---- | ----- | ---- |
| `arduino-cli` | `~/.tinyfed/bin` | Only if none is on your `PATH`. It asks first, and downloads the official build from `downloads.arduino.cc`. |
| Board support `arduino:mbed_nano` | Arduino's own data folder | If missing |
| Arduino libraries the sketch includes | Arduino's own libraries folder | If missing |
| Compiled firmware | `~/.tinyfed/build/<sketch>` | Every run |

It changes nothing else. `tinyfed doctor` shows what is installed and which boards are connected, without changing anything.

## If something goes wrong

| What you see | What to do |
| ------------ | ---------- |
| "No Arduino Nano 33 BLE was found on USB" | Try another cable; many only charge. Then press the button twice quickly so the orange light pulses, and run the command again. |
| The upload fails partway | Press the button twice quickly and run it again without `--port`. The port can change when the board enters upload mode. |
| A permissions error on Linux | Add your user to the `dialout` group, then log out and back in. |
| More than one board is connected | Pick one with `--port`. `tinyfed doctor` lists them. |

The full list of options is in the [command line reference](/docs/cli).

## The manual route

The same steps in the Arduino IDE:

1. Install **Arduino Mbed OS Nano Boards** in the Boards Manager.
2. Install the libraries **ArduinoBLE** and, for the fall-detection sketch, **Arduino_LSM9DS1** (Rev1) or **Arduino_BMI270_BMM150** (Rev2).
3. Add the device library: **Sketch > Include Library > Add .ZIP Library** with a zip of `lib/device`, or copy that folder to `Arduino/libraries/FedTiny`.
4. Open the sketch. For a Rev2 board, uncomment `#define NANO33_BLE_SENSE_REV2` near the top of `FedTinyFall.ino`.
5. Choose the board and port, then upload.
