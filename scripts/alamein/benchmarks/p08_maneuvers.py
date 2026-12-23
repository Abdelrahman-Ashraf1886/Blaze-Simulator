"""A08.6 on three closed-loop manoeuvres: which parameters matter, and is the order stable?

The ready-made survey quad flies in empty space with the app's default detailed physics and fixed
controller gains. One parameter changes at a time. This compares the model with itself. It is not a
comparison with a real aircraft.
"""
import argparse
import copy
import csv
import hashlib
import json
from pathlib import Path
import subprocess

import numpy as np

from phase5 import ROOT, require
from phase6 import BINARY

FIXTURE = ROOT / "scripts/alamein/fixtures/survey-quad-13.json"
SETTLE_S, END_S = 5., 9.
# Fractional change of each parameter: a plausible bench uncertainty, ASSUMED. ESC delay moves by one tick.
SPREAD = dict(mass=.05, inertia=.05, thrust_coefficient=.05, torque_coefficient=.10, motor_kv=.05,
              winding_resistance=.10, battery_resistance=.30, rotor_inertia=.10, body_drag=.30,
              esc_delay=1 / 3, esc_slew=.30, blade_solidity=.30, propeller_pitch=.10)


def setpoint(manoeuvre, t):
    dt = t - SETTLE_S
    if manoeuvre == "climb":
        return dict(altitudeM=100. + (3. if dt >= 0 else 0.))
    if manoeuvre == "roll-doublet":
        angle = np.radians(20.) * (1 if 0 <= dt < .5 else -1 if .5 <= dt < 1. else 0)
        return dict(altitudeM=100., attitude=[float(np.sin(angle / 2)), 0., 0., float(np.cos(angle / 2))])
    return dict(altitudeM=100., yawRateRadps=1. if 0 <= dt < 1.5 else 0.)


def scaled(base, name, k):
    f = copy.deepcopy(base)
    v, motors = f["vehicle"], f["propulsion"]["motors"]
    body, = v["parts"]
    if name == "mass":
        v["totalMassKg"] = body["massKg"] = body["massKg"] * k
    elif name == "inertia":
        v["inertia"] = body["inertia"] = [x * k for x in body["inertia"]]
    elif name == "battery_resistance":
        f["propulsion"]["battery"]["internalResistanceOhm"] *= k
    elif name == "body_drag":
        f["aero"]["cdBody"] = [x * k for x in f["aero"]["cdBody"]]
    elif name == "esc_delay":
        f["esc"]["delayTicks"] = round(f["esc"]["delayTicks"] * k)
    elif name == "esc_slew":
        f["esc"].update(risePerS=f["esc"]["risePerS"] * k, fallPerS=f["esc"]["fallPerS"] * k)
    elif name == "blade_solidity":
        f["rotorAero"]["blade"]["solidity"] *= k
    elif name == "propeller_pitch":
        f["rotorAero"]["pitchToDiameter"] *= k
    elif name:
        field = dict(thrust_coefficient="thrustCoefNs2", torque_coefficient="torqueCoefNms2", motor_kv="kvRadPerSV",
                     winding_resistance="resistanceOhm", rotor_inertia="inertiaKgM2")[name]
        for m in motors:
            m[field] *= k
    return f


def fly(f, manoeuvre):
    load = dict(type="vehicle.load", vehicle=f["vehicle"], propulsion=f["propulsion"], aero=f["aero"])
    start = dict(type="flight.session.start", airDensityKgM3=f["airDensityKgM3"], cutoff=f["cutoff"], esc=f["esc"],
                 environment=dict(ground=None, obstacles=[], rotorAero=f["rotorAero"]), startPositionM=[0, 0, 100])
    steps = [dict(type="flight.session.step", steps=10, setpoint=setpoint(manoeuvre, k / 100)) for k in range(round(END_S * 100))]
    lines = "".join(json.dumps(dict(r, id=i)) + "\n" for i, r in enumerate([load, start, *steps], 1))
    run = subprocess.run([BINARY], input=lines, stdout=subprocess.PIPE, check=True, text=True)
    replies = [json.loads(line) for line in run.stdout.splitlines()]
    bad = next((r for r in replies if not r["ok"]), None)
    require(bad is None and len(replies) == len(steps) + 2, bad)
    rows = []
    for r in replies[2:]:
        d = r["result"]["diagnostic"]
        rows.append([d["state"]["timeS"], d["state"]["comM"][2], *d["state"]["angularVelocityBodyRadps"], d["battery"]["currentA"]])
    return np.array(rows)


def output(manoeuvre, rows, nominal):
    use = nominal[:, 0] > SETTLE_S
    column, unit = dict(climb=(1, 1000.), **{"roll-doublet": (2, 1000.)}, **{"yaw-step": (4, 1000.)})[manoeuvre]
    motion = np.sqrt(np.mean((rows[use, column] - nominal[use, column]) ** 2)) * unit
    charge = np.sum(rows[use, 5]) / np.sum(nominal[use, 5]) - 1
    return float(motion), float(100 * charge)


def study(base, size):
    table = {}
    for manoeuvre in ("climb", "roll-doublet", "yaw-step"):
        nominal = fly(base, manoeuvre)
        require(np.array_equal(nominal, fly(base, manoeuvre)), "Not repeatable")
        rows = {}
        for name, spread in SPREAD.items():
            spread = spread if name == "esc_delay" else spread * size
            pair = [output(manoeuvre, fly(scaled(base, name, 1 + s), manoeuvre), nominal) for s in (-spread, spread)]
            rows[name] = dict(change=round(spread, 4), motion=round(np.mean([p[0] for p in pair]), 4),
                              chargePct=round((abs(pair[0][1]) + abs(pair[1][1])) / 2, 4))
        table[manoeuvre] = dict(rows=rows, topMotion=sorted(rows, key=lambda n: -rows[n]["motion"])[:3],
                                topCharge=sorted(rows, key=lambda n: -rows[n]["chargePct"])[:3])
    return table


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    fixture = json.loads(FIXTURE.read_text())
    full, half = study(fixture, 1.), study(fixture, .5)
    report = dict(engineSha256=hashlib.sha256(BINARY.read_bytes()).hexdigest(), settleS=SETTLE_S, endS=END_S,
                  units=dict(climb="mm height RMSE", **{"roll-doublet": "mrad/s roll rate RMSE", "yaw-step": "mrad/s yaw rate RMSE"}),
                  spread=SPREAD, manoeuvres=full,
                  halfSpreadTopMotion={k: v["topMotion"] for k, v in half.items()},
                  sameTopThreeAtHalfSpread={k: set(v["topMotion"]) == set(full[k]["topMotion"]) for k, v in half.items()})
    with (args.out / "P08-manoeuvres.csv").open("w", newline="") as fp:
        w = csv.writer(fp, lineterminator="\n")
        w.writerow(["manoeuvre", "parameter", "change", "motion_rmse", "charge_change_pct"])
        for k, v in full.items():
            w.writerows([k, n, *r.values()] for n, r in v["rows"].items())
    (args.out / "P08-manoeuvres.json").write_text(json.dumps(report, indent=2) + "\n")
    for k, v in full.items():
        print(k, v["topMotion"], v["topCharge"], report["sameTopThreeAtHalfSpread"][k])
        print("  ", {n: (r["motion"], r["chargePct"]) for n, r in v["rows"].items()})
