"""Stock PX4 v1.16.0 preflight and square route on the P05 GNSS models. Software only.

`calibrated` jumps by metres from fix to fix. `receiver` has the same CEP with the slow
error of a real single-frequency unit. PX4 parameters and checks stay at their defaults.
"""
import argparse
import csv
import json
import math
from pathlib import Path
import re

import numpy as np
from pyulog import ULog

from px4_square import reference, run

# ---- Acceptance, frozen before the first scored flight -----------------------------------
HOLDS_S = [(10, 28), (42, 45), (59, 62), (76, 79), (93, 96)]
OWN_ESTIMATE_HOLD_M = .5    # PX4 position minus setpoint, the limit used by px4_score.py
SIGMA_M = 2. / math.sqrt(2 * math.log(2))
# The wander over the 96 s route has sigma*sqrt(2(1 - exp(-96/1259))) per axis. Allow 3 of it.
TRUE_WANDER_M = 3 * SIGMA_M * math.sqrt(2 * (1 - math.exp(-96 / 1259)))
# -------------------------------------------------------------------------------------------


def fly(px4, folder, mode, seed):
    try:
        run(px4, folder, mode, False, seed=seed)
    except ValueError as error:
        return str(error)
    return None


def score(folder, stopped):
    log = (folder / "px4.log").read_text(errors="replace")
    text = re.sub(r"\x1b\[[0-9;]*m", "", log)
    refusals = sorted(set(re.findall(r"Preflight Fail: [^\n\r]+", text)))
    report = dict(refusals=refusals, armed="Armed by" in text, stopped=stopped)
    ulg = folder / "flight.ulg"
    if ulg.exists():
        data = ULog(str(ulg))
        checks = [d.data for d in data.data_list if d.name == "estimator_gps_status"]
        if checks:
            rate = checks[0]["position_drift_rate_horizontal_m_s"]
            report["stationaryHorizontalDriftMps"] = dict(
                median=round(float(np.median(rate[rate > 0])), 4) if np.any(rate > 0) else None,
                p95=round(float(np.percentile(rate[rate > 0], 95)), 4) if np.any(rate > 0) else None, limit=.1)
    if stopped or not (folder / "run.json").exists():
        return report | dict(passed=False), None
    epoch = json.loads((folder / "run.json").read_text())["epoch"]
    get = lambda topic: data.get_dataset(topic).data
    clock = lambda d: d["timestamp"].astype(float) / 1e6
    rows = [json.loads(line) for line in (folder / "truth.ndjson").read_text().splitlines()]
    sec = np.array([r["ms"] for r in rows]) * .001
    pos = np.array([r["ned"] for r in rows])
    local, status = get("vehicle_local_position"), get("vehicle_status")
    est = np.array([np.interp(sec, clock(local), local[k]) for k in "xyz"]).T
    dt = sec - epoch
    ref = np.array([reference(t)[0] for t in dt])
    start = np.searchsorted(sec, epoch)
    route = (dt >= 0) & (dt < 96)
    rmse = lambda e: float(np.sqrt(np.mean(np.sum(e ** 2, axis=1))))
    own = est - est[start] - ref
    offset = pos - est                            # GNSS bias as PX4 sees it
    wander = np.abs(offset - offset[start])[route, :2].max()
    holds = [round(rmse(own[(dt >= a) & (dt < b)]), 4) for a, b in HOLDS_S]
    report |= dict(
        epochS=epoch, ownEstimateHoldRmseM=holds, ownEstimateRouteRmseM=round(rmse(own[route]), 4),
        trueRouteRmseM=round(rmse((pos - pos[start] - ref)[route]), 4),
        peakTrueWanderPerAxisM=round(float(wander), 4), wanderLimitM=round(TRUE_WANDER_M, 4),
        failsafe=bool(np.any(status["failsafe"])),
        filterFaults=bool(np.any(get("estimator_status")["filter_fault_flags"])),
        landedDisarmed=bool(get("vehicle_land_detected")["landed"][-1] and status["arming_state"][-1] == 1),
        climbedM=round(float((pos[start] - pos)[route, 2].max()), 3))
    report["passed"] = bool(max(holds) < OWN_ESTIMATE_HOLD_M and wander < TRUE_WANDER_M and report["climbedM"] > 2.4
                            and not report["failsafe"] and not report["filterFaults"] and report["landedDisarmed"])
    keep = slice(0, None, 25)
    return report, np.column_stack([dt, pos - pos[start], est - est[start], ref])[keep]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--px4", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--runs", nargs="+", default=["calibrated:42", "receiver:42", "receiver:7", "receiver:1234"])
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    result = {}
    for key in args.runs:
        mode, seed = key.split(":")
        folder = args.out / f"{mode}-{seed}"
        stopped = None if folder.exists() else fly(args.px4, folder, mode, int(seed))
        result[key], trace = score(folder, stopped)
        print(key, json.dumps(result[key]), flush=True)
        if trace is not None:
            with (args.out / f"P05-px4-{mode}-{seed}.csv").open("w", newline="") as fp:
                w = csv.writer(fp, lineterminator="\n")
                w.writerow(["route_s", *(f"{a}_{b}_m" for a in ("true", "px4", "ref") for b in ("north", "east", "down"))])
                w.writerows([[round(float(v), 4) for v in row] for row in trace if -2 <= row[0] <= 112])
    (args.out / "P05-px4-receiver.json").write_text(json.dumps(result, indent=2) + "\n")
