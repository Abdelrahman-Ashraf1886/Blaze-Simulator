"""Qualify the shared ArduPilot JSON bridge with a disarmed Linux SITL process."""
import argparse
import hashlib
import json
import lzma
from pathlib import Path
import socket
import struct
import subprocess
import tempfile
import time

from pymavlink import DFReader, mavutil
from phase6 import BINARY, model, process, require

HOME = (30.828385, 28.880146, 0, 90)
SIM = ["--autopilot", "ardupilot-sitl"]
ARGS = ["--sensor-profile-applied", "--emit-trace"]


def prepare(out):
    vehicle = model(dict(ground=dict(friction=.65, restitution=.05), obstacles=[]), [0., 0., .02], "ideal", 42)
    del vehicle["sensorSuite"]  # ArduCopter constructs its sensors from the JSON state.
    vehicle.update(home=dict(latitudeDeg=HOME[0], longitudeDeg=HOME[1], altitudeM=HOME[2]),
                   pwmRange=[1000, 2000], sensorProfile=dict(imu=True, barometer=True, gps=True,
                                                            compass=True, positionEstimator=True))
    path = out / "model.json"
    path.write_text(json.dumps(vehicle, indent=2) + "\n")
    params = subprocess.check_output([BINARY, "--autopilot", "ardupilot-params", path], text=True)
    defaults = ["FRAME_CLASS,1", "FRAME_TYPE,1", "BATT_MONITOR,4", "SERIAL1_PROTOCOL,2",
                "SIM_RATE_HZ,500", "SCHED_LOOP_RATE,250", "LOG_DISARMED,1",
                "COMPASS_OFS_X,5", "COMPASS_OFS_Y,13", "COMPASS_OFS_Z,-18"]
    for axis in "XYZ":
        defaults.extend([f"INS_ACCOFFS_{axis},0.001", f"INS_ACCSCAL_{axis},1.001"])
    for i in range(1, 5):
        defaults.extend([f"RC{i}_MIN,1000", f"RC{i}_MAX,2000", f"RC{i}_TRIM,1500"])
    (out / "defaults.parm").write_text("\n".join(defaults) + "\n" + params)
    return path


def protocol(path, reset):
    with process([BINARY, *SIM, "127.0.0.1:0", path, *ARGS],
                 stderr=subprocess.PIPE, stdout=subprocess.PIPE) as engine, \
            socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as wire:
        ready = engine.stderr.readline().decode()
        require("Waiting for ArduPilot JSON at 127.0.0.1:" in ready, ready)
        wire.connect(("127.0.0.1", int(ready.rsplit(":", 1)[-1])))
        wire.settimeout(1)

        def frame(sequence, motor=0):
            pwm = [1000] * 16
            if motor:
                pwm[motor-1] = 2000
            return struct.pack("<HHI16H", 18458, 500, sequence, *pwm)

        wire.send(frame(10))
        first = wire.recv(2048)
        require(json.loads(first)["timestamp"] == .002, "Stale simulation clock")
        wire.send(frame(10, 1))
        require(wire.recv(2048) == first, "Duplicate changed response")
        for i in range(1, 5):
            wire.send(frame(10+i, i))
            require(abs(json.loads(wire.recv(2048))["timestamp"] - .002*(1+i)) < 1e-10, "Step count")
        wire.send(frame(0 if reset else 13))
        output, error = engine.communicate(timeout=4)
        require(engine.returncode and b"counter reset" in error, "Old or reset counter ignored")
        expected = [[0.] * 4] + [[float(i == j) for i in range(4)] for j in range(4)]
        require([json.loads(x)["motors"] for x in output.splitlines()] == expected, "PWM map changed")


def read_log(log):
    reader = DFReader.DFReader_binary(str(log))
    last = {}
    build = None
    while (msg := reader.recv_msg()) is not None:
        kind = msg.get_type()
        if kind == "MSG" and msg.Message.startswith("ArduCopter V"):
            build = msg.Message
        if kind in ("GPS", "RCOU", "XKF1", "ORGN", "XKF4"):
            last[kind] = msg
        if kind == "RCOU":
            require(msg.C1 == msg.C2 == msg.C3 == msg.C4 == 1000, "Non-idle motor in DataFlash")
    require(build and build.startswith("ArduCopter V4.7.3"), "Expected a 4.7.3 flight log")
    require(last["GPS"].Status >= 3 and last["XKF4"].FS == 0, "No healthy EKF3 observation")
    origin = last["ORGN"]
    require(abs(origin.Lat - HOME[0]) < 1.e-6 and abs(origin.Lng - HOME[1]) < 1.e-6, "Unexpected origin")
    return dict(build=build, origin=[origin.Lat, origin.Lng, origin.Alt], yawDeg=last["XKF1"].Yaw,
                gpsFix=last["GPS"].Status, ekfFaultBits=last["XKF4"].FS)


def qualify(exe, out):
    out.mkdir(parents=True, exist_ok=False)
    path = prepare(out)
    protocol(path, False)
    protocol(path, True)
    with tempfile.TemporaryDirectory() as tmp, (out / "blaze.log").open("wb") as bl, \
            (out / "firmware.log").open("wb") as fw, (out / "trace.ndjson").open("wb") as trace, \
            process([BINARY, *SIM, "127.0.0.1:9002", path, *ARGS], stderr=bl, stdout=trace) as engine:
        end = time.monotonic()+45
        while b"Waiting for ArduPilot" not in (out / "blaze.log").read_bytes():
            require(engine.poll() is None and time.monotonic() < end, "JSON startup failed")
            time.sleep(.02)
        args = [exe, "--model", "JSON:127.0.0.1", "--home", ",".join(map(str, HOME)),
                "--speedup", "3", "--rate", "500", "--defaults", out / "defaults.parm",
                "--serial0", "none", "--serial1", "udpclient:127.0.0.1:14565", "--serial2", "none"]
        wire = mavutil.mavlink_connection("udpin:127.0.0.1:14565")
        beats = 0
        try:
            with process(args, stdout=fw, stderr=fw, cwd=tmp) as child:
                while beats < 27:
                    require(child.poll() is None and engine.poll() is None and time.monotonic() < end, "Heartbeat timeout")
                    msg = wire.recv_match(type="HEARTBEAT", blocking=True, timeout=.3)
                    if msg is not None:
                        require(msg.autopilot == 3 and not (msg.base_mode & 128), "Expected disarmed ArduPilot")
                        beats += 1
                child.terminate()
                child.wait(timeout=5)
        finally:
            wire.close()
        log, = Path(tmp).rglob("*.BIN")
        stats = read_log(log)
        raw = log.read_bytes()
        (out / "idle.BIN.xz").write_bytes(lzma.compress(raw))
    rows = [json.loads(line) for line in (out / "trace.ndjson").read_text().splitlines()]
    times = [r["ms"] for r in rows]
    require(all(b-a == 2 for a, b in zip(times[-1001:], times[-1000:])), "Expected steady 500 Hz JSON")
    require(all(max(r["motors"]) == 0. for r in rows), "Non-idle JSON input")
    stats.update(firmwareSha256=hashlib.sha256(exe.read_bytes()).hexdigest(),
                 dataFlashSha256=hashlib.sha256(raw).hexdigest(), idleMs=times[-1],
                 jsonPort=9002, mavlinkPort=14565, heartbeats=beats, steadyRateHz=500,
                 protocolTests=["duplicate reply", "four PWM channels", "late frame", "reset", "fresh clock"])
    (out / "summary.json").write_text(json.dumps(stats, indent=2) + "\n")
    print(stats)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--copter", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    options = parser.parse_args()
    qualify(options.copter.resolve(strict=True), options.out.resolve())
