"""Compare ArduCopter BAT with deterministic Blaze JSON replay and quantify GPS drift.

Run arducopter_square.py normally and with --case undervoltage in the same --runs
directory. Use the exact original engine binary. No live autopilot is involved in replay.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import socket
import struct
import subprocess

import numpy as np

from arducopter_link import BINARY, SIM
from arducopter_score import clock, dataflash, limits, load_trace, touchdown
from arducopter_square import EPOCH, FIRMWARE, HOME, LOW_PACK, LOW_PACK_PARAMETERS, LOW_PACK_R
from phase6 import model, owned, process, require

CASES = ("square", "gps", LOW_PACK)
BAT_LAG_MS = 2  # One JSON interval on 4.7.3 at 500 Hz. Never fit per signal or run.


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def replay(folder, times, motors):
    """Recover battery and attitude omitted by the historical full-rate trace."""
    samples = []
    with process([BINARY, *SIM, "127.0.0.1:0", folder / "model.json", "--sensor-profile-applied"],
                 stdout=subprocess.DEVNULL, stderr=subprocess.PIPE) as engine, \
            socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as wire, (folder / "trace.ndjson").open() as trace:
        ready = engine.stderr.readline().decode()
        require(ready.startswith("Waiting for ArduPilot JSON at 127.0.0.1:"), ready)
        port = int(ready.rsplit(":", 1)[-1])
        owned(engine, "udp", port)
        wire.connect(("127.0.0.1", port))
        wire.settimeout(3)
        last = 0
        for i, (line, t, duties) in enumerate(zip(trace, times, motors, strict=True)):
            row = json.loads(line)
            steps = row["ms"] - last
            require(steps in (1, 2), "Expected 1 ms or 2 ms advances")
            last = row["ms"]
            pwm = [round(x * 1000) + 1000 for x in duties]
            require(all((u-1000)/1000 == d for u, d in zip(pwm, duties)), "Non-PWM command")
            wire.send(struct.pack("<HHI16H", 18458, 1000 // steps, i, *pwm, *([1000] * 12)))
            msg = json.loads(wire.recv(4096))
            require(abs(msg["timestamp"] - t) < 1.e-8 and msg["position"] == row["ned"] and
                    msg["velocity"] == row["velocity"], f"Replay diverged at {t} s")
            samples.append([msg["battery"]["voltage"], msg["battery"]["current"],
                            *msg["quaternion"], *msg["velocity"][:2]])
    result = np.array(samples)
    require(result.shape == (len(times), 8) and np.isfinite(result).all(), "Invalid battery, velocity or pose")
    return result


def totals(t, signal, bat_indices, observed):
    # Right endpoints at both sample rates, including signed current on spin-down.
    start, end = bat_indices[0], bat_indices[-1]
    fine = float(np.sum(np.diff(t[start:end+1]) * signal[start+1:end+1]))
    coarse = float(np.sum(np.diff(t[bat_indices]) * signal[bat_indices[1:]]))
    require(fine > 0 and coarse > 0 and abs(observed/coarse - 1) <= .001,
            "DataFlash accumulation disagrees with BAT-rate JSON")
    return dict(json500Hz=round(fine, 7), json10Hz=round(coarse, 7), firmware=round(observed, 7),
                firmwareVs500HzPct=round(100*(observed/fine - 1), 5),
                firmwareVs10HzPct=round(100*(observed/coarse - 1), 5))


def electrical(t, samples, battery, data, legacy):
    params = {m.Name: m.Value for m in data["PARM"]}
    capacity = battery["capacityC"] / 3.6
    expected = 3300 if legacy else capacity
    require(params.get("BATT_CAPACITY") == expected and params.get("BATT_MONITOR") == 4,
            "Unexpected battery monitor or capacity. Use --legacy-capacity only on historical 3300 mAh logs.")
    arm, stop = map(clock, data["ARM"])
    records = [m for m in data["BAT"] if m.Inst == 0]
    times = np.array([clock(m) for m in records])
    require(len(records) > 1 and np.all(np.diff(times) > 0), "BAT clock error")
    first, last = np.searchsorted(times, [arm, stop])
    require(0 < first < last < len(times), "BAT does not bracket flight")
    records = records[first-1:last+1]
    require(all(m.H for m in records) and all(b.TimeUS-a.TimeUS == 100000 for a, b in zip(records, records[1:])),
            "Unhealthy BAT or missing 10 Hz samples")
    at = np.array([m.TimeUS for m in records]) - BAT_LAG_MS * 1000
    ticks = np.rint(t*1e6).astype(np.int64)
    ix = np.searchsorted(ticks, at)
    require(ix[-1] < len(t) and np.array_equal(ticks[ix], at) and np.all(np.diff(ix) == 50),
            "BAT sample off JSON clock")
    v, i = samples[:, :2].T
    require(np.max(np.abs(battery["openCircuitVoltageV"] - battery["internalResistanceOhm"] * i - v)) < 1.e-6,
            "Pack voltage does not follow the benchmark load line")
    err_v = np.max(np.abs(v[ix] - [m.Volt for m in records]))
    err_i = np.max(np.abs(i[ix] - [m.Curr for m in records]))
    require(err_v <= 1.e-5 and err_i <= 1.e-5, "BAT voltage or current disagrees with JSON at fixed delay")
    loaded = slice(ix[0], ix[-1]+1)
    return dict(blazeCapacityMah=capacity, firmwareCapacityMah=expected, capacityMatched=capacity == expected,
                batSamples=len(records), jsonLagMs=BAT_LAG_MS, integrationWindowS=[t[ix[0]], t[ix[-1]]],
                maxAbsVoltageErrorV=round(float(err_v), 9), maxAbsCurrentErrorA=round(float(err_i), 9),
                minJsonV=round(float(v[loaded].min()), 5), maxJsonV=round(float(v[loaded].max()), 5),
                minJsonA=round(float(i[loaded].min()), 5), maxJsonA=round(float(i[loaded].max()), 5),
                chargeMah=totals(t, i/3.6, ix, records[-1].CurrTot-records[0].CurrTot),
                energyWh=totals(t, v*i/3600, ix, records[-1].EnrgTot-records[0].EnrgTot))


def drift(t, pos, samples, data, info, contact):
    """NED horizontal displacement from LAND entry until the first restored fix."""
    start, end = info["landModeS"], info["fixRestoredS"]
    a, b = np.searchsorted(t, [start, end])
    require(a < b < contact < len(t) and t[a] == start and t[b] == end, "Unexpected GPS recovery timeline")
    w, x, y, z = samples[a:b+1, 2:6].T  # body FRD to NED
    down = 1 - 2*(x*x + y*y)
    require(np.min(down) > .5 and np.allclose(w*w+x*x+y*y+z*z, 1), "Invalid attitude")
    # A tilt-only estimate, assuming vertical thrust balances weight throughout.
    # Residual includes descent dynamics and drag. Rotate the body -Z thrust axis.
    accel = -9.80665 * np.column_stack([2*(x*z+w*y), 2*(y*z-w*x)]) / down[:, None]
    local = t[a:b+1]
    weighted = (end-local)[:, None] * accel
    tilted = ((weighted[1:] + weighted[:-1]) * np.diff(local)[:, None] / 2).sum(axis=0)
    carried = (end-start) * samples[a, 6:]
    delta = pos[b, :2] - pos[a, :2]
    ekf = [m for m in data["XKF1"] if m.C == 0 and start <= clock(m) < end]
    require(len(ekf) >= 2 and max(np.diff([start, *(clock(m) for m in ekf), end])) < .25, "EKF3 gap")
    tilt = np.degrees(np.arccos(np.clip(down, -1, 1)))
    estimated = [math.degrees(math.acos(math.cos(math.radians(m.Roll))*math.cos(math.radians(m.Pitch)))) for m in ekf]
    stopped = next((clock(m) for m in data["MSG"] if "stopped aiding" in m.Message and start < clock(m) < end), None)
    points = dict(noFix=info["noFixS"], land=start, firstGoodFix=end, touchdown=t[contact])
    if stopped:
        points["aidingStopped"] = stopped
    events = {}
    for name, at in points.items():
        i = np.searchsorted(t, at)
        events[name] = dict(bootS=at, offsetM=round(math.hypot(*pos[i, :2]), 5),
                            speedMps=round(math.hypot(*samples[i, 6:]), 5))
    return dict(events=events, goodFixToContactS=round(t[contact]-end, 4),
                meanTrueTiltDeg=round(float(np.mean(tilt)), 5), meanXkfTiltDeg=round(float(np.mean(estimated)), 5),
                measuredNE_m=delta.round(5).tolist(), initialVelocityNE_m=carried.round(5).tolist(),
                tiltEstimateNE_m=tilted.round(5).tolist(), residualNE_m=(delta-carried-tilted).round(5).tolist())


def audit(case, root, legacy=False, *, zero_gyro_drift=False):
    folder = root / case
    meta = json.loads((folder / "run.json").read_text())
    require(meta["case"] == case and meta["epoch"] == EPOCH and meta["firmwareSha256"] == FIRMWARE and
            meta["engineSha256"] == sha(BINARY), "Mislabeled run or incompatible build")
    require(not legacy or case != LOW_PACK, "No legacy undervoltage case exists")
    config = json.loads((folder / "model.json").read_text())
    expected = model(dict(ground=dict(friction=.65, restitution=.05), obstacles=[]), [0., 0., .02], "ideal", 42)
    battery = expected["vehicleLoad"]["propulsion"]["battery"]
    if case == LOW_PACK:
        battery["internalResistanceOhm"] = LOW_PACK_R
    del expected["sensorSuite"]
    expected.update(home=dict(latitudeDeg=HOME[0], longitudeDeg=HOME[1], altitudeM=HOME[2]),
                    pwmRange=[1000, 2000], sensorProfile=dict(imu=True, barometer=True, gps=True,
                                                              compass=True, positionEstimator=True))
    require(config == expected, "Unexpected P07 plant")
    data = dataflash(folder / "flight.BIN")
    info = limits(case, data, meta, zero_gyro_drift=zero_gyro_drift)
    t, pos, motors = load_trace(folder)
    require(not motors[-50:].any() and abs(pos[-1, 2]) < .03 and min(pos[:, 2]) < -2.4, "Expected flight and idle")
    contact = touchdown(t, pos, info["landModeS"])
    samples = replay(folder, t, motors)
    result = dict(firmwareSha256=FIRMWARE, engineSha256=meta["engineSha256"],
                  dataFlashSha256=sha(folder / "flight.BIN"), traceSha256=sha(folder / "trace.ndjson"),
                  matchedFrames=len(t), landModeS=info["landModeS"], landReason=info["landReason"],
                  touchdownS=t[contact], disarmedS=info["disarmedS"], internalResistanceOhm=battery["internalResistanceOhm"],
                  **electrical(t, samples, battery, data, legacy))
    if case == "gps":
        result["drift"] = drift(t, pos, samples, data, info, contact)
    if case == LOW_PACK:
        result.update(firstLowBatS=info["firstLowBatS"], lowToLandS=info["lowToLandS"],
                      lowVoltageV=LOW_PACK_PARAMETERS["BATT_LOW_VOLT"], timerS=LOW_PACK_PARAMETERS["BATT_LOW_TIMER"],
                      requestedLand=meta["requestedLand"])
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--case", choices=CASES)
    parser.add_argument("--legacy-capacity", action="store_true", help="Audit historical 3300 mAh logs separately")
    args = parser.parse_args()
    cases = [args.case] if args.case else CASES[:2] if args.legacy_capacity else CASES
    report = {}
    for case in cases:
        report[case] = audit(case, args.runs, args.legacy_capacity)
        print(case, report[case]["matchedFrames"], "matched frames", flush=True)
    args.out.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")
