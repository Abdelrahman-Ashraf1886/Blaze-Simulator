"""Build and exercise the optional P02 simulation sidecar, without external controllers."""

import argparse
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from landing_study import ENGINE, ROOT, prepare

PASSES = 32
TARGET = ENGINE / "target/contact-audit"
EXE = "drone-engine.exe" if os.name == "nt" else "drone-engine"
BINARY = ENGINE / "target/p02" / EXE


def environment():
    return dict(os.environ, CARGO_PROFILE_RELEASE_LTO="off",
                CARGO_PROFILE_RELEASE_CODEGEN_UNITS="16")


def cargo(workspace, command, *args):
    return ["cargo", command, "--release", "--offline", "--locked",
            "--manifest-path", str(workspace / "Cargo.toml"),
            "--target-dir", str(TARGET), *args]


def smoke(binary):
    """Use protocol v2 for the actual 480 mm box drop, at apex and rest."""
    h = [.05, .05, .02]
    inertia = [sum(x*x for j, x in enumerate(h) if i != j) / 3 for i in range(3)] + [0.] * 3
    origin = [0.] * 3
    part = dict(partId="box", massKg=1., com=origin, inertia=inertia,
                pose=dict(position=origin, quaternion=[0., 0., 0., 1.]),
                shape=dict(type="box", halfExtents=h))
    vehicle = dict(version=1, parts=[part], motors=[], totalMassKg=1., com=origin,
                   inertia=inertia, missingMass=[])
    floor = dict(ground=dict(friction=.5, restitution=.5), obstacles=[])
    requests = [dict(type="vehicle.load", vehicle=vehicle)]
    for seconds in (.469, 2.5, 2.5):
        requests.append(dict(type="sim.run", durationS=seconds, startPositionM=[0., 0., .5],
                             environment=floor))
    lines = "".join(json.dumps(dict(req, id=i)) + "\n" for i, req in enumerate(requests, 1))
    log = subprocess.run([binary], input=lines, text=True, capture_output=True, timeout=30,
                         check=True, cwd=ROOT)
    replies = [json.loads(line) for line in log.stdout.splitlines()]
    if len(replies) != 4 or not all(r.get("ok") and r["id"] == i for i, r in enumerate(replies, 1)):
        raise RuntimeError(f"Bad simulator replies {log.stdout[:350]}")
    load, apex, rest, repeat = [r["result"] for r in replies]
    height = apex["state"]["comM"][2] - .02
    state = rest["state"]
    x, y, _, _ = state["quaternion"]
    if not (load["valid"] and apex["steps"] == 469 and rest["steps"] == 2500
            and abs(height / .120 - 1) <= .02 and abs(state["comM"][2] - .02) < .001
            and math.hypot(x, y) < .001 and math.hypot(*state["linearVelocityMps"]) < .001
            and math.hypot(*state["angularVelocityRadps"]) < .001
            and rest["contactsDropped"] == 0 and len(rest["contacts"]) > 0
            and rest["state"] == repeat["state"] and rest["contacts"] == repeat["contacts"]):
        raise RuntimeError(f"Research sidecar drop failed. Height {height}, state {state}")
    return dict(height_at_469ms_m=height, rest_z_m=state["comM"][2],
                contact_events=len(rest["contacts"]), repeat_equal=True)


def build(workspace):
    subprocess.run(cargo(workspace, "build", "-p", "engine-host"), cwd=ROOT, check=True,
                   env=environment())
    # Publish only a checked executable, away from the standard release path.
    BINARY.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=BINARY.parent) as folder:
        trial = shutil.copy2(TARGET / "release" / EXE, folder)
        result = smoke(trial)
        os.replace(trial, BINARY)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dev", action="store_true", help="Open the development app with this build")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="blaze-p02-") as temp:
        result = build(prepare(Path(temp), PASSES, substep=True))
    print(BINARY, json.dumps(result), flush=True)
    if args.dev:
        cli = ROOT / "node_modules/electron-vite/bin/electron-vite.js"
        subprocess.run(["node", str(cli), "dev"], cwd=ROOT, check=True,
                       env={**os.environ, "BLAZE_UAV_ENGINE": str(BINARY)})


if __name__ == "__main__":
    main()
