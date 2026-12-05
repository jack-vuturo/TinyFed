#!/usr/bin/env python3
"""tinyfed: first-time setup of a TinyFed board from one command.

    ./tinyfed flash                  # the fall-detection sensor, onto the board that is plugged in
    ./tinyfed flash minimal          # the minimal example instead
    ./tinyfed flash path/to/Sketch   # your own sketch
    ./tinyfed doctor                 # what is installed, and which boards are connected

`flash` does everything the Arduino IDE route asks of a person: it finds (or
downloads) arduino-cli, installs the board support for the Arduino Nano 33 BLE
and the libraries the sketch includes, finds the board's port, compiles the
sketch against this repository's device library (lib/device), and uploads it.
Every step that is already done is skipped, so running it again is quick.

Python 3.9 or newer, standard library only.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
HOME = Path(os.environ.get("TINYFED_HOME") or Path.home() / ".tinyfed")

FQBN = "arduino:mbed_nano:nano33ble"   # Nano 33 BLE and BLE Sense, Rev1 and Rev2
CORE = "arduino:mbed_nano"
REV2_DEFINE = "NANO33_BLE_SENSE_REV2"

SKETCHES = {
    "fall-detection": REPO / "examples/fall-detection/firmware/FedTinyFall",
    "minimal": REPO / "examples/minimal/Minimal",
}
# Header a sketch includes -> the Arduino library that provides it.
LIBRARIES = {
    "ArduinoBLE.h": "ArduinoBLE",
    "Arduino_LSM9DS1.h": "Arduino_LSM9DS1",              # the IMU on a Nano 33 BLE Sense Rev1
    "Arduino_BMI270_BMM150.h": "Arduino_BMI270_BMM150",  # the IMU on a Rev2
}
DOWNLOADS = {  # (system, machine) -> official arduino-cli build
    ("Darwin", "arm64"): "macOS_ARM64.tar.gz",
    ("Darwin", "x86_64"): "macOS_64bit.tar.gz",
    ("Linux", "x86_64"): "Linux_64bit.tar.gz",
    ("Linux", "aarch64"): "Linux_ARM64.tar.gz",
    ("Linux", "armv7l"): "Linux_ARMv7.tar.gz",
    ("Windows", "AMD64"): "Windows_64bit.zip",
}
DOWNLOAD_BASE = "https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_"

COLOR = sys.stdout.isatty() and os.environ.get("NO_COLOR") is None and os.name != "nt"


def paint(code: str, text: str) -> str:
    return f"\033[{code}m{text}\033[0m" if COLOR else text


def step(number: int, total: int, title: str) -> None:
    print(f"\n{paint('1', f'[{number}/{total}] {title}')}")


def note(text: str) -> None:
    print(f"      {text}")


def done(text: str) -> None:
    print(f"  {paint('32', 'ok')}  {text}")


class Problem(Exception):
    """Something the person has to fix. The message says what and how."""


def confirm(question: str, assume_yes: bool) -> bool:
    if assume_yes:
        return True
    if not sys.stdin.isatty():
        raise Problem(f"{question}\n      Run again with --yes to allow it.")
    return input(f"      {question} [Y/n] ").strip().lower() in ("", "y", "yes")


# ---- arduino-cli ---------------------------------------------------------------

def find_arduino_cli() -> str | None:
    """The arduino-cli to use: $ARDUINO_CLI, one on PATH, or the copy tinyfed downloaded."""
    explicit = os.environ.get("ARDUINO_CLI")
    if explicit:
        return explicit
    local = HOME / "bin" / ("arduino-cli.exe" if os.name == "nt" else "arduino-cli")
    return shutil.which("arduino-cli") or (str(local) if local.exists() else None)


def download_arduino_cli(assume_yes: bool) -> str:
    key = (platform.system(), platform.machine())
    name = DOWNLOADS.get(key)
    if name is None:
        raise Problem(
            f"There is no ready-made arduino-cli for {key[0]} {key[1]}.\n"
            "      Install it yourself (https://arduino.github.io/arduino-cli/latest/installation/), then run this again."
        )
    url = DOWNLOAD_BASE + name
    target = HOME / "bin"
    if not confirm(f"arduino-cli is not installed. Download it from {url} into {target}?", assume_yes):
        raise Problem("arduino-cli is needed to compile and upload. Nothing was changed.")
    note(f"Downloading {url}")
    with urllib.request.urlopen(url, timeout=120) as response:  # noqa: S310 (fixed https URL)
        blob = response.read()
    target.mkdir(parents=True, exist_ok=True)
    binary = "arduino-cli.exe" if name.endswith(".zip") else "arduino-cli"
    if name.endswith(".zip"):
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            (target / binary).write_bytes(archive.read(binary))
    else:
        with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as archive:
            member = archive.extractfile(binary)
            if member is None:
                raise Problem(f"The download from {url} did not contain arduino-cli.")
            (target / binary).write_bytes(member.read())
    (target / binary).chmod(0o755)
    return str(target / binary)


class Arduino:
    def __init__(self, binary: str, verbose: bool = False):
        self.binary = binary
        self.verbose = verbose

    def run(self, *args: str, quiet: bool = False) -> subprocess.CompletedProcess:
        """Runs arduino-cli. `quiet` captures output (shown only if it fails)."""
        command = [self.binary, *args]
        if self.verbose:
            note("$ " + " ".join(command))
        capture = quiet and not self.verbose
        result = subprocess.run(command, text=True, capture_output=capture)
        if result.returncode != 0:
            if capture:
                sys.stderr.write(result.stdout + result.stderr)
            raise Problem(f"`arduino-cli {' '.join(args[:3])} ...` failed (exit {result.returncode}).")
        return result

    def json(self, *args: str):
        result = subprocess.run([self.binary, *args, "--format", "json"], text=True, capture_output=True)
        if result.returncode != 0:
            raise Problem(f"`arduino-cli {' '.join(args)}` failed:\n{result.stderr.strip()}")
        return json.loads(result.stdout or "null")

    def version(self) -> str:
        data = self.json("version")
        return str(data.get("VersionString") or data.get("version") or "unknown")

    def installed_cores(self) -> set[str]:
        data = self.json("core", "list")
        platforms = data.get("platforms", []) if isinstance(data, dict) else data or []
        return {p["id"] for p in platforms if p.get("installed_version") or p.get("installed")}

    def installed_libraries(self) -> set[str]:
        data = self.json("lib", "list")
        entries = data.get("installed_libraries", []) if isinstance(data, dict) else data or []
        return {e["library"]["name"] for e in entries}

    def boards(self) -> list[dict]:
        """Connected serial ports, each with the board arduino-cli recognised on it (if any)."""
        data = self.json("board", "list")
        entries = data.get("detected_ports", []) if isinstance(data, dict) else data or []
        found = []
        for entry in entries:
            port = entry.get("port", {})
            matches = entry.get("matching_boards") or []
            found.append({
                "port": port.get("address", ""),
                "protocol": port.get("protocol", ""),
                "name": matches[0].get("name", "") if matches else "",
                "fqbn": matches[0].get("fqbn", "") if matches else "",
            })
        return found


def get_arduino(args) -> Arduino:
    binary = find_arduino_cli() or download_arduino_cli(args.yes)
    return Arduino(binary, verbose=args.verbose)


# ---- sketches ------------------------------------------------------------------

def resolve_sketch(name: str) -> Path:
    path = SKETCHES.get(name) or Path(name).expanduser().resolve()
    if path.is_file() and path.suffix == ".ino":
        path = path.parent
    if not path.is_dir() or not (path / f"{path.name}.ino").exists():
        known = ", ".join(SKETCHES)
        raise Problem(
            f"No sketch at {path}.\n"
            f"      Give one of: {known}, or the folder of a sketch (it must hold <folder name>.ino)."
        )
    return path


def sketch_source(sketch: Path) -> str:
    return "\n".join(p.read_text(encoding="utf-8", errors="replace")
                     for p in sorted(sketch.iterdir()) if p.suffix in (".ino", ".h", ".cpp", ".c"))


def needs_revision(source: str) -> bool:
    """True if the sketch builds differently for a Nano 33 BLE Sense Rev2."""
    return REV2_DEFINE in source


def required_libraries(source: str, rev: int | None) -> list[str]:
    included = set(re.findall(r'#include\s*[<"]([^>"]+)[>"]', source))
    wanted = [library for header, library in LIBRARIES.items() if header in included]
    if needs_revision(source):  # only the IMU library for the board in hand
        wanted = [w for w in wanted if w != ("Arduino_LSM9DS1" if rev == 2 else "Arduino_BMI270_BMM150")]
    if "FedTiny.h" in included and "ArduinoBLE" not in wanted:
        wanted.insert(0, "ArduinoBLE")  # the device library depends on it
    return wanted


def ask_revision(assume_yes: bool) -> int:
    if assume_yes or not sys.stdin.isatty():
        raise Problem(
            "This sketch reads the IMU, which differs between board revisions.\n"
            "      Say which board you have with --rev 1 or --rev 2 "
            "(a Rev2 has \"Rev2\" printed on the underside)."
        )
    note("This sketch reads the IMU, which differs between board revisions.")
    note("A Rev2 has \"Rev2\" printed on the underside; a Rev1 has no revision mark.")
    while True:
        answer = input("      Which Nano 33 BLE Sense do you have? [1/2] ").strip()
        if answer in ("1", "2"):
            return int(answer)


def compile_args(sketch: Path, rev: int | None, build_dir: Path | None = None) -> list[str]:
    args = ["compile", "--fqbn", FQBN, "--library", str(REPO / "lib/device")]
    if rev == 2:
        # Same effect as uncommenting `#define NANO33_BLE_SENSE_REV2` in the sketch.
        args += ["--build-property", f"compiler.cpp.extra_flags=-D{REV2_DEFINE}"]
    if build_dir is not None:
        args += ["--build-path", str(build_dir)]
    return [*args, str(sketch)]


# ---- the board -----------------------------------------------------------------

def is_nano(board: dict) -> bool:
    return board["fqbn"].startswith("arduino:mbed_nano:nano33ble")


def find_port(arduino: Arduino, wanted: str | None, wait_seconds: int, assume_yes: bool) -> str:
    if wanted:
        return wanted
    deadline = time.monotonic() + wait_seconds
    told = False
    while True:
        nanos = [b for b in arduino.boards() if is_nano(b)]
        if len(nanos) == 1:
            return nanos[0]["port"]
        if len(nanos) > 1:
            if assume_yes or not sys.stdin.isatty():
                ports = ", ".join(b["port"] for b in nanos)
                raise Problem(f"More than one Nano 33 BLE is connected ({ports}). Pick one with --port.")
            for i, b in enumerate(nanos, 1):
                note(f"{i}. {b['port']}  {b['name']}")
            while True:
                answer = input(f"      Which board? [1-{len(nanos)}] ").strip()
                if answer.isdigit() and 1 <= int(answer) <= len(nanos):
                    return nanos[int(answer) - 1]["port"]
        if time.monotonic() >= deadline:
            raise Problem(
                "No Arduino Nano 33 BLE was found on USB.\n"
                "      Check the cable carries data (many charge-only cables do not), then press the\n"
                "      board's button twice quickly: the orange light pulses when it is ready for an upload.\n"
                "      If the board is there but not recognised, name its port with --port (see `tinyfed doctor`)."
            )
        if not told:
            note("Waiting for a Nano 33 BLE on USB. Plug it in now...")
            told = True
        time.sleep(1.5)


# ---- commands ------------------------------------------------------------------

def cmd_flash(args) -> int:
    sketch = resolve_sketch(args.sketch)
    source = sketch_source(sketch)
    total = 4 if args.compile_only else 5
    print(f"{paint('1', 'TinyFed')}  {sketch.name} -> Arduino Nano 33 BLE")

    step(1, total, "Arduino tooling")
    arduino = get_arduino(args)
    done(f"arduino-cli {arduino.version()} ({arduino.binary})")

    rev = args.rev
    if rev is None and needs_revision(source):
        rev = ask_revision(args.yes)

    step(2, total, "Board support and libraries")
    if CORE in arduino.installed_cores():
        done(f"{CORE} is installed")
    else:
        note(f"Installing {CORE}. This downloads a few hundred megabytes the first time.")
        arduino.run("core", "update-index", quiet=True)
        arduino.run("core", "install", CORE)
        done(f"{CORE} installed")
    have = arduino.installed_libraries()
    for library in required_libraries(source, rev):
        if library in have:
            done(f"{library} is installed")
        else:
            arduino.run("lib", "install", library, quiet=True)
            done(f"{library} installed")
    done("FedTiny device library, used straight from lib/device")

    step(3, total, "Compile")
    build_dir = HOME / "build" / sketch.name
    build_dir.mkdir(parents=True, exist_ok=True)
    note(f"{sketch}" + (f"  (Rev{rev} IMU)" if rev and needs_revision(source) else ""))
    arduino.run(*compile_args(sketch, rev, build_dir), quiet=True)
    done("Compiled")

    if args.compile_only:
        step(4, total, "Upload skipped (--compile-only)")
        note(f"The firmware is in {build_dir}")
        return 0

    step(4, total, "Find the board")
    port = find_port(arduino, args.port, args.wait, args.yes)
    done(f"Board on {port}")

    step(5, total, "Upload")
    try:
        arduino.run("upload", "--fqbn", FQBN, "--port", port, "--input-dir", str(build_dir), str(sketch))
    except Problem as problem:
        raise Problem(
            f"{problem}\n"
            "      Press the board's button twice quickly so the orange light pulses, then run this again.\n"
            "      The port can change when the board enters that mode; leave out --port to find it again.\n"
            "      On Linux, a permissions error means your user is not in the `dialout` group."
        ) from None
    done("Uploaded")

    print(f"\n{paint('1', 'The board is running ' + sketch.name + '.')}")
    if sketch == SKETCHES["fall-detection"]:
        print("It advertises as FedTiny-XXXX. The light blinks once a second while it waits to be paired:\n"
              "open the app and choose \"Find my sensor\".")
    else:
        print("It is advertising over Bluetooth now. `tinyfed monitor` shows what it prints.")
    return 0


def cmd_doctor(args) -> int:
    print(paint("1", "TinyFed doctor"))
    binary = find_arduino_cli()
    if binary is None:
        print("  --  arduino-cli is not installed. `tinyfed flash` offers to download it.")
        return 1
    arduino = Arduino(binary, args.verbose)
    done(f"arduino-cli {arduino.version()} ({binary})")
    cores, libraries = arduino.installed_cores(), arduino.installed_libraries()
    missing = 0
    for label, present in [(CORE, CORE in cores), *((lib, lib in libraries) for lib in LIBRARIES.values())]:
        if present:
            done(f"{label} is installed")
        else:
            missing += 1
            print(f"  --  {label} is not installed yet. `tinyfed flash` installs it when a sketch needs it.")
    boards = arduino.boards()
    nanos = [b for b in boards if is_nano(b)]
    for b in nanos:
        done(f"{b['name']} on {b['port']}")
    if not nanos:
        print("  --  No Nano 33 BLE on USB right now.")
        others = [b["port"] for b in boards if b["protocol"] == "serial"]
        if others:
            print(f"      Other serial ports: {', '.join(others)}")
    return 0 if nanos and not missing else 1


def cmd_monitor(args) -> int:
    arduino = get_arduino(args)
    port = find_port(arduino, args.port, args.wait, args.yes)
    print(f"Listening on {port} at 115200 baud. Ctrl-C to stop.")
    try:
        subprocess.run([arduino.binary, "monitor", "--port", port, "--config", "baudrate=115200"])
    except KeyboardInterrupt:
        pass
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="tinyfed", description="Set up a TinyFed board: install the Arduino tooling, compile, upload.")
    parser.add_argument("--verbose", action="store_true", help="show every arduino-cli command and its output")
    commands = parser.add_subparsers(dest="command", required=True)

    def board_options(p):
        p.add_argument("--port", help="the board's serial port; found automatically when left out")
        p.add_argument("--wait", type=int, default=60, metavar="SECONDS",
                       help="how long to wait for a board to be plugged in (default 60)")
        p.add_argument("--yes", "-y", action="store_true", help="do not ask questions; fail instead of guessing")
        p.add_argument("--verbose", action="store_true", default=argparse.SUPPRESS, help=argparse.SUPPRESS)

    flash = commands.add_parser("flash", help="install what is missing, compile a sketch and upload it")
    flash.add_argument("sketch", nargs="?", default="fall-detection",
                       help="fall-detection (default), minimal, or the path of a sketch folder")
    flash.add_argument("--rev", type=int, choices=(1, 2),
                       help="Nano 33 BLE Sense revision, for sketches that read the IMU")
    flash.add_argument("--compile-only", action="store_true", help="stop after compiling; no board needed")
    board_options(flash)
    flash.set_defaults(run=cmd_flash)

    doctor = commands.add_parser("doctor", help="show what is installed and which boards are connected")
    doctor.add_argument("--verbose", action="store_true", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    doctor.set_defaults(run=cmd_doctor)

    monitor = commands.add_parser("monitor", help="show what the board prints over USB")
    board_options(monitor)
    monitor.set_defaults(run=cmd_monitor)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.run(args)
    except Problem as problem:
        print(f"\n  {paint('31', 'stopped')}  {problem}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\nStopped.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
