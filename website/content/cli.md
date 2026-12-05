---
title: Command line tool
description: The tinyfed command sets up a board. This is every command and option.
---

`tinyfed` lives at the root of the repository and needs only Python 3.9 or newer. It drives [arduino-cli](https://arduino.github.io/arduino-cli/), and downloads it if you do not have it. For a walkthrough, see [Flash a board](/docs/flash).

```bash
./tinyfed <command> [options]        # macOS and Linux
python tinyfed <command> [options]   # Windows
```

## tinyfed flash

Installs what is missing, compiles a sketch and uploads it to the board.

```bash
./tinyfed flash [sketch] [options]
```

`sketch` is `fall-detection` (the default), `minimal`, or the path of a sketch folder. A folder named `Thing` must contain `Thing.ino`.

| Option | Description |
| ------ | ----------- |
| `--rev 1` or `--rev 2` | The Nano 33 BLE Sense revision, for sketches that read the IMU. Asked for if left out. |
| `--port PORT` | The board's serial port. Found automatically when left out. |
| `--compile-only` | Stop after compiling. No board is needed. |
| `--wait SECONDS` | How long to wait for a board to be plugged in. Default 60. |
| `--yes`, `-y` | Ask no questions. Anything that would need an answer becomes an error instead, which suits scripts and CI. |
| `--verbose` | Show every `arduino-cli` command and its full output |

The steps, each skipped when already done:

1. **Arduino tooling.** Uses `arduino-cli` from `$ARDUINO_CLI`, then your `PATH`, then `~/.tinyfed/bin`. If none is found it offers to download the official build.
2. **Board support and libraries.** Installs the `arduino:mbed_nano` core and the libraries the sketch includes.
3. **Compile.** Builds for `arduino:mbed_nano:nano33ble` with `lib/device` on the library path. For `--rev 2` it defines `NANO33_BLE_SENSE_REV2`, the same as uncommenting that line in the sketch.
4. **Find the board.** Looks for a Nano 33 BLE on USB and waits for one if none is there.
5. **Upload.**

```bash
./tinyfed flash --rev 2                        # fall detection on a Rev2 board
./tinyfed flash minimal --port /dev/ttyACM0    # the minimal sketch on a named port
./tinyfed flash --rev 1 --compile-only --yes   # check that it builds, in CI
```

## tinyfed doctor

Shows what is installed and which boards are connected. Changes nothing.

```bash
./tinyfed doctor
```

```text Output
TinyFed doctor
  ok  arduino-cli 1.5.1 (/opt/homebrew/bin/arduino-cli)
  ok  arduino:mbed_nano is installed
  ok  ArduinoBLE is installed
  ok  Arduino_LSM9DS1 is installed
  --  Arduino_BMI270_BMM150 is not installed yet. `tinyfed flash` installs it when a sketch needs it.
  ok  Arduino Nano 33 BLE on /dev/cu.usbmodem1101
```

It exits with status 0 only when everything is installed and a board is connected.

## tinyfed monitor

Shows what the board prints over USB at 115,200 baud. Stop it with Ctrl-C.

```bash
./tinyfed monitor [--port PORT]
```

## Environment

| Variable | Meaning |
| -------- | ------- |
| `ARDUINO_CLI` | Path of the `arduino-cli` to use |
| `TINYFED_HOME` | Where downloads and build output go. Default `~/.tinyfed`. |
| `NO_COLOR` | Set to turn coloured output off |

## Exit status

`0` on success, `1` when something stopped it (the message says what to do), `130` when interrupted.
