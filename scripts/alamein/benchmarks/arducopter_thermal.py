"""Compare an opt-in cold-start gyro fit with stock ArduCopter SITL in a GPS outage.

Pass --copter only for a fresh recording. Both capture and replay require the
same desktop engine. See documentation/alamein/gps-cold-start.md for scope.
"""

import argparse
import json
import math
import tempfile
from pathlib import Path
from statistics import mean

import numpy as np

from arducopter_drift import ground_gyro
from arducopter_electrical import audit, sha
from arducopter_link import BINARY
from arducopter_score import check_gyro_drift, clock, dataflash, load_trace, score
from arducopter_square import FIRMWARE, WARMUP, WARMUP_SECONDS, flight
from phase6 import require

ORDER = ("corrected-1", "baseline", "thermal-only", "corrected-2")
PROFILE = dict(SIM_IMUT_START=25, SIM_IMUT_END=45, SIM_IMUT_TCONST=300, SIM_IMUT_FIXED=0,
               SIM_DRIFT_TIME=5, SIM_IMU_COUNT=1, SIM_IMUT1_ENABLE=0, INS_GYR_CAL=0, INS_TCAL1_ENABLE=0,
               INS_GYR1_CALTEMP=-300, SIM_WIND_SPD=0, EK3_MAG_CAL=3, FS_EKF_ACTION=1,
               SIM_MAG_RND=0, SIM_GYR1_RND=0, SIM_ACC1_RND=0)
ACC_COEFFS = {f"INS_TCAL1_ACC{i}_{axis}": 0 for i in (1, 2, 3) for axis in "XYZ"}


def fit(imu):
    """Fit only the stationary IMU stream. No vehicle pose or flight residuals."""
    raw = [m for m in imu if m.I == 0 and 2 <= clock(m) < WARMUP_SECONDS]
    require(len(raw) == 5700 and all(b.TimeUS-a.TimeUS == 40000 for a, b in zip(raw, raw[1:])),
            "Incomplete warmup")
    require(all(m.GH and m.AH and not m.EG and not m.EA for m in raw), "Unhealthy warmup IMU")
    t = np.array([m.T for m in raw])
    rates = np.array([[m.GyrX, m.GyrY, m.GyrZ] for m in raw])
    accel = np.array([[m.AccX, m.AccY, m.AccZ] for m in raw])
    require(np.max(np.abs(accel - [0, 0, -9.81])) < .05, "Expected a stationary, level IMU")
    require(np.isfinite(rates).all() and np.max(np.abs(rates)) < .005, "Unexpected motion during fit")
    require(25 <= t[0] < 25.1 and 35.5 <= t[-1] < 36 and np.all(np.diff(t) >= 0),
            "Unexpected warmup temperatures")
    # INS_TCAL stores coefficients about 35 C scaled by 10^6. The constant
    # cancels when firmware subtracts the value at the calibration temperature.
    coefficients = np.polynomial.polynomial.polyfit(t-35, rates, 3)
    params = dict(INS_TCAL1_ENABLE=1, INS_TCAL1_TMIN=25, INS_TCAL1_TMAX=35.5, INS_GYR1_CALTEMP=25)
    for i in (1, 2, 3):
        for j, axis in enumerate("XYZ"):
            params[f"INS_TCAL1_GYR{i}_{axis}"] = round(float(coefficients[i, j]*1e6), 6)
    return params, dict(samples=len(t), startC=round(float(t[0]), 5), endC=round(float(t[-1]), 5))


def startup(records):
    return {m.Name: m.Value for m in records if clock(m) < 5}


def calibration(folder):
    meta = json.loads((folder / "run.json").read_text())
    require(meta["case"] == WARMUP and meta["firmwareSha256"] == FIRMWARE
            and meta["engineSha256"] == sha(BINARY), "Incompatible warmup")
    data = dataflash(folder / "flight.BIN", ("PARM", "IMU", "ARM", "DSF"))
    require(not data["ARM"] and data["DSF"] and not any(m.Dp for m in data["DSF"]), "Invalid warmup log")
    base = startup(data["PARM"])
    require(all(base.get(k) == v for k, v in PROFILE.items()), "Unexpected warmup profile")
    check_gyro_drift(data["PARM"], False)
    check_profile(data["PARM"], base, None, gps_fault=False)
    times, _, motor = load_trace(folder)
    require(times[-1] >= WARMUP_SECONDS and not motor.any(), "Warmup must be stationary and disarmed")
    profile, info = fit(data["IMU"])
    profile["EK3_MAG_CAL"] = 2
    info.update(dataFlashSha256=sha(folder / "flight.BIN"), traceSha256=sha(folder / "trace.ndjson"))
    return profile, base, info


def settings(key, profile):
    require(key in ORDER, "Unknown treatment")
    if key == "baseline":
        return None
    if key == "thermal-only":
        return {k: v for k, v in profile.items() if k != "EK3_MAG_CAL"}
    return profile


def capture(exe, root):
    require(sha(exe) == FIRMWARE, "Expected the pinned Linux SITL binary")
    root.mkdir(parents=True, exist_ok=False)
    flight(exe, root / WARMUP, WARMUP, speedup=4)
    profile, _, _ = calibration(root / WARMUP)
    for key in ORDER:
        print("Capturing", key, flush=True)
        # Leave more host time for MAVLink delivery between receiver samples.
        # The simulated command epochs, GPS rate and outage remain fixed.
        flight(exe, root / key / "gps", "gps", gyro_fit=settings(key, profile), speedup=4)


def check_profile(records, base, chosen, *, gps_fault=True):
    """Check actual DataFlash values against the disarmed trial and permitted differences."""
    params = startup(records)
    expected = base if chosen is None else {**base, **ACC_COEFFS, **chosen}
    require(set(params) == set(expected), f"Changed startup parameter set: {sorted(set(params) ^ set(expected))}")
    for k, value in expected.items():
        require(math.isclose(params[k], value, rel_tol=1e-6, abs_tol=1e-8), f"Unexpected {k}")
    for p in records:
        if clock(p) >= 5 and p.Name.startswith(("INS_", "SIM_", "EK3_", "FS_EKF_", "GPS", "COMPASS_")):
            require(gps_fault and p.Name in ("SIM_GPS1_ACC", "SIM_GPS1_ENABLE", "SIM_GPS1_NUMSATS"),
                    f"Inflight parameter change {p.Name}")
    return params


def check_imu(data):
    require(any(m.I == 0 for m in data) and all(25 <= m.T <= 35.5 and m.GH and m.AH
                                              and not m.EG and not m.EA for m in data if m.I == 0),
            "Missing or unhealthy IMU or outside fit temperature range")


def check_outage(records):
    # Keep a one-packet difference (200 ms) from silently moving the endpoint.
    window = [m for m in records if clock(m) > 60 and m.I == 0]
    bad = [m for m in window if m.Status < 3]
    require(len(bad) == 90 and all(b.TimeUS-a.TimeUS == 200000 for a, b in zip(bad, bad[1:])),
            "Expected exactly 90 consecutive missing fixes")
    restored = next((m for m in window if m.TimeUS > bad[-1].TimeUS and m.Status >= 3), None)
    require(restored and restored.TimeUS-bad[0].TimeUS == 18000000, "Expected exactly 18 s of GPS loss")


def trial(folder, base, chosen):
    gps = folder / "gps"
    require(json.loads((gps / "run.json").read_text()).get("gyroProfile") == chosen, "Mislabeled gyro profile")
    data = dataflash(gps / "flight.BIN", ("PARM", "IMU", "GPS"))
    check_outage(data["GPS"])
    params = check_profile(data["PARM"], base, chosen)
    check_imu(data["IMU"])
    slopes = ground_gyro(data["IMU"])
    # Keep the original GPS source, degradation, EKF failsafe and electrical checks.
    result = audit("gps", folder)
    drift = result["drift"]
    events = drift["events"]
    return dict(
        simDriftSpeed=round(params["SIM_DRIFT_SPEED"], 6), **slopes,
        thermalEnabled=bool(params["INS_TCAL1_ENABLE"]), magnetometerMode=int(params["EK3_MAG_CAL"]),
        noFixS=events["noFix"]["bootS"], firstGoodFixS=events["firstGoodFix"]["bootS"],
        landModeS=result["landModeS"], landReason=result["landReason"],
        landOffsetM=events["land"]["offsetM"], meanTrueTiltDeg=drift["meanTrueTiltDeg"],
        firstGoodFixSpeedMps=events["firstGoodFix"]["speedMps"],
        touchdownS=result["touchdownS"], touchdownOffsetM=events["touchdown"]["offsetM"],
        disarmedS=result["disarmedS"], matchedFrames=result["matchedFrames"], batSamples=result["batSamples"],
        dataFlashSha256=result["dataFlashSha256"], traceSha256=result["traceSha256"])


def square_score(root, folder):
    """Independently check nominal hover and corners in the same profile."""
    profile, base, info = calibration(root / WARMUP)
    meta = json.loads((folder / "run.json").read_text())
    require(meta.get("gyroProfile") == profile and meta["engineSha256"] == sha(BINARY),
            "Mislabeled nominal trial")
    data = dataflash(folder / "flight.BIN", ("PARM", "IMU"))
    check_profile(data["PARM"], base, profile, gps_fault=False)
    check_imu(data["IMU"])
    with tempfile.TemporaryDirectory() as output:
        result = score("square", folder, Path(output))
    result.update(firmwareSha256=FIRMWARE, engineSha256=meta["engineSha256"],
                  warmupDataFlashSha256=info["dataFlashSha256"], traceSha256=sha(folder / "trace.ndjson"))
    return result


def contrast(flights):
    require(len({flights[key]["traceSha256"] for key in ORDER}) == len(ORDER), "Repeated flight recording")
    baseline = flights["baseline"]["touchdownOffsetM"]
    improved = [flights[key]["touchdownOffsetM"] for key in ORDER if key.startswith("corrected-")]
    require(math.isfinite(baseline) and baseline > 0 and all(math.isfinite(n) and n >= 0 for n in improved),
            "Invalid landing offset")
    return dict(meanCorrectedOffsetM=round(mean(improved), 6), worstCorrectedOffsetM=max(improved),
                reductionPct=round(100*(1-mean(improved)/baseline), 3),
                underHalfMetreAndImproved=all(n < min(.5, baseline) for n in improved))


def compare(root):
    profile, base, info = calibration(root / WARMUP)
    flights = {}
    for key in ORDER:
        flights[key] = trial(root / key, base, settings(key, profile))
        print(key, flights[key]["touchdownOffsetM"], "m at contact", flush=True)
    return dict(purpose="Calm cold-start ArduCopter 4.7.3 SITL only. No hardware calibration.",
                firmwareSha256=FIRMWARE, engineSha256=sha(BINARY), warmup=info,
                correctedParameters=profile, order=ORDER, flights=flights, comparison=contrast(flights))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--copter", type=Path, help="Capture a new warmup and flights, otherwise rescore")
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--square", type=Path, help="Score an existing matching nominal square instead")
    args = parser.parse_args()
    root = args.runs.resolve()
    if args.copter:
        require(not args.square, "--square is for replay only")
        capture(args.copter.resolve(strict=True), root)
    result = square_score(root, args.square.resolve()) if args.square else compare(root)
    args.out.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    if not args.square:
        require(result["comparison"]["underHalfMetreAndImproved"], "Cold-start touchdown regression")
