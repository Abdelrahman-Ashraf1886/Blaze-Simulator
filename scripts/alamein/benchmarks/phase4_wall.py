"""P04. Hover beside a wall, in a corridor and in the open, with and without the wall and neighbour effects.

A real engine session on the survey quad. The pilot holds height and level attitude, not position, so
the wall pull shows as sideways motion. Expected first pull: 2 near rotors x 0.005 rho n^2 D^4 at 1.2 R.
"""
import argparse
import csv
import json
import math
from pathlib import Path

import numpy as np

from p08_maneuvers import FIXTURE
from phase5 import require
from phase6 import BINARY
import subprocess

SECONDS = 6


def fly(f, near_m, both, aero):
    """`near_m` is the gap from the near rotor hubs to the wall face, or None for open space."""
    hub = max(m["position"][0] for m in f["vehicle"]["motors"])
    walls = [] if near_m is None else [1, -1] if both else [1]
    surface = dict(friction=.5, restitution=.1, quaternion=[0, 0, 0, 1])
    obstacles = [dict(surface, id=f"wall{s}", type="box", halfExtents=[.1, 10, 10], center=[s * (hub + near_m + .1), 0, 100]) for s in walls]
    rotor = dict(f["rotorAero"], wall=aero, interaction=aero)
    load = dict(type="vehicle.load", vehicle=f["vehicle"], propulsion=f["propulsion"], aero=f["aero"])
    start = dict(type="flight.session.start", airDensityKgM3=f["airDensityKgM3"], cutoff=f["cutoff"], esc=f["esc"],
                 environment=dict(ground=None, obstacles=obstacles, rotorAero=rotor), startPositionM=[0, 0, 100])
    step = dict(type="flight.session.step", steps=20, setpoint=dict(altitudeM=100.))
    lines = "".join(json.dumps(dict(r, id=i)) + "\n" for i, r in enumerate([load, start] + [step] * (SECONDS * 50), 1))
    run = subprocess.run([BINARY], input=lines, stdout=subprocess.PIPE, check=True, text=True)
    replies = [json.loads(line) for line in run.stdout.splitlines()]
    bad = next((r for r in replies if not r["ok"]), None)
    require(bad is None, bad)
    rows = [r["result"]["diagnostic"] for r in replies[2:]]
    return np.array([[d["state"]["timeS"], *d["state"]["comM"], d["battery"]["currentA"]] for d in rows])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    f = json.loads(FIXTURE.read_text())
    radius = f["rotorAero"]["radiusM"]
    cases = dict(open=(None, False), wall=(2.5 * radius, False), corridor=(2.5 * radius, True))
    runs = {(name, on): fly(f, *case, on) for name, case in cases.items() for on in (False, True)}
    late = lambda r: r[r[:, 0] > 3]
    current = {on: float(late(runs["open", on])[:, 4].mean()) for on in (False, True)}
    report = dict(gapM=round(2.5 * radius, 4), seconds=SECONDS,
                  sidewaysM={f"{n}-{'on' if on else 'off'}": round(float(r[-1, 1] - r[0, 1]), 5) for (n, on), r in runs.items()},
                  hoverCurrentA={"off": round(current[False], 4), "on": round(current[True], 4)},
                  extraCurrentPct=round(100 * (current[True] / current[False] - 1), 3))
    s = report["sidewaysM"]
    # Compare with the same case switched off, so the vehicle's own small CoM offset cancels.
    pull = {n: s[f"{n}-on"] - s[f"{n}-off"] for n in cases}
    report["pullM"] = {k: round(v, 5) for k, v in pull.items()}
    require(pull["wall"] > .01 and abs(pull["corridor"]) < .25 * pull["wall"], f"Wall pull {pull}")
    require(0 < report["extraCurrentPct"] < 8, "Neighbour load")
    with (args.out / "P04-wall.csv").open("w", newline="") as fp:
        w = csv.writer(fp, lineterminator="\n")
        w.writerow(["time_s", *(f"{n}_{'on' if on else 'off'}_x_m" for n, on in runs)])
        w.writerows([[round(float(t), 3), *(round(float(r[i, 1]), 5) for r in runs.values())] for i, t in enumerate(runs["open", True][:, 0])])
    (args.out / "P04-wall.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report))
