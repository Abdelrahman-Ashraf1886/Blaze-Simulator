#!/usr/bin/env python3
"""Re-check two entries of documentation/alamein/known-issues.md on real builds.

1. Multi-point contact rebound: a level 1 kg box falls 480 mm, friction and
   restitution 0.5, so the reference rebound height is 0.5^2 * 480 = 120 mm.
2. Engineering wing stop at 1.5 m/s: the three trials of engineering_probes.py,
   without the Blender stage (the wing edge distance comes from the recorded report).

Pass a stock engine (cargo build) and the desktop engine (npm run engine:build).
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts/alamein/world"))


def rebound(engine):
    # The reference box of research_engine.smoke: half sizes 50 x 50 x 20 mm, solid inertia.
    half = [.05, .05, .02]
    inertia = [sum(h * h for j, h in enumerate(half) if i != j) / 3 for i in range(3)] + [0.] * 3
    part = dict(partId="box", massKg=1., com=[0.] * 3, inertia=inertia,
                pose=dict(position=[0.] * 3, quaternion=[0., 0., 0., 1.]),
                shape=dict(type="box", halfExtents=half))
    load = dict(type="vehicle.load", vehicle=dict(version=1, parts=[part], motors=[], totalMassKg=1.,
                com=[0.] * 3, inertia=inertia, missingMass=[]))
    heights = range(341, 651, 2)  # ms after release, spanning the first bounce.
    requests = [load] + [{
        "type": "sim.run", "durationS": ms / 1000, "startPositionM": [0, 0, 0.5],
        "environment": {"ground": {"friction": 0.5, "restitution": 0.5}, "obstacles": []},
    } for ms in heights]
    text = "".join(json.dumps(dict(r, id=i)) + "\n" for i, r in enumerate(requests, 1))
    out = subprocess.run([engine], input=text, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                         check=True, text=True).stdout.splitlines()
    replies = [json.loads(line) for line in out]
    if len(replies) != len(requests) or not all(r["ok"] for r in replies):
        raise SystemExit(f"rebound probe failed: {replies[:2]}")
    return max(r["result"]["state"]["comM"][2] for r in replies[1:]) - 0.02


def wing(engine):
    import engineering_probes as probes
    rows, ids = probes.load_revision()
    env = probes.scene([dict(row, id=i) for row, i in zip(rows, ids, strict=True)])
    recorded = json.loads((ROOT / "documentation/alamein/evidence/engineering-probes.json").read_text())
    data = {"wingLeadingEdge": {"physicalM": recorded["wingFast"]["edgeM"]}}
    args = engine, env, ids, probes.rays(rows), data, rows[448]
    keys = ("approachSpeedLimitMps", "abortOnImpact", "stopConfirmed", "firstCrossingHeightM",
            "finalClosingSpeedMps")
    out = {}
    for name, extra in (("continuingCommand1.5", dict(abort=False)), ("abortOnImpact1.5", {}),
                        ("abortOnImpactFast", dict(speed=2.0, travel=4.0))):
        result = probes.wing_stress(*args, **extra)
        out[name] = {k: result[k] for k in keys}
        out[name]["impactNormalSpeedMps"] = result["firstImpact"]["normalSpeedMps"]
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stock", type=Path, required=True)
    parser.add_argument("--desktop", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    report = {}
    for name, engine in (("stock", args.stock.resolve()), ("desktop", args.desktop.resolve())):
        report[name] = {
            "engineSha256": hashlib.sha256(engine.read_bytes()).hexdigest(),
            "reboundMm": round(rebound(engine) * 1000, 2),
            "wing": wing(engine),
        }
    report["referenceReboundMm"] = 120.0
    args.out.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
