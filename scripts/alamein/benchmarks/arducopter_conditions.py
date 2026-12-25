"""P07. The cold-start gyro correction in wind and after a hot restart. ArduCopter SITL only.

Two gyro error models are flown:
- `clock`: ArduPilot's stock SIM_DRIFT_SPEED ramp, which follows time since boot. Temperature only
  happens to rise with it, so a warm start breaks the link the correction relies on.
- `heat`: the same size of error as a function of IMU temperature (SIM_IMUT1), as in a real gyro.
Each condition is flown with the correction and without it. See gps-cold-start.md.
"""
import argparse
import json
import math
from pathlib import Path

import numpy as np

from arducopter_electrical import sha
from arducopter_link import BINARY
from arducopter_score import HOLDS, clock, dataflash, limits, load_trace, rmse, touchdown
from arducopter_square import EPOCH, FIRMWARE, PINNED, WARMUP, flight, reference
from arducopter_thermal import calibration, check_outage, fit
from phase6 import require

HOT_C = 31.       # With the stock 300 s time constant the run stays inside the 25 to 35.5 C fit.
FROM_DEG = 0.     # Wind from world +X (east), across the route's first leg.

# ---- Acceptance, frozen before the first scored flight ------------------------------------------
HOLD_M = .5       # Each of the five GPS holds of the square, as in arducopter_square.md
LAND_M = .5       # Corrected touchdown radius in calm air, the limit of arducopter_thermal.py
# With no position source the vehicle is carried by the wind. A level vehicle starting at rest
# accelerates by at most rho Cd A V^2 / 2m, so wind may add half a t^2 to LAND_M, t from LAND to contact.
RHO, CD_A, MASS = 1.225, .01, 1.
# A correction that does not apply (hot start on `clock`) must do no harm: at most LAND_M worse.
# --------------------------------------------------------------------------------------------------

HEAT_OFF = dict(SIM_DRIFT_SPEED=0)
CONDITIONS = {
    # name: (error model, start temperature C, wind m/s, warm-up time constant s)
    "cold-calm": ("clock", 25., 0., 300), "cold-wind3": ("clock", 25., 3., 300),
    "cold-wind6": ("clock", 25., 6., 300),
    "hot-clock": ("clock", HOT_C, 0., 300),
    "heat-cold": ("heat", 25., 0., 300), "heat-hot": ("heat", HOT_C, 0., 300),
    "heat-hot-wind3": ("heat", HOT_C, 3., 300),
    # Added after `hot-clock` passed, with the same limits. Every case above warms toward the same end
    # temperature, so its rate at a given temperature equals the calibration's. This one warms twice as fast.
    "heat-fast": ("heat", 25., 0., 150),
}


def heat_model(profile):
    """The fitted ramp as the simulator's own temperature error. SITL expands about mid range, 35 C here."""
    params = dict(HEAT_OFF, SIM_IMUT1_ENABLE=1, SIM_IMUT1_TMIN=25, SIM_IMUT1_TMAX=45)
    params.update({f"SIM_IMUT1_{k.removeprefix('INS_TCAL1_')}": v for k, v in profile.items() if "_GYR" in k})
    return params


def start_of(wind):
    return dict(wind=dict(fromDeg=FROM_DEG, mean=dict(kind="constant", speedMps=wind), gust=None)) if wind else None


def heat_calibration(folder):
    data = dataflash(folder / "flight.BIN", ("PARM", "IMU", "ARM", "DSF"))
    require(not data["ARM"] and not any(m.Dp for m in data["DSF"]), "Invalid warmup log")
    params = {m.Name: m.Value for m in data["PARM"]}
    require(params["SIM_DRIFT_SPEED"] == 0 and params["SIM_IMUT1_ENABLE"] == 1, "Wrong error model")
    profile, _ = fit(data["IMU"])
    return profile | dict(EK3_MAG_CAL=2)


def check(folder, case, condition, chosen):
    model_, temp, wind, tau = condition
    meta = json.loads((folder / "run.json").read_text())
    require(meta["firmwareSha256"] == FIRMWARE and meta["engineSha256"] == sha(BINARY)
            and meta.get("gyroProfile") == chosen, "Mislabeled run")
    require(json.loads((folder / "model.json").read_text())["flightStart"].get("wind") == (start_of(wind) or {}).get("wind"),
            "Wrong wind")
    data = dataflash(folder / "flight.BIN", "MSG PARM ARM MODE DSF ORGN XKF1 XKF3 XKF4 GPS GPA RCOU MAG VISP VISV ERR BAT IMU".split())
    params = {m.Name: m.Value for m in data["PARM"] if clock(m) < 5}
    require(math.isclose(params["SIM_IMUT_START"], temp) and params["SIM_IMUT_TCONST"] == tau and params.get("INS_TCAL1_ENABLE", 0) == (chosen is not None)
            and params["SIM_IMUT1_ENABLE"] == (model_ == "heat"), "Wrong treatment")
    warm = [m.T for m in data["IMU"] if m.I == 0]
    require(abs(warm[0] - temp) < .1 and max(warm) <= 35.5, f"Outside the fitted range: {warm[0]} to {max(warm)}")
    # The heat model has no clock drift, which the shared check calls the zero-drift control.
    info = limits(case, data, meta, zero_gyro_drift=model_ == "heat" and case == "gps")
    sec, pos, _ = load_trace(folder)
    return data, info, sec, pos


def landing(folder, condition, chosen):
    data, info, sec, pos = check(folder, "gps", condition, chosen)
    check_outage(data["GPS"])
    contact = touchdown(sec, pos, info["landModeS"])
    a = np.searchsorted(sec, info["landModeS"])
    fell = float(sec[contact] - info["landModeS"])
    north, east = (float(x) for x in pos[contact, :2])
    carry = .5 * (.5 * RHO * CD_A * condition[2] ** 2 / MASS) * fell ** 2
    return dict(touchdownOffsetM=round(math.hypot(north, east), 4), northEastM=[round(north, 4), round(east, 4)],
                offsetAtLandM=round(math.hypot(*pos[a, :2]), 4), landToContactS=round(fell, 3),
                windCarryM=round(carry, 4), limitM=round(LAND_M + carry, 4),
                startC=condition[1], endC=round(float(max(m.T for m in data["IMU"] if m.I == 0)), 2),
                dataFlashSha256=sha(folder / "flight.BIN"), traceSha256=sha(folder / "trace.ndjson"))


def square(folder, condition, chosen):
    _, _, sec, pos = check(folder, "square", condition, chosen)
    t = sec - EPOCH
    error = np.linalg.norm(pos - np.array([reference(x)[0] for x in t]), axis=1)
    holds = [rmse(error[(t >= a) & (t < b)]) for a, b in HOLDS]
    return dict(holdRmseM=holds, passed=max(holds) < HOLD_M)


def judge(name, corrected, plain):
    ok = corrected["touchdownOffsetM"] <= corrected["limitM"]
    if name == "hot-clock":
        return dict(goalMet=ok, passed=corrected["touchdownOffsetM"] <= plain["touchdownOffsetM"] + LAND_M)
    return dict(goalMet=ok, passed=ok)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--copter", type=Path, help="Capture missing flights, otherwise only rescore")
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    root = args.runs.resolve()

    def fly(folder, case, **options):
        if folder.exists():
            return
        require(args.copter, f"Missing recording {folder}")
        exe = args.copter.resolve(strict=True)
        require(sha(exe) == FIRMWARE, "Unexpected firmware. A source build needs BLAZE_COPTER_SHA256.")
        flight(exe, folder, case, speedup=4, **options)

    fly(root / "clock" / WARMUP, WARMUP)
    clock_fit, _, _ = calibration(root / "clock" / WARMUP)
    heat = heat_model(clock_fit)
    fly(root / "heat" / WARMUP, WARMUP, sitl=heat)
    fits = dict(clock=clock_fit, heat=heat_calibration(root / "heat" / WARMUP))
    report = dict(firmwareSha256=FIRMWARE, pinnedBinary=FIRMWARE == PINNED, engineSha256=sha(BINARY),
                  corrections=fits, landings={}, squares={})
    for name, condition in CONDITIONS.items():
        kind, temp, wind, tau = condition
        sitl = (heat if kind == "heat" else {}) | dict(SIM_IMUT_START=temp, SIM_IMUT_TCONST=tau)
        rows = {}
        for label, chosen in (("corrected", fits[kind]), ("uncorrected", None)):
            folder = root / name / label
            fly(folder / "gps", "gps", gyro_fit=chosen, sitl=sitl, start=start_of(wind))
            rows[label] = landing(folder / "gps", condition, chosen)
        rows |= judge(name, rows["corrected"], rows["uncorrected"])
        report["landings"][name] = rows
        print(name, *(rows[k]["touchdownOffsetM"] for k in ("corrected", "uncorrected")),
              "limit", rows["corrected"]["limitM"], "pass" if rows["passed"] else "FAIL", flush=True)
    for name in ("cold-wind3", "cold-wind6"):
        folder = root / name / "corrected" / "square"
        fly(folder, "square", gyro_fit=clock_fit, sitl=dict(SIM_IMUT_START=25.), start=start_of(CONDITIONS[name][2]))
        report["squares"][name] = square(folder, CONDITIONS[name], clock_fit)
        print(name, "square", report["squares"][name], flush=True)
    args.out.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")
