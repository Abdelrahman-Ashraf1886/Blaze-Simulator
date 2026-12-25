"""P07. Run the pinned ArduCopter SITL on Linux against the Blaze JSON plant."""
import argparse
from contextlib import ExitStack
import hashlib
import json
import math
import os
from pathlib import Path
import signal
import socket
import struct
import subprocess
import tempfile
import time

from pymavlink import mavutil

from arducopter_link import ARGS, BINARY, HOME, SIM, prepare
from phase6 import owned, process, require
from px4_square import reference

PINNED = "37e8502e9dd7ed19f4e825c37e2992f4128d41f1cc92837c1dc07a172b62cb1e"
# A source build of the same commit has another hash. Name it on purpose in BLAZE_COPTER_SHA256: every
# report then carries that hash instead of the pinned one.
FIRMWARE = os.environ.get("BLAZE_COPTER_SHA256", PINNED)
EPOCH = 50.
CASES = ("square", "gps", "compass", "external", "disconnect", "restart")
# Keep the separate electrical fault and disarmed warmup out of the six acceptance cases.
WARMUP = "stationary-imu"
WARMUP_SECONDS = 230
LOW_PACK = "undervoltage"
LOW_PACK_R = .25
LOW_PACK_PARAMETERS = dict(BATT_LOW_VOLT=9.6, BATT_LOW_TIMER=10, BATT_FS_LOW_ACT=1)
# Route-relative seconds. The PX4 route started at boot 14 s with GPS events at 22/25/43 s.
FAULTS = {
    "gps": [(8, "SIM_GPS1_ACC", 2), (9, "SIM_GPS1_NUMSATS", 7), (10, "SIM_GPS1_NUMSATS", 5),
            (11, "SIM_GPS1_ENABLE", 0), (29, "SIM_GPS1_ENABLE", 1),
            (29, "SIM_GPS1_NUMSATS", 10), (29, "SIM_GPS1_ACC", .3)],
    "compass": [(11, "SIM_MAG1_OFS_X", 160), (16, "SIM_MAG1_OFS_X", 5),
                (18, "SIM_MAG1_FAIL", 1), (29, "SIM_MAG1_FAIL", 0)],
}


def profile(folder, external, low_pack=False):
    path = prepare(folder)
    parm = folder / "defaults.parm"
    params = dict(line.split(",", 1) for line in parm.read_text().splitlines()
                  if line and not line.startswith("#"))
    # The simulated pack starts at 10 V. Keep preflight checks active.
    # The virtual airframe has one IMU. Reset the unused second sensor's calibration.
    data = json.loads(path.read_text())
    battery = data["vehicleLoad"]["propulsion"]["battery"]
    params.update(BATT_LOW_VOLT=9, BATT_CAPACITY=round(battery["capacityC"] / 3.6), INS_ACC_ID=2753028)
    if low_pack:
        # Test-only sag at load with a healthy open circuit. No artificial
        # battery messages, forced arming, or command to land from the pilot.
        params.update(LOW_PACK_PARAMETERS)
        battery["internalResistanceOhm"] = LOW_PACK_R
        path.write_text(json.dumps(data, indent=2) + "\n")
    for axis in "XYZ":
        params["INS_ACC2SCAL_" + axis] = 1
        params["INS_ACC2OFFS_" + axis] = 0
    if external:
        params.update(SIM_GPS1_ENABLE=0, GPS1_TYPE=0, VISO_TYPE=1, SERIAL5_PROTOCOL=2,
                      SIM_VICON_P_SD=.025, SIM_VICON_V_SD=.015, SIM_VICON_RATE=50, SIM_VICON_TMASK=16)
        for bank in range(1, 4):
            for field in ("POSXY", "VELXY", "VELZ"):
                params[f"EK3_SRC{bank}_{field}"] = 6
        data["sensorProfile"]["gps"] = False
        path.write_text(json.dumps(data, indent=2) + "\n")
    parm.write_text("".join(f"{key},{value}\n" for key, value in params.items()))
    return path


def markers(folder):
    results = {}
    for name, east, north in (("east", 10, 0), ("north", 0, 10)):
        with tempfile.TemporaryDirectory() as tmp:
            path = prepare(Path(tmp))
            data = json.loads(path.read_text())
            data["flightStart"]["startPositionM"] = [east, north, .02]
            path.write_text(json.dumps(data))
            with process([BINARY, *SIM, "127.0.0.1:0", path, *ARGS], stdout=subprocess.DEVNULL,
                         stderr=subprocess.PIPE) as engine, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as wire:
                ready = engine.stderr.readline().decode()
                require("Waiting for ArduPilot JSON at 127.0.0.1:" in ready, ready)
                wire.connect(("127.0.0.1", int(ready.rsplit(":", 1)[-1])))
                wire.settimeout(2)
                wire.send(struct.pack("<HHI16H", 18458, 500, 1, *([1000] * 16)))
                point = json.loads(wire.recv(2048))["position"]
                require(math.dist(point, [north, east, -.02]) < .001, "ENU to NED marker mismatch")
                results[name] = point
    (folder / "markers.json").write_text(json.dumps(results, indent=2) + "\n")


def drive(link, child, engine, case):
    """Use SITL time and health information. Never read the evaluator's position."""
    def command(key, *args):
        link.mav.command_long_send(1, 1, key, 0, *args, *([0.] * (7 - len(args))))

    t = last = beat = 0.
    sent = set()
    events, changes = [], []
    active = False
    limit = time.monotonic() + 135
    while True:
        require(child.poll() is None and engine.poll() is None and time.monotonic() < limit,
                "SITL exited or timed out")
        msg = link.recv_match(blocking=True, timeout=.3)
        if msg is None or msg.get_srcSystem() != 1 or msg.get_srcComponent() != 1:
            continue
        kind = msg.get_type()
        if kind == "HEARTBEAT":
            require(msg.autopilot == 3 and msg.type == 2, "Expected ArduCopter quad")
            active = bool(msg.base_mode & 128)
            if "clock" not in sent:
                require(not active, "New session not idle")
                command(511, 30, 20000)  # ATTITUDE, 50 Hz
                sent.add("clock")
        if kind == "COMMAND_ACK":
            require(msg.result in (0, 5), f"Command {msg.command} rejected ({msg.result}): {events[-3:]}")
        if kind == "STATUSTEXT":
            events.append([round(t, 3), msg.text])
        if kind == "PARAM_VALUE" and msg.param_id.startswith("SIM_"):
            changes.append([round(t, 3), msg.param_id, round(msg.param_value, 6)])
        if kind != "ATTITUDE":
            continue
        t = msg.time_boot_ms * .001
        require(abs(msg.roll) < 1.2 and abs(msg.pitch) < 1.2, "Excessive simulated tilt")
        if t > beat + .5:
            link.mav.heartbeat_send(6, 8, 0, 0, 4)
            beat = t
        if case in ("restart", WARMUP):
            require(not active, f"{case} unexpectedly armed")
            # Stopping the process can leave a partial final DataFlash block.
            # Log beyond the fixed 230 s window. Never fit the extra samples.
            if t > (WARMUP_SECONDS + 3 if case == WARMUP else 6):
                break
            continue
        if case == "external" and t > 12 and "origin" not in sent:
            link.mav.set_gps_global_origin_send(1, round(HOME[0]*1e7), round(HOME[1]*1e7), 0)
            sent.add("origin")
        if t >= 45 and "guided" not in sent:
            source = "using external nav data" if case == "external" else "using GPS"
            require(any(source in text for _, text in events), f"Missing EKF3 source: {source}")
            command(176, 1, 4)  # GUIDED
            sent.add("guided")
        if t >= 47 and "arm" not in sent:
            command(400, 1)
            sent.add("arm")
        dt = t - EPOCH
        if dt >= 0 and "takeoff" not in sent:
            require(active, "SITL did not arm")
            command(22, 0, 0, 0, 0, 0, 0, 3)
            sent.add("takeoff")
        if case == "disconnect" and dt >= 11:
            require(active, "Expected flight before loss")
            child.send_signal(signal.SIGSTOP)  # withhold JSON from the engine
            start = time.monotonic()
            require(engine.wait(timeout=5) != 0, "Engine did not fail closed")
            return dict(stoppedAtS=t, engineExit=engine.returncode,
                        wallTimeoutS=round(time.monotonic() - start, 3))
        for at, key, value in FAULTS.get(case, ()):
            if dt >= at and (at, key) not in sent:
                link.mav.param_set_send(1, 1, key.encode(), value, 9)
                sent.add((at, key))
        # GPS and battery faults must trigger LAND without a pilot request.
        end = 27 if case == LOW_PACK else 42 if case in FAULTS else 96
        if 1.4 <= dt < end and t-last >= .019 and active:
            pos, vel = reference(dt)
            link.mav.set_position_target_local_ned_send(msg.time_boot_ms, 1, 1, 1, 0x9c0,
                                                       *pos, *vel, 0., 0., 0., math.pi/2, 0.)
            last = t
        if dt >= end and case not in ("gps", LOW_PACK) and "land" not in sent:
            command(176, 1, 9)
            sent.add("land")
        if dt >= end + 19:
            require(not active, "No confirmed disarm")
            break
    for at, key, value in FAULTS.get(case, ()):
        require(any(0 <= stamp - EPOCH - at < .5 and key == p and value == x
                    for stamp, p, x in changes), f"Missing fault confirmation {key} at {at}")
    return dict(events=events, changes=changes, requestedLand="land" in sent)


def flight(exe, folder, case, *, zero_gyro_drift=False, gyro_fit=None, speedup=6, start=None, sitl=None):
    """`start` adds flight-start fields such as wind. `sitl` adds simulator parameters."""
    require(not zero_gyro_drift or case == "gps", "The zero-drift control is GPS-only")
    folder.mkdir(parents=True, exist_ok=False)
    external = case == "external"
    path = profile(folder, external, case == LOW_PACK)
    if start:
        data = json.loads(path.read_text())
        data["flightStart"].update(start)
        path.write_text(json.dumps(data, indent=2) + "\n")
    if sitl:
        with (folder / "defaults.parm").open("a") as parm:
            parm.write("".join(f"{name},{value}\n" for name, value in sitl.items()))
    if gyro_fit is not None:
        require(case in ("gps", "square") and not zero_gyro_drift, "Unexpected gyro fit case")
        with (folder / "defaults.parm").open("a") as parm:
            for name, value in gyro_fit.items():
                parm.write(f"{name},{value}\n")
    if zero_gyro_drift:
        # Diagnostic counterfactual only. Keep the acceptance profile untouched.
        with (folder / "defaults.parm").open("a") as parm:
            parm.write("SIM_DRIFT_SPEED,0\n")
    args = [exe, "--model", "JSON:127.0.0.1", "--home", ",".join(map(str, HOME)), "--speedup", str(speedup),
            "--rate", "500", "--defaults", folder / "defaults.parm", "--serial0", "none",
            "--serial1", "tcp:5761:nowait", "--serial2", "none"]
    if external:
        args += ["--serial5", "sim:vicon"]
    with ExitStack() as stack:
        tmp = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=folder)))
        trace, bl, fw = [stack.enter_context((folder / name).open("wb"))
                         for name in ("trace.ndjson", "blaze.log", "firmware.log")]
        engine = stack.enter_context(process([BINARY, *SIM, "127.0.0.1:9002", path, *ARGS], stderr=bl, stdout=trace))
        for _ in range(250):
            if b"Waiting for ArduPilot" in (folder / "blaze.log").read_bytes():
                break
            time.sleep(.02)
        owned(engine, "udp", 9002)
        child = stack.enter_context(process(args, cwd=tmp, stdout=fw, stderr=fw))
        time.sleep(.4)
        owned(child, "tcp", 5761)
        link = mavutil.mavlink_connection("tcp:127.0.0.1:5761", source_system=255)
        stack.callback(link.close)
        stats = drive(link, child, engine, case)
        if case != "disconnect":
            child.terminate()
            child.wait(timeout=5)
            log, = tmp.rglob("*.BIN")
            log.rename(folder / "flight.BIN")
    if case == "disconnect":
        require("ArduPilot JSON timed out after 2000 ms" in (folder / "blaze.log").read_text(),
                "Unexpected engine exit during loss test")
    if gyro_fit is not None:
        stats["gyroProfile"] = gyro_fit
    stats.update(case=case, epoch=EPOCH, firmwareSha256=FIRMWARE,
                 engineSha256=hashlib.sha256(BINARY.read_bytes()).hexdigest())
    (folder / "run.json").write_text(json.dumps(stats, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--copter", type=Path, required=True)
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--case", choices=(*CASES, LOW_PACK))
    parser.add_argument("--imu-warmup", type=Path, help="P07 cold-start diagnostic only. Feed a disarmed run.")
    options = parser.parse_args()
    fit = None
    if options.imu_warmup:
        from arducopter_thermal import calibration
        require(options.case in ("gps", "square"), "--imu-warmup requires --case gps or --case square")
        fit, _, _ = calibration(options.imu_warmup.resolve())
    source = options.copter.resolve(strict=True)
    require(hashlib.sha256(source.read_bytes()).hexdigest() == FIRMWARE, "Expected the P06 Linux SITL binary")
    root = options.runs.resolve()
    root.mkdir(exist_ok=True, parents=True)
    markers(root)
    for scenario in ([options.case] if options.case else CASES):
        flight(source, root / scenario, scenario, gyro_fit=fit, speedup=4 if fit else 6)
        print(scenario, "captured", flush=True)
