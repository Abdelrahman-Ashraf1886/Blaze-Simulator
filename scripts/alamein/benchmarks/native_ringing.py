"""Linux SITL only. Why INAV 9.0.1 rang on roll and pitch at 250 Hz IMU input.

Flies the seed 42 mission with the earlier tune (default looptime, P 30) and then changes one
setting per run. With an INAV built with inav-9.0.1-loop-log.patch it also reports, from inside
the firmware, the loop time, PID iterations per simulator frame, the gyro low pass step taken on
each new sample and whether the motor read followed a PID iteration."""
import argparse
import json
import os
from pathlib import Path
import statistics
import struct
import tempfile

import native_flight as flight

BASE = dict(looptime=500, mc_p_roll=30, mc_p_pitch=30)  # the tune scored in 7a9b636
CHANGES = {  # name: {setting changed from BASE: (struct format, value)}
    "earlier tune": {},
    "gyro_main_lpf_hz 0": {"gyro_main_lpf_hz": ("H", 0)},
    "gyro_main_lpf_hz 500": {"gyro_main_lpf_hz": ("H", 500)},
    "looptime 4000": {"looptime": ("H", 4000)},
    "D 0": {"mc_d_roll": ("H", 0), "mc_d_pitch": ("H", 0)},
    "CD 0": {"mc_cd_roll": ("H", 0), "mc_cd_pitch": ("H", 0)},
    "iterm relax off": {"mc_iterm_relax": ("B", 0)},
    "P 20": {"mc_p_roll": ("H", 20), "mc_p_pitch": ("H", 20)},
    "I 0": {"mc_i_roll": ("H", 0), "mc_i_pitch": ("H", 0)},
}


def firmware_view(path):
    """Numbers from the optional log, over the doublets only."""
    if not path.exists() or not path.stat().st_size:
        return None
    events = [line.split() for line in path.read_text().splitlines()]
    frames = [i for i, e in enumerate(events) if e[0] == "S"]
    frames = frames[flight.FIRST_DOUBLET_MS // 4: flight.DISARM_MS // 4]
    loop, iterations, steps, read_after = [], [], [], []
    previous = None
    for start, end in zip(frames, frames[1:]):
        segment = events[start:end]
        pid = [e for e in segment if e[0] == "P"]
        iterations.append(len(pid))
        loop += [int(e[2]) for e in pid]
        kinds = "".join(e[0] for e in segment)
        if "M" in kinds:
            read_after.append(kinds[:kinds.index("M")].count("P"))
        if pid and previous is not None:
            raw, out = float(pid[0][3]), float(pid[0][4])
            if abs(raw - previous) > 2:
                steps.append((out - previous) / (raw - previous))
        if pid:
            previous = float(pid[-1][4])
    return dict(loopUsMedian=statistics.median(loop), pidPerFrame=round(statistics.mean(iterations), 2),
                gyroLowPassStepPerSample=round(statistics.median(steps), 4) if steps else None,
                motorReadsBeforePid=round(sum(n == 0 for n in read_after) / len(read_after), 3))


def run(exe, changes):
    settings = {k: struct.pack("<H", v) for k, v in BASE.items()}
    settings |= {k: struct.pack("<" + fmt, v) for k, (fmt, v) in changes.items()}
    with tempfile.TemporaryDirectory() as folder:
        log = Path(folder) / "loop.log"
        os.environ["BLAZE_DBG"] = str(log)
        stack = flight.Inav(exe, Path(folder), settings=settings)
        rows, _ = flight.fly(stack, Path(folder), seed=42)
        scored = flight.score(flight.flight_table(rows, stack.rate), rows, stack.rate)
        view = firmware_view(log)
    pulses = {a: scored["pulses"][a + " doublet"] for a in ("roll", "pitch")}
    return dict(peakOverSetpoint={a: p["peakOverSetpoint"] for a, p in pulses.items()},
                overshootsPerEdge={a: p["overshootsPerEdge"] for a, p in pulses.items()},
                failed=[k for k, ok in scored["checks"].items() if not ok], firmware=view)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inav", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    exe = args.inav.resolve(strict=True)
    report = {}
    for name, changes in CHANGES.items():
        report[name] = run(exe, changes)
        print(name, json.dumps(report[name]), flush=True)
    (args.out / "inav-ringing.json").write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
