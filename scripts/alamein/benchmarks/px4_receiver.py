"""Stock PX4 v1.16.0 preflight and square route on the P05 GNSS models. Software only.

`calibrated` jumps by metres from fix to fix. `receiver` has the same CEP with the slow
error of a real single-frequency unit. `receiver` flies with every PX4 GNSS check at its stock
value. `calibrated` is refused even with the 0.5 s check window of the older P06 runs.
`rtk` is `receiver` with a fixed RTK solution. Add `:detailed` to a run for the app's default rotor effects.
"""
import argparse
import csv
import json
import math
from pathlib import Path
import re

from px4_square import read_faults, reference, run

# ---- Acceptance, frozen before the first scored flight -----------------------------------
HOLDS_S = [(10, 28), (42, 45), (59, 62), (76, 79), (93, 96)]
OWN_ESTIMATE_HOLD_M = .5    # PX4 position minus setpoint, the limit used by px4_score.py
SIGMA_M = 2. / math.sqrt(2 * math.log(2))
# The wander over the 96 s route has sigma*sqrt(2(1 - exp(-96/1259))) per axis. Allow 3 of it.
TRUE_WANDER_M = 3 * SIGMA_M * math.sqrt(2 * (1 - math.exp(-96 / 1259)))
# RTK, frozen before its first flight. The wander formula above gives 0.0099 m for a 0.01 m CEP. Allow
# 0.2 m for PX4's own estimator, which trusts no GNSS fix better than EKF2_GPS_P_NOISE = 0.5 m.
RTK_WANDER_M = .2
# -------------------------------------------------------------------------------------------


def s04_runs(protocol):
    for mode in protocol["faultModes"]:
        for seed in protocol["namedSeeds"]:
            yield dict(name=f"{mode}-{seed}", mode=mode, seed=seed, faults=[], loss=False)
        for case in protocol["cases"]:
            seed = protocol["representativeSeed"]
            yield dict(name=f'{mode}-{seed}-{case["kind"]}-{case["severity"]}', mode=mode, seed=seed,
                       faults=case["faults"], loss="gnssOutageMs" in case)


def fly(px4, folder, mode, seed, detailed, faults=None, loss=False):
    try:
        run(px4, folder, mode, loss, seed=seed, detailed=detailed, faults=faults)
    except ValueError as error:
        return str(error)
    return None


def score(folder, stopped, limit):
    import numpy as np
    from pyulog import ULog

    log = (folder / "px4.log").read_text(errors="replace")
    text = re.sub(r"\x1b\[[0-9;]*m", "", log)
    refusals = sorted(set(re.findall(r"Preflight: [^\n\r]+", text)))
    report = dict(refusals=refusals, armed="Armed by" in text, stopped=stopped)
    ulg = folder / "flight.ulg"
    if ulg.exists():
        data = ULog(str(ulg))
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
    holds = [round(rmse(own[in_hold]), 4) if np.any(in_hold) else None
             for a, b in HOLDS_S for in_hold in [(dt >= a) & (dt < b)]]
    report |= dict(
        epochS=epoch, ownEstimateHoldRmseM=holds, ownEstimateRouteRmseM=round(rmse(own[route]), 4),
        trueRouteRmseM=round(rmse((pos - pos[start] - ref)[route]), 4),
        peakTrueWanderPerAxisM=round(float(wander), 4), wanderLimitM=round(limit, 4),
        failsafe=bool(np.any(status["failsafe"])),
        filterFaults=bool(np.any(get("estimator_status")["filter_fault_flags"])),
        landedDisarmed=bool(get("vehicle_land_detected")["landed"][-1] and status["arming_state"][-1] == 1),
        climbedM=round(float((pos[start] - pos)[route, 2].max()), 3))
    report["passed"] = bool(all(h is not None and h < OWN_ESTIMATE_HOLD_M for h in holds) and wander < limit and report["climbedM"] > 2.4
                            and not report["failsafe"] and not report["filterFaults"] and report["landedDisarmed"])
    keep = slice(0, None, 25)
    return report, np.column_stack([dt, pos - pos[start], est - est[start], ref])[keep]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--px4", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--s04", type=Path, help="Run the cases in a frozen S04 protocol")
    group.add_argument("--runs", nargs="+", default=["calibrated:42", "receiver:42", "receiver:7", "receiver:1234",
                                                       "rtk:42", "rtk:7", "rtk:1234", "rtk:1234:detailed"])
    parser.add_argument("--faults", type=Path, help="JSON fault list for each explicit run")
    args = parser.parse_args()
    if args.s04 and args.faults:
        parser.error("--s04 already specifies each fault list")
    args.out.mkdir(parents=True, exist_ok=True)
    result = {}
    if args.s04:
        cases = list(s04_runs(json.loads(args.s04.read_text(encoding="utf-8"))))
    else:
        cases = []
        for key in args.runs:
            mode, seed, *extra = key.split(":")
            cases.append(dict(name="-".join([mode, seed, *extra]), key=key, mode=mode, seed=int(seed),
                              detailed=extra == ["detailed"], faults=read_faults(args.faults) if args.faults else None,
                              loss=False))
    for case in cases:
        name, mode = case["name"], case["mode"]
        key = case.get("key", name)
        folder = args.out / name
        stopped = None if folder.exists() else fly(args.px4, folder, mode, case["seed"],
                                                   case.get("detailed", False), case["faults"], case["loss"])
        result[key], trace = score(folder, stopped, RTK_WANDER_M if mode == "rtk" else TRUE_WANDER_M)
        print(key, json.dumps(result[key]), flush=True)
        if trace is not None:
            with (args.out / f"P05-px4-{name}.csv").open("w", newline="") as fp:
                w = csv.writer(fp, lineterminator="\n")
                w.writerow(["route_s", *(f"{a}_{b}_m" for a in ("true", "px4", "ref") for b in ("north", "east", "down"))])
                w.writerows([[round(float(v), 4) for v in row] for row in trace if -2 <= row[0] <= 112])
    (args.out / "P05-px4-receiver.json").write_text(json.dumps(result, indent=2) + "\n")
