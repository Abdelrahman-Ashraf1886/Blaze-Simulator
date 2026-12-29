"""PX4 v1.16.0 host SITL only. Stock position reference or optional offboard comparison."""
import argparse
import json
import math
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

def read_faults(path):
    return validate_faults(json.loads(path.read_text(encoding="utf-8")))


def validate_faults(faults):
    if not isinstance(faults, list) or any(not isinstance(fault, dict) for fault in faults):
        raise ValueError("faults must be a JSON list of objects")
    return faults


def add_faults(model, faults):
    if faults is not None:
        model["sensorSuite"]["faults"] = validate_faults(faults)
    return model


def reference(seconds):
    # 3 m, 20 s hover, four 10 m legs with 5 s holds. Ease velocity at corners.
    points = [(0., 0., 0.), (0., 0., -3.), (10., 0., -3.), (10., 10., -3.),
              (0., 10., -3.), (0., 0., -3.)]
    for i, start in enumerate([0., 28., 45., 62., 79.]):
        duration = 8. if i == 0 else 12.
        if seconds < start + duration:
            u = max(0., (seconds - start) / duration)
            delta = [b - a for a, b in zip(points[i], points[i+1])]
            pos = [a + d * (.5 - .5 * math.cos(math.pi*u)) for a, d in zip(points[i], delta)]
            vel = [d * math.pi * math.sin(math.pi*u) / (2 * duration) for d in delta]
            return pos, vel
    return points[-1], (0., 0., 0.)


def send(firmware, line):
    firmware.stdin.write((line + "\n").encode())
    firmware.stdin.flush()


def run(build, out, mode, loss, law="stock", seed=42, detailed=False, faults=None):
    from pymavlink import mavutil
    from position_trials import PositionTrial
    from phase5 import ROTOR_AERO
    from phase6 import BINARY, SOURCE, model, require, process

    trial = None if law == "stock" else PositionTrial(law)
    require(not trial or (mode == "reference" and not loss), "Use reference sensors on the calm comparison")
    build = build.resolve()
    require((build / "bin/px4").is_file() and (build / "etc").is_dir(), "Expected PX4 SITL build directory")
    out.mkdir(exist_ok=False, parents=True)
    # `receiver` and `rtk` are shadowed by every building, so they start on open ground.
    survey = mode in ("receiver", "rtk")
    start = [-150., 100., .02] if survey else [0., 0., .02]
    scene = dict(ground=dict(friction=.65, restitution=.05), obstacles=[])
    if detailed:
        scene["rotorAero"] = ROTOR_AERO
    data = add_faults(model(scene, start, mode, seed), faults)
    if loss:
        data["gnssOutageMs"] = [22000, 25000, 43000]
    path = out.resolve() / "model.json"
    path.write_text(json.dumps(data, indent=2) + "\n")
    program = (SOURCE / "px4_square/start.pxh").read_text()
    if survey:
        # Keep PX4's stock 10 s of good GNSS checks. The other modes shorten it to 0.5 s.
        program = program.replace("param set EKF2_REQ_GPS_H 0.5\n", "")
    with (out / "blaze.log").open("wb") as errors, (out / "truth.ndjson").open("wb") as trace, \
            (out / "px4.log").open("wb") as log, tempfile.TemporaryDirectory(dir=out) as temp, \
            process([BINARY, "--autopilot", "px4-sitl", "127.0.0.1:4560", path, "--emit-trace", "--pace-px4"],
                    stdout=trace, stderr=errors) as engine:
        deadline = time.monotonic() + 90
        while b"Waiting for PX4" not in (out / "blaze.log").read_bytes():
            require(engine.poll() is None and time.monotonic() < deadline, "Simulator listener unavailable")
            time.sleep(.02)
        # Each run gets its own logger configuration, parameters and log directory.
        resources = Path(temp).resolve() / "resources"
        shutil.copytree(build / "etc", resources)
        (resources / "logging").mkdir(exist_ok=True)
        shutil.copyfile(SOURCE / "px4_square/logger_topics.txt", resources / "logging/logger_topics.txt")
        # No network arming. Only the child PX4 shell receives mode, arm and land commands.
        with process([build / "bin/px4", "-s", "/dev/null", resources], cwd=temp,
                     stdin=subprocess.PIPE, stdout=log, stderr=log) as firmware:
            wire = mavutil.mavlink_connection("udpin:127.0.0.1:14540", source_system=201)
            try:
                send(firmware, program)
                last, epoch, land, switched = -1., None, False, False
                while True:
                    require(engine.poll() is None and firmware.poll() is None and time.monotonic() < deadline,
                            "SITL stopped or timed out. Inspect blaze.log and px4.log.")
                    m = wire.recv_match(type="LOCAL_POSITION_NED", blocking=True, timeout=.4)
                    if m is None or m.get_srcSystem() != 1 or m.get_srcComponent() != 1:
                        continue
                    t = m.time_boot_ms * .001
                    if t < last + .018:
                        continue
                    last = t
                    if epoch is None and t >= 12:
                        if b"Ready for takeoff" in (out / "px4.log").read_bytes():
                            epoch = t + 2
                        elif t > 32:
                            raise ValueError("Estimator or commander did not become ready")
                    dt = t - epoch if epoch is not None else -5
                    if dt >= 96 and not land:
                        send(firmware, "commander land")
                        land = True
                    if dt >= 114 or (loss and t >= 60 and switched):
                        break
                    if not land:
                        pos, vel = reference(dt)
                        mask = 0x9c0
                        if trial:
                            vel = trial.velocity(dt, pos, vel, [m.x, m.y, m.z, m.vx, m.vy, m.vz])
                            mask |= 7  # Ignore position. PX4 runs velocity, attitude and rate control.
                        wire.mav.set_position_target_local_ned_send(
                            m.time_boot_ms, 1, 1, 1, mask, *pos, *vel, 0., 0., 0., math.pi/2, 0.)
                    if epoch is not None and not switched and dt >= -1.5:
                        send(firmware, "commander mode offboard\ncommander arm")
                        switched = True
                send(firmware, "commander status\nekf2 status\nlogger stop")
                time.sleep(.25)
                send(firmware, "shutdown")
                require(firmware.wait(timeout=8) == 0, "PX4 shutdown failed")
            finally:
                wire.close()
                for file in Path(temp).glob("log/*/*.ulg"):
                    file.rename(out / "flight.ulg")
    (out / "run.json").write_text(json.dumps(dict(epoch=epoch, mode=mode, loss=loss, law=law, seed=seed, detailed=detailed, faults=faults), indent=2)+"\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--px4", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--mode", choices=["calibrated", "ideal", "reference", "receiver", "rtk"], default="reference")
    parser.add_argument("--loss", action="store_true")
    parser.add_argument("--law", choices=["stock", "pid", "smc", "stsmc"], default="stock")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--faults", type=Path, help="JSON file containing a sensorSuite faults list")
    args = parser.parse_args()
    run(args.px4, args.out, args.mode, args.loss, args.law, args.seed,
        faults=read_faults(args.faults) if args.faults else None)
