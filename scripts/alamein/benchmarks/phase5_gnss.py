"""Stationary GNSS error statistics from the desktop engine. Synthetic receiver, no hardware."""
import argparse
import csv
import json
import math
from pathlib import Path
import subprocess
import tempfile

import numpy as np

from phase6 import BINARY, model, require

# Open ground, more than 100 m from every registered footprint, so no shadow applies.
OPEN_ENU_M = (-150., 100.)
LAGS_S = (0.1, 1., 10., 30., 60.)


def record(mode, seconds, seed, temp):
    data = model(dict(ground=dict(friction=.65, restitution=.05), obstacles=[]),
                 [*OPEN_ENU_M, .02], mode, seed)
    path = Path(temp) / f"{mode}-{seed}.json"
    path.write_text(json.dumps(data), encoding="utf8")
    rows = []
    with subprocess.Popen([BINARY, "--autopilot", "sensor-stream", str(seconds * 1000 + 80), path],
                          stdout=subprocess.PIPE, text=True) as engine:
        for line in engine.stdout:
            if '"gnss"' not in line:
                continue
            e = json.loads(line)["event"]
            fix = e["fix"]
            require(fix is not None, "Open sky lost the fix")
            rows.append([e["sample_ms"] * .001,
                         fix["position_enu_m"][0] - OPEN_ENU_M[0],
                         fix["position_enu_m"][1] - OPEN_ENU_M[1],
                         fix["velocity_enu_mps"][0], fix["velocity_enu_mps"][1]])
    require(engine.returncode == 0 and len(rows) == seconds * 10, "Incomplete stream")
    return np.array(rows)


def autocorrelation(x, lag):
    # About the known truth (zero mean), not the sample mean: a slow process
    # barely crosses its mean in a short record.
    return float(np.mean(x[lag:] * x[:-lag]) / np.mean(x ** 2))


def allan(x, block):
    means = x[:len(x) // block * block].reshape(-1, block).mean(axis=1)
    return float(np.sqrt(np.mean(np.diff(means) ** 2) / 2))


def statistics(rows):
    east, north = rows[:, 1], rows[:, 2]
    return dict(
        samples=len(rows),
        rms_axis_m=round(float(np.sqrt(np.mean(rows[:, 1:3] ** 2))), 3),
        median_radial_m=round(float(np.median(np.hypot(east, north))), 3),
        step_rms_axis_m=round(float(np.sqrt(np.mean(np.diff(rows[:, 1:3], axis=0) ** 2))), 4),
        autocorrelation={str(s): round((autocorrelation(east, round(s * 10))
                                        + autocorrelation(north, round(s * 10))) / 2, 3) for s in LAGS_S},
        allan_east_m={str(s): round(allan(east, round(s * 10)), 4) for s in (0.1, 1., 10., 30.)},
        velocity_rms_axis_mps=round(float(np.sqrt(np.mean(rows[:, 3:5] ** 2))), 4),
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--modes", nargs="+", default=["calibrated", "receiver"])
    parser.add_argument("--seconds", type=int, default=300)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--out", type=Path, required=True, help="Directory for gnss.csv and gnss.json")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    report, table = dict(seconds=args.seconds, seed=args.seed, synthetic=True), []
    with tempfile.TemporaryDirectory() as temp:
        for mode in args.modes:
            rows = record(mode, args.seconds, args.seed, temp)
            report[mode] = statistics(rows)
            table += [[mode, *(round(float(v), 4) for v in row)] for row in rows]
    with (args.out / "gnss.csv").open("w", newline="") as fp:
        writer = csv.writer(fp, lineterminator="\n")
        writer.writerow(["mode", "sample_s", "east_error_m", "north_error_m", "east_mps", "north_mps"])
        writer.writerows(table)
    (args.out / "gnss.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
