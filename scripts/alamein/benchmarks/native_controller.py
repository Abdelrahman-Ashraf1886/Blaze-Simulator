"""A06.13: the example C99/C++ controller levels the Quad X from a tilted start in the real engine.

The vehicle rests on a 15 degree ramp, the controller sees only v1 IMU frames, and the scorer
reads the engine's truth trace. Run `npm run engine:build` first."""
import argparse
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from native_flight import engine, vehicle_model  # noqa: E402

FIRMWARE = HERE.parent / "firmware"

# ---------------------------------------------------------------------------------------------
# Acceptance limits, frozen before the first scored run. Do not tune them to a result.
TILT_DEG = 15.               # ramp angle
START_TOLERANCE_DEG = 1.     # truth tilt when the controller arms
SETTLE_DEG, SETTLE_MS = 3., 3000   # below this within 3 s of arming, and for the rest of the run
HOLD_RATE_DPS = 10.          # every body rate after the settle time
AIRBORNE_M = 0.3             # height gained over the resting position after the settle time
ARM_MS, END_MS = 2000, 7000
# ---------------------------------------------------------------------------------------------

# Horizontal axis the ramp is rotated about: a roll tilt, a pitch tilt and both at once.
STARTS = {"roll": (1., 0.), "pitch": (0., 1.), "diagonal": (-math.sqrt(.5), -math.sqrt(.5))}
BUILDS = {"c99": ["cc", "-std=c99"], "cxx11": ["c++", "-std=c++11", "-x", "c++"]}


def ramp_model(axis):
    half = math.radians(TILT_DEG) / 2
    quaternion = [axis[0] * math.sin(half), axis[1] * math.sin(half), 0., math.cos(half)]
    ramp = dict(type="box", id="ramp", center=[0., 0., .5], halfExtents=[1., 1., .1],
                quaternion=quaternion, friction=.65, restitution=0.)
    scene = dict(ground=dict(friction=.65, restitution=.05), obstacles=[ramp])
    top = .5 + .1 / math.cos(math.radians(TILT_DEG))
    return vehicle_model(position=(0., 0., top + .1), scene=scene)


def build(out, kind, flip=None):
    command = BUILDS[kind] + ["-O2", "-Wall", "-Wextra", "-Werror", "-pedantic"]
    if flip is not None:
        command.append(f"-DBLAZE_FLIP_AXIS={flip}")
    program = out / f"{kind}{'' if flip is None else f'-flip{flip}'}"
    subprocess.run(command + [str(FIRMWARE / "host_controller.c"), "-o", str(program), "-lm"], check=True)
    return program


def fly(program, axis, work):
    """One lockstep session. Returns (truth rows, request bytes, reply bytes)."""
    model, trace = work / "model.json", work / "truth.ndjson"
    model.write_text(json.dumps(ramp_model(axis)))
    requests, replies = bytearray(), bytearray()
    child = subprocess.Popen([str(program)], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        with engine(model, trace) as (link, src, sim, log):
            while True:
                request = src.read(44)
                if len(request) != 44:
                    break  # the engine closed the session
                child.stdin.write(request)
                child.stdin.flush()
                reply = child.stdout.read(44)
                requests += request
                replies += reply
                link.sendall(reply)
                if reply[3:4] == b"M" and reply[40] == 2:
                    break
            code = sim.wait(timeout=5)
            log.seek(0)
            if code:
                raise RuntimeError(log.read().decode())
    finally:
        child.kill()
        child.wait()
        child.stdin.close()
        child.stdout.close()
    rows = [json.loads(line) for line in trace.read_text().splitlines()]
    return rows, bytes(requests), bytes(replies)


def tilt_deg(quaternion):
    x, y, _, _ = quaternion
    return math.degrees(math.acos(max(-1., min(1., 1 - 2 * (x * x + y * y)))))


def score(rows):
    armed = [r for r in rows if r["ms"] >= ARM_MS]
    resting = [r for r in rows if r["ms"] < ARM_MS][-1]
    late = [r for r in armed if r["ms"] >= ARM_MS + SETTLE_MS]
    unsettled = [r["ms"] for r in armed if tilt_deg(r["quaternion_xyzw"]) >= SETTLE_DEG]
    result = dict(
        startTiltDeg=tilt_deg(resting["quaternion_xyzw"]),
        settledAfterMs=(max(unsettled) + 4 - ARM_MS) if unsettled else 0,
        holdTiltMaxDeg=max((tilt_deg(r["quaternion_xyzw"]) for r in late), default=180.),
        holdRateMaxDps=max((math.degrees(abs(v)) for r in late for v in r["rates_flu_radps"]), default=1e9),
        heightGainMinM=min((r["position_enu_m"][2] - resting["position_enu_m"][2] for r in late), default=-1e9),
        endMs=rows[-1]["ms"],
    )
    result["checks"] = dict(
        startedTilted=abs(result["startTiltDeg"] - TILT_DEG) <= START_TOLERANCE_DEG,
        settled=result["settledAfterMs"] <= SETTLE_MS,
        held=result["holdTiltMaxDeg"] < SETTLE_DEG and result["holdRateMaxDps"] < HOLD_RATE_DPS,
        airborne=result["heightGainMinM"] > AIRBORNE_M,
        ranToEnd=result["endMs"] >= END_MS - 8,
    )
    result["pass"] = all(result["checks"].values())
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    report = dict(limits=dict(tiltDeg=TILT_DEG, settleDeg=SETTLE_DEG, settleMs=SETTLE_MS,
                              holdRateDps=HOLD_RATE_DPS, airborneM=AIRBORNE_M), runs={}, flipped={})
    with tempfile.TemporaryDirectory() as temporary:
        work = Path(temporary)
        for name, axis in STARTS.items():
            traces = {}
            for kind in BUILDS:
                program = build(work, kind)
                rows, requests, replies = fly(program, axis, work)
                again = fly(program, axis, work)[0]
                result = score(rows)
                result["repeatIdentical"] = rows == again
                result["pass"] = result["pass"] and result["repeatIdentical"]
                report["runs"][f"{name}-{kind}"] = result
                traces[kind] = rows
                (args.out / f"{name}-{kind}.csv").write_text(
                    "ms,tilt_deg,p_dps,q_dps,r_dps,height_m,m1,m2,m3,m4\n" + "".join(
                        ",".join([str(r["ms"]), f"{tilt_deg(r['quaternion_xyzw']):.4f}",
                                  *(f"{math.degrees(v):.4f}" for v in r["rates_flu_radps"]),
                                  f"{r['position_enu_m'][2]:.4f}",
                                  *(f"{v:.4f}" for v in r["motors"])]) + "\n" for r in rows))
            report["cAndCxxIdentical_" + name] = traces["c99"] == traces["cxx11"]
        # The scorer must reject a controller with one axis wired backwards.
        for flip, name in ((0, "roll"), (1, "pitch")):
            rows = fly(build(work, "c99", flip), STARTS[name], work)[0]
            report["flipped"][name] = score(rows)
    report["pass"] = (all(r["pass"] for r in report["runs"].values())
                      and not any(r["pass"] for r in report["flipped"].values()))
    (args.out / "metrics.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=1))
    return 0 if report["pass"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
