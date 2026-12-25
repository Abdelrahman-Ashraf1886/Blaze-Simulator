"""P07 acceptance checks. Evaluate the full-rate Blaze trace against ArduCopter DataFlash."""
import argparse
from collections import defaultdict
from contextlib import closing
import csv
import hashlib
import json
import lzma
import math
from pathlib import Path
import shutil

import numpy as np
from pymavlink import DFReader

from arducopter_square import CASES, EPOCH, FAULTS, FIRMWARE, HOME, LOW_PACK, LOW_PACK_PARAMETERS, reference, require
from phase6 import model

HOLDS = [(10, 28), (42, 45), (59, 62), (76, 79), (93, 96)]
TOPICS = "MSG PARM ARM MODE DSF ORGN XKF1 XKF3 XKF4 GPS GPA RCOU MAG VISP VISV ERR BAT".split()


def clock(m):
    return m.TimeUS / 1e6


def rmse(values):
    require(len(values) and np.isfinite(values).all(), "Missing or nonfinite samples")
    return round(float(np.sqrt(np.mean(values**2))), 5)


def load_trace(folder):
    with (folder / "trace.ndjson").open() as f:
        rows = [json.loads(line) for line in f]
    ms = np.array([r["ms"] for r in rows])
    outputs = np.array([r["motors"] for r in rows])
    pos = np.array([r["ned"] for r in rows])
    require(len(ms) and ms[0] in (1, 2) and ms[-1] >= 5000 and np.all(np.diff(ms) > 0), "Bad startup or clock")
    require(np.all(np.diff(ms[ms >= 2000]) == 2), "Non-500 Hz trace")
    require(pos.shape == (len(ms), 3) and np.isfinite(pos).all() and outputs.shape == (len(ms), 4) and
            np.all((outputs >= 0) & (outputs <= 1)), "Invalid trace")
    require(not outputs[:100].any(), "Inherited motor output")
    return ms / 1000, pos - pos[np.searchsorted(ms, 2000)], outputs


def dataflash(path, topics=TOPICS):
    data = defaultdict(list)
    with closing(DFReader.DFReader_binary(str(path))) as reader:
        while (msg := reader.recv_msg()) is not None:
            kind = msg.get_type()
            if kind in topics and (kind != "MAG" or msg.I == 0):
                data[kind].append(msg)
    return data


def vision_coverage(data):
    coverage = {}
    for topic in ("VISP", "VISV"):
        times = [clock(m) for m in data[topic] if not m.Ign and EPOCH <= clock(m) < EPOCH + 96]
        gap = max(np.diff([EPOCH, *times, EPOCH + 96]))
        coverage[topic] = dict(samples=len(times), maxGapMs=round(float(gap) * 1000))
    return coverage


def check_sources(data, external):
    p = {m.Name: round(m.Value, 6) for m in data["PARM"]}
    expected = dict(AHRS_EKF_TYPE=3, ARMING_SKIPCHK=0, SIM_IMU_COUNT=1, SIM_WIND_SPD=0,
                    SIM_RATE_HZ=500, SCHED_LOOP_RATE=250, EK3_SRC1_POSZ=1, EK3_SRC1_YAW=1,
                    SIM_GPS1_ENABLE=int(not external), SIM_GPS2_ENABLE=0, SIM_BARO_RND=.2,
                    SIM_MAG_RND=0, SIM_ACC1_RND=0, SIM_GYR1_RND=0)
    # ArduPilot hides the GPS noise group when its simulated receiver is disabled.
    if external:
        expected.update(VISO_TYPE=1, SIM_VICON_RATE=50, SIM_VICON_TMASK=16, SIM_VICON_P_SD=.025, SIM_VICON_V_SD=.015)
    else:
        expected.update(SIM_GPS1_NOISE=0, SIM_GPS1_HZ=5, SIM_GPS1_LAG_MS=100)
    for bank in range(1, 4):
        for field in ("POSXY", "VELXY", "VELZ"):
            expected[f"EK3_SRC{bank}_{field}"] = 6 if external else 3
    for key, value in expected.items():
        require(p.get(key) == value, f"Unexpected {key}: {p.get(key)}")
    if external:
        require(not data["GPS"] and p["GPS1_TYPE"] == 0 and p["SIM_VICON_P_SD"] > 0
                and p["SIM_VICON_V_SD"] > 0, "Unexpected GPS or noise-free Vicon")
        for topic, row in vision_coverage(data).items():
            require(row["samples"] > 900 and row["maxGapMs"] < 800, f"External aiding gap for {topic}: {row}")
    else:
        require(data["GPS"] and not data["VISP"] and not data["VISV"], "Aiding source mismatch")


def low_pack_response(data, landing):
    """Check the separate SITL fault against actual BAT observations and firmware events."""
    params = {m.Name: round(m.Value, 6) for m in data["PARM"]}
    for key, value in dict(LOW_PACK_PARAMETERS, BATT_MONITOR=4, BATT_FS_VOLTSRC=0, BATT_LOW_MAH=0).items():
        require(params.get(key) == value, f"Unexpected {key}: {params.get(key)}")
    when = clock(landing)
    records = [m for m in data["BAT"] if m.Inst == 0 and EPOCH <= clock(m) <= when]
    first = next((i for i, m in enumerate(records) if m.Volt < params["BATT_LOW_VOLT"]), None)
    require(first is not None and first > 0 and all(m.H and math.isfinite(m.Volt) for m in records)
            and all(m.Volt < params["BATT_LOW_VOLT"] for m in records[first:])
            and all(b.TimeUS-a.TimeUS == 100000 for a, b in zip(records, records[1:]))
            and when-clock(records[-1]) <= .101,
            "Expected a sustained drop from healthy voltage")
    delay = when - clock(records[first])
    require(abs(delay - params["BATT_LOW_TIMER"]) <= .2 and landing.Rsn == 4 and
            any(m.Subsys == 6 and m.ECode == 1 and abs(clock(m)-when) < .1 for m in data["ERR"]) and
            any(m.Message == "Battery Failsafe" and abs(clock(m)-when) < .1 for m in data["MSG"]),
            "Missing or mistimed autonomous battery LAND")
    return dict(firstLowBatS=clock(records[first]), lowToLandS=round(delay, 3))


def check_gyro_drift(params, zero_gyro_drift):
    # Never count the idealized control as a GPS acceptance flight.
    expected = 0. if zero_gyro_drift else .05
    values = [m.Value for m in params if m.Name == "SIM_DRIFT_SPEED"]
    require(values and all(math.isclose(x, expected, abs_tol=1e-8) for x in values),
            f"Expected SIM_DRIFT_SPEED={expected} throughout the GPS run")


def limits(case, data, meta, *, zero_gyro_drift=False):
    require(not zero_gyro_drift or case == "gps", "The zero-drift control is GPS-only")
    messages = [m.Message for m in data["MSG"]]
    external = case == "external"
    expected_source = "using external nav data" if external else "using GPS"
    require(any("ArduCopter V4.7.3 (d9c5097c)" in m for m in messages), "Wrong firmware")
    require(any(expected_source in m for m in messages), "No EKF3 aiding evidence")
    require(not any("reset" in m.lower() for m in messages if "EKF3" in m), "Unexpected EKF3 reset")
    require(data["DSF"] and not any(m.Dp for m in data["DSF"]), "DataFlash drops")
    require([m.ArmState for m in data["ARM"]] == [1, 0] and not any(m.Forced for m in data["ARM"]),
            "Expected a normal arm and disarm")
    arm, stop = map(clock, data["ARM"])
    require(46.9 <= arm < 49 and stop > 60, "Unexpected flight window")
    health = [m for m in data["XKF4"] if arm <= clock(m) <= stop]
    require(len(health) > 200 and all(m.FS == 0 for m in health), "EKF fault in flight or no health data")
    origin = next(m for m in data["ORGN"] if m.Type == 0)
    require(abs(origin.Lat - HOME[0]) < 1e-6 and abs(origin.Lng - HOME[1]) < 1e-6
            and abs(origin.Alt - HOME[2]) < .1, "Origin mismatch")
    yaw = next(m.Yaw for m in data["XKF1"] if clock(m) >= arm)
    require(abs(yaw - HOME[3]) < 3, "Initial yaw mismatch")
    for i in range(1, 5):
        pwm = [getattr(m, f"C{i}") for m in data["RCOU"]]
        require(pwm and max(pwm) > 1200 and pwm[-1] == 1000, "PWM activation/disarm mismatch")
    check_sources(data, external)
    modes = [m for m in data["MODE"] if clock(m) >= arm - .1]
    require(modes[0].Mode == 4 and modes[-1].Mode == 9, "Expected GUIDED then LAND")
    require(all(m.Mode == 4 for m in modes[:-1]), "Unexpected mode switch")
    for at, key, value in FAULTS.get(case, ()):
        require(any(0 <= stamp - EPOCH - at < .5 and key == p and value == x
                    for stamp, p, x in meta["changes"]), f"Missing {key} confirmation")
    landing = modes[-1]
    require(meta["requestedLand"] == (case not in ("gps", LOW_PACK)), "Wrong landing policy")
    info = dict(origin=[origin.Lat, origin.Lng, origin.Alt], initialHeadingDeg=yaw, armedS=arm, disarmedS=stop,
                landModeS=clock(landing), landReason=landing.Rsn, dataFlashDrops=max(m.Dp for m in data["DSF"]),
                minVoltageV=round(min(m.Volt for m in data["BAT"]), 3), gpsSamples=len(data["GPS"]),
                visionPositions=len(data["VISP"]), visionVelocities=len(data["VISV"]))
    if external:
        info["routeAiding"] = vision_coverage(data)
    if case == "gps":
        check_gyro_drift(data["PARM"], zero_gyro_drift)
        first = next(clock(m) for m in data["GPS"] if clock(m) > 60 and m.Status < 3)
        recovered = next(clock(m) for m in data["GPS"] if clock(m) > first and m.Status >= 3)
        require(any(m.HAcc >= 1.9 for m in data["GPA"] if 58 <= clock(m) < 61), "Missing degradation")
        require(61 <= first < 62 and 79 <= recovered < 80 and first < clock(landing) < recovered
                and landing.Rsn == 6 and any("EKF Failsafe: changed to Land" in s for s in messages),
                "Missing autonomous EKF landing after loss")
        info.update(noFixS=first, fixRestoredS=recovered, lossToLandS=round(clock(landing)-first, 3))
    elif case == LOW_PACK:
        info.update(low_pack_response(data, landing))
    elif case == "compass":
        first = next(clock(m) for m in data["MAG"] if clock(m) >= 68 and not m.Health)
        recovered = next(clock(m) for m in data["MAG"] if clock(m) > first and m.Health)
        peak = max(abs(m.IMX) for m in data["XKF3"] if 61 <= clock(m) < 66)
        require(peak > 80 and first < 69 and 79 <= recovered < 80, "Missing compass fault")
        require(any(m.Subsys == 3 and m.ECode == 4 and 68 <= clock(m) < 69 for m in data["ERR"])
                and any(m.Subsys == 3 and m.ECode == 0 and 79 <= clock(m) < 80 for m in data["ERR"]),
                "Missing compass health events")
        require(92 <= clock(landing) < 93 and landing.Rsn == 2, "Unexpected compass response")
        info.update(compassUnhealthyS=first, compassHealthyS=recovered, peakAbsInnovationX=peak)
    else:
        require(146 <= clock(landing) < 147 and landing.Rsn == 2, "Early or unintended landing")
    return info


def route_metrics(t, pos, estimate, error):
    flight = (t >= 0) & (t < 96)
    require(t[0] <= 0 and t[-1] >= 96 and np.min(-pos[(t >= 9) & flight, 2]) > 2.4, "Premature descent")
    holds = [rmse(error[(t >= a) & (t < b)]) for a, b in HOLDS]
    require(max(holds) < .5, "Stable segment exceeded 0.5 m")
    require(np.max(np.linalg.norm(np.diff(estimate[flight], axis=0), axis=1)) < .03, "Position jump")
    return dict(routeRmseM=rmse(error[flight]), hoverAndCornerRmseM=holds,
                estimateRmseM=rmse(np.linalg.norm((estimate-pos)[flight], axis=1)))


def touchdown(sec, pos, landing):
    # Identify the arrest of descent near the resting plane. Crossing an altitude
    # threshold alone can put a moving vehicle well short of first contact.
    vz = np.diff(pos[:, 2]) / np.diff(sec)
    impact = (sec[2:] > landing) & (np.abs(pos[2:, 2]) < .003) & (vz[1:] < .2) & (vz[:-1] >= .2)
    require(np.any(impact), "No ground contact signature after LAND")
    return int(np.flatnonzero(impact)[0]) + 2


def save_trace(path, data, sec, pos, estimate, target, error, landing):
    def held(topic, key):
        dataset = data[topic]
        if not dataset:
            return np.full(len(sec), np.nan)
        ix = np.searchsorted([clock(m) for m in dataset], sec, side="right") - 1
        return np.where(ix < 0, np.nan, np.array([getattr(m, key) for m in dataset])[ix])
    gps, health, mag = held("GPS", "Status"), held("MAG", "Health"), held("XKF3", "IMX")
    with path.open("w", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow("boot_s,route_s,n,e,d,ekf_n,ekf_e,ekf_d,ref_n,ref_e,ref_d,error_m,gps_fix,mag_health,mag_x_innov".split(","))
        for i in range(np.searchsorted(sec, EPOCH - 3), len(sec), 50):
            valid = EPOCH <= sec[i] < min(landing, EPOCH + 96)
            row = [sec[i], sec[i]-EPOCH, *pos[i], *estimate[i], *(target[i] if valid else [np.nan]*3),
                   error[i] if valid else np.nan, gps[i], health[i], mag[i]]
            writer.writerow([round(v, 6) if np.isfinite(v) else "" for v in row])


def score(case, folder, dest):
    meta = json.loads((folder / "run.json").read_text())
    require(meta["case"] == case and meta["epoch"] == EPOCH and meta["firmwareSha256"] == FIRMWARE, "Mislabeled run")
    sec, pos, motors = load_trace(folder)
    dest.mkdir(exist_ok=True, parents=True)
    shutil.copyfile(folder / "run.json", dest / "run.json")
    if case in ("restart", "disconnect"):
        if case == "disconnect":
            require(1.9 <= meta["wallTimeoutS"] < 5 and meta["engineExit"] != 0 and
                    61 <= sec[-1] < 62 and np.min(motors[-20:]) > .1, "Expected timeout during hover")
        else:
            require(not motors.any() and sec[-1] > 5, "New session inherited commands")
        with (dest / "endpoint.csv").open("w", newline="") as f:
            writer = csv.writer(f, lineterminator="\n")
            writer.writerow(["boot_s", "north_m", "east_m", "down_m", "m1", "m2", "m3", "m4"])
            for i in [*range(20), *range(len(sec)-20, len(sec))]:
                writer.writerow([sec[i], *pos[i].round(6), *motors[i]])
        return dict(firstS=sec[0], lastS=sec[-1], samples=len(sec), maxMotor=float(motors.max()),
                    timeoutWallS=meta.get("wallTimeoutS"))
    log = folder / "flight.BIN"
    data = dataflash(log)
    result = limits(case, data, meta)
    require(not motors[-50:].any() and abs(pos[-1, 2]) < .03, "Expected touchdown and idle")
    t = sec - EPOCH
    ekf = data["XKF1"]
    times = np.array([clock(m) for m in ekf])
    require(times[0] < 45 and times[-1] > result["disarmedS"] and np.max(np.diff(times)) < .25, "EKF3 log gap")
    estimate = np.array([np.interp(sec, times, [getattr(m, f) for m in ekf], left=np.nan, right=np.nan)
                         for f in ("PN", "PE", "PD")]).T
    estimate -= estimate[np.searchsorted(sec, EPOCH)].copy()
    target = np.array([reference(x)[0] for x in t])
    error = np.linalg.norm(pos - target, axis=1)
    if case not in FAULTS and case != LOW_PACK:
        result.update(route_metrics(t, pos, estimate, error))
    touch = touchdown(sec, pos, result["landModeS"])
    result["restOffsetM"] = round(math.hypot(*pos[-1, :2]), 4)
    if case == "gps":
        before = np.searchsorted(sec, result["fixRestoredS"]) - 1
        result.update(preFixHorizontalErrorM=round(math.dist(pos[before, :2], estimate[before, :2]), 4),
                      maxHorizontalErrorDuringLossM=round(float(np.max(np.linalg.norm(
                          (pos-estimate)[(sec >= result["noFixS"]) & (sec < result["fixRestoredS"]), :2], axis=1))), 4))
    raw = log.read_bytes()
    result.update(touchdownS=sec[touch], touchdownOffsetM=round(math.hypot(*pos[touch, :2]), 4),
                  dataFlashSha256=hashlib.sha256(raw).hexdigest(), samples=len(sec))
    save_trace(dest / "trace.csv", data, sec, pos, estimate, target, error, result["landModeS"])
    (dest / "flight.BIN.xz").write_bytes(lzma.compress(raw))
    return result


def analyze(root, out):
    out.mkdir(exist_ok=True, parents=True)
    points = json.loads((root / "markers.json").read_text())
    require(math.dist(points["east"], [0, 10, -.02]) < .001 and
            math.dist(points["north"], [10, 0, -.02]) < .001, "Swapped markers")
    record = dict(markersNed=points, firmwareSha256=FIRMWARE, steadyJsonHz=500)
    configs = [json.loads((root / case / "model.json").read_text()) for case in CASES]
    for data in configs:
        data.pop("sensorProfile")
    baseline = model(dict(ground=dict(friction=.65, restitution=.05), obstacles=[]), [0., 0., .02], "reference", 42)
    require(all(m == configs[0] and "sensorSuite" not in m for m in configs), "Plant or wind changed")
    for key in ("vehicleLoad", "flightStart", "motorChannels", "twinWorldId"):
        require(configs[0][key] == baseline[key], f"Mismatch with PX4 reference: {key}")
    hashes = {json.loads((root / case / "run.json").read_text())["engineSha256"] for case in CASES}
    require(len(hashes) == 1, "Mixed engine versions")
    record["engineSha256"] = hashes.pop()
    for case in CASES:
        source = "external" if case == "external" else "square"
        for filename in ["defaults.parm", "model.json"]:
            require((root / case / filename).read_bytes() == (root / source / filename).read_bytes(), "Profile mismatch")
        record[case] = score(case, root / case, out / case)
        if source == case:
            for file in ("defaults.parm", "model.json"):
                shutil.copyfile(root / case / file, out / case / file)
        print(case, record[case].get("routeRmseM", "verified"), flush=True)
    (out / "metrics.json").write_text(json.dumps(record, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    analyze(args.runs, args.out)
