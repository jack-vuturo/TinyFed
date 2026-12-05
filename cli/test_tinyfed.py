"""Checks the tinyfed CLI against a stand-in arduino-cli, so no board or
Arduino install is needed: what it installs, how it compiles, where it uploads.

    python -m pytest cli
"""
import json
import os
import stat
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
import tinyfed  # noqa: E402

FAKE = '''#!{python}
import json, os, sys
args = sys.argv[1:]
state = json.load(open(os.environ["FAKE_STATE"]))
with open(os.environ["FAKE_LOG"], "a") as log:
    log.write(json.dumps(args) + "\\n")
if args[:1] == ["version"]:
    print(json.dumps({{"VersionString": "9.9.9"}}))
elif args[:2] == ["core", "list"]:
    print(json.dumps({{"platforms": [{{"id": c, "installed_version": "1"}} for c in state["cores"]]}}))
elif args[:2] == ["lib", "list"]:
    print(json.dumps({{"installed_libraries": [{{"library": {{"name": n}}}} for n in state["libraries"]]}}))
elif args[:2] == ["board", "list"]:
    print(json.dumps({{"detected_ports": state["ports"]}}))
elif args[:1] == ["upload"] and state.get("upload_fails"):
    sys.exit(1)
'''

NANO = {"port": {"address": "/dev/ttyACM0", "protocol": "serial"},
        "matching_boards": [{"name": "Arduino Nano 33 BLE", "fqbn": "arduino:mbed_nano:nano33ble"}]}
OTHER = {"port": {"address": "/dev/ttyS0", "protocol": "serial"}}


@pytest.fixture
def fake(tmp_path, monkeypatch):
    """Installs the stand-in and returns (set_state, calls)."""
    binary = tmp_path / "arduino-cli"
    binary.write_text(FAKE.format(python=sys.executable))
    binary.chmod(binary.stat().st_mode | stat.S_IEXEC)
    state, log = tmp_path / "state.json", tmp_path / "log"
    monkeypatch.setenv("ARDUINO_CLI", str(binary))
    monkeypatch.setenv("FAKE_STATE", str(state))
    monkeypatch.setenv("FAKE_LOG", str(log))
    monkeypatch.setattr(tinyfed, "HOME", tmp_path / "home")

    def set_state(cores=(), libraries=(), ports=(), **extra):
        state.write_text(json.dumps({"cores": list(cores), "libraries": list(libraries), "ports": list(ports), **extra}))

    def calls():
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    set_state()
    return set_state, calls


def changes(calls):
    """The calls that do something, without the read-only queries."""
    return [c for c in calls if "--format" not in c]


def test_first_time_setup_installs_everything_then_uploads(fake):
    set_state, calls = fake
    set_state(ports=[OTHER, NANO])
    assert tinyfed.main(["flash", "--rev", "2", "--yes"]) == 0
    did = changes(calls())
    assert did[0] == ["core", "update-index"]
    assert did[1] == ["core", "install", "arduino:mbed_nano"]
    # Only the IMU library of the board in hand, and Bluetooth.
    assert [c[2] for c in did if c[:2] == ["lib", "install"]] == ["ArduinoBLE", "Arduino_BMI270_BMM150"]
    compile_call = next(c for c in did if c[0] == "compile")
    assert compile_call[compile_call.index("--library") + 1] == str(tinyfed.REPO / "lib/device")
    assert "compiler.cpp.extra_flags=-DNANO33_BLE_SENSE_REV2" in compile_call
    upload = did[-1]
    assert upload[0] == "upload" and upload[upload.index("--port") + 1] == "/dev/ttyACM0"
    # It uploads what it just compiled.
    assert upload[upload.index("--input-dir") + 1] == compile_call[compile_call.index("--build-path") + 1]


def test_nothing_is_reinstalled_when_already_set_up(fake):
    set_state, calls = fake
    set_state(cores=["arduino:mbed_nano"], libraries=["ArduinoBLE", "Arduino_LSM9DS1"], ports=[NANO])
    assert tinyfed.main(["flash", "--rev", "1", "--yes"]) == 0
    did = changes(calls())
    assert [c[0] for c in did] == ["compile", "upload"]
    assert not any("extra_flags" in part for part in did[0])  # Rev1 is the sketch's default


def test_minimal_needs_no_revision_and_no_imu_library(fake):
    set_state, calls = fake
    set_state(cores=["arduino:mbed_nano"])
    assert tinyfed.main(["flash", "minimal", "--compile-only", "--yes"]) == 0
    did = changes(calls())
    assert [c[:3] for c in did[:-1]] == [["lib", "install", "ArduinoBLE"]]
    assert did[-1][0] == "compile" and "upload" not in [c[0] for c in did]


def test_revision_must_be_given_when_it_cannot_be_asked(fake, capsys):
    assert tinyfed.main(["flash", "--yes"]) == 1
    assert "--rev 1 or --rev 2" in capsys.readouterr().err
    assert changes(fake[1]()) == []  # stopped before changing anything


def test_no_board_is_explained(fake, capsys):
    set_state, calls = fake
    set_state(cores=["arduino:mbed_nano"], libraries=["ArduinoBLE", "Arduino_LSM9DS1"], ports=[OTHER])
    assert tinyfed.main(["flash", "--rev", "1", "--yes", "--wait", "0"]) == 1
    assert "No Arduino Nano 33 BLE was found" in capsys.readouterr().err
    assert "upload" not in [c[0] for c in calls()]


def test_two_boards_need_a_port(fake, capsys):
    set_state, calls = fake
    second = {**NANO, "port": {"address": "/dev/ttyACM1", "protocol": "serial"}}
    set_state(cores=["arduino:mbed_nano"], libraries=["ArduinoBLE", "Arduino_LSM9DS1"], ports=[NANO, second])
    assert tinyfed.main(["flash", "--rev", "1", "--yes"]) == 1
    assert "--port" in capsys.readouterr().err
    assert tinyfed.main(["flash", "--rev", "1", "--yes", "--port", "/dev/ttyACM1"]) == 0
    upload = calls()[-1]
    assert upload[upload.index("--port") + 1] == "/dev/ttyACM1"


def test_failed_upload_says_how_to_recover(fake, capsys):
    set_state, _ = fake
    set_state(cores=["arduino:mbed_nano"], libraries=["ArduinoBLE", "Arduino_LSM9DS1"], ports=[NANO], upload_fails=True)
    assert tinyfed.main(["flash", "--rev", "1", "--yes"]) == 1
    assert "twice quickly" in capsys.readouterr().err


def test_unknown_sketch(fake, capsys):
    assert tinyfed.main(["flash", "no-such-sketch", "--yes"]) == 1
    assert "fall-detection, minimal" in capsys.readouterr().err


def test_doctor_reports_boards(fake, capsys):
    set_state, _ = fake
    set_state(cores=["arduino:mbed_nano"], libraries=list(tinyfed.LIBRARIES.values()), ports=[NANO])
    assert tinyfed.main(["doctor"]) == 0
    assert "Arduino Nano 33 BLE on /dev/ttyACM0" in capsys.readouterr().out


def test_download_is_never_silent(monkeypatch, tmp_path):
    """With no arduino-cli and no terminal to ask on, it stops rather than downloading."""
    monkeypatch.delenv("ARDUINO_CLI", raising=False)
    monkeypatch.setattr(tinyfed, "HOME", tmp_path)
    monkeypatch.setattr(tinyfed.shutil, "which", lambda name: None)
    monkeypatch.setattr(tinyfed.sys, "stdin", open(os.devnull))
    with pytest.raises(tinyfed.Problem, match="--yes"):
        tinyfed.download_arduino_cli(assume_yes=False)


def test_bundled_sketches_exist():
    for name in tinyfed.SKETCHES:
        assert tinyfed.resolve_sketch(name).is_dir()
