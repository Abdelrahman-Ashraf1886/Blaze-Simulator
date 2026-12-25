"""P07 diagnostic only. Compare the same GPS outage with and without SITL gyro drift.

Supply --copter to capture four fresh flights. Otherwise rescore the existing
--runs directory. Both modes require the exact engine binary for JSON replay.
"""
import argparse
import json
from pathlib import Path
from statistics import mean

import numpy as np

from arducopter_electrical import audit, sha
from arducopter_link import BINARY
from arducopter_score import clock, dataflash
from arducopter_square import FIRMWARE, flight
from phase6 import require


# Reverse the order in the second pair. Each flight gets a new SITL state.
ORDER = ("default-1", "zero-1", "zero-2", "default-2")


def ground_gyro(imu):
    """Fit the pre-arm gyro ramp over the same 5–40 s interval as gps_drift.py."""
    ground = [m for m in imu if m.I == 0 and 5 <= clock(m) < 40]
    require(len(ground) == 875 and all(b.TimeUS - a.TimeUS == 40000 for a, b in zip(ground, ground[1:])),
            "Incomplete 25 Hz ground IMU stream")
    require(all(m.GH and m.AH and not m.EG and not m.EA for m in ground), "Unhealthy ground IMU")
    rates = np.degrees([[m.GyrX, m.GyrY, m.GyrZ] for m in ground])
    require(np.isfinite(rates).all(), "Invalid ground gyro rates")
    slopes = np.polyfit([clock(m) for m in ground], rates, 1)[0] * 60
    return dict(groundImuSamples=len(ground), groundGyroXYZDegPerSecPerMin=slopes.round(6).tolist())


def matched_settings(records, baseline):
    # Compare effective startup parameters, not just the requested defaults files.
    params = {m.Name: m.Value for m in records if clock(m) < 5}
    require("SIM_DRIFT_SPEED" in params, "Missing initial drift parameter")
    speed = params.pop("SIM_DRIFT_SPEED")
    require(params and (baseline is None or params == baseline), "Other startup parameters changed")
    return params, round(speed, 6)


def contrast(flights):
    def average(prefix):
        return mean(flights[f"{prefix}-{n}"]["touchdownOffsetM"] for n in (1, 2))

    normal, zero = average("default"), average("zero")
    require(normal > 0, "No baseline drift for relative comparison")
    return dict(meanDefaultOffsetM=round(normal, 6), meanZeroDriftOffsetM=round(zero, 6),
                reductionM=round(normal-zero, 6), reductionPct=round(100 * (1-zero/normal), 3))


def compare(root):
    baseline, flights = None, {}
    engine = sha(BINARY)
    for key in ORDER:
        folder = root / key / "gps"
        result = audit("gps", root / key, zero_gyro_drift=key.startswith("zero"))
        require(result["engineSha256"] == engine, "Engine changed during comparison")
        data = dataflash(folder / "flight.BIN", ("PARM", "IMU"))
        baseline, speed = matched_settings(data["PARM"], baseline)
        drift = result["drift"]
        events = drift["events"]
        flights[key] = dict(
            simDriftSpeed=speed, **ground_gyro(data["IMU"]),
            noFixS=events["noFix"]["bootS"], landModeS=result["landModeS"], landReason=result["landReason"],
            firstGoodFixS=events["firstGoodFix"]["bootS"], touchdownS=result["touchdownS"],
            disarmedS=result["disarmedS"], landOffsetM=events["land"]["offsetM"],
            firstGoodFixSpeedMps=events["firstGoodFix"]["speedMps"],
            touchdownOffsetM=events["touchdown"]["offsetM"],
            meanTrueTiltDeg=drift["meanTrueTiltDeg"], meanXkfTiltDeg=drift["meanXkfTiltDeg"],
            matchedFrames=result["matchedFrames"], batSamples=result["batSamples"],
            dataFlashSha256=result["dataFlashSha256"], traceSha256=result["traceSha256"])
        print(key, flights[key]["touchdownOffsetM"], "m at contact", flush=True)
    return dict(purpose="Controlled SITL diagnosis only. Zero drift is excluded from GPS acceptance.",
                firmwareSha256=FIRMWARE, engineSha256=engine,
                matchedOtherStartupParameters=len(baseline), order=ORDER,
                flights=flights, comparison=contrast(flights))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--copter", type=Path, help="Capture instead of only replaying")
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    root = args.runs.resolve()
    if args.copter:
        exe = args.copter.resolve(strict=True)
        require(sha(exe) == FIRMWARE, "Expected the pinned P06 Linux SITL binary")
        root.mkdir(parents=True, exist_ok=False)
        for key in ORDER:
            flight(exe, root / key / "gps", "gps", zero_gyro_drift=key.startswith("zero"))
            print(key, "captured", flush=True)
    args.out.write_text(json.dumps(compare(root), indent=2, allow_nan=False) + "\n")
