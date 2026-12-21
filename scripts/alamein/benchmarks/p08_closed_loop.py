"""Exercise the paired rate metrics with the desktop step test and a perturbed plant."""
import argparse
import copy
import csv
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess

import numpy as np

from p08_metrics import rates
from p08_replay import ENGINE, FIXTURE

BINARY = ENGINE / "target/app" / ("drone-engine.exe" if os.name == "nt" else "drone-engine")
AXES = ("roll", "pitch", "yaw")


def run(binary, fixture, scale):
    load = copy.deepcopy(fixture["vehicleLoad"])
    vehicle = load["vehicle"]
    body, = vehicle["parts"]
    vehicle["inertia"] = body["inertia"] = [x * scale for x in body["inertia"]]
    requests = [load]
    for axis in AXES:
        command = copy.deepcopy(fixture["stepTest"]["requests"][0])
        command["test"].update(holdS=.2, durationS=1.2, decimationSteps=1,
                               step=dict(type="rate", axis=axis, amplitudeRadps=math.radians(10)))
        requests.append(command)
    payload = "".join(json.dumps(dict(cmd, id=i)) + "\n" for i, cmd in enumerate(requests))
    result = subprocess.run([binary], input=payload, capture_output=True, text=True, check=True, timeout=30)
    replies = [json.loads(line) for line in result.stdout.splitlines()]
    if (len(replies) != 4 or not all(r["ok"] and r["id"] == i for i, r in enumerate(replies))
            or not replies[0]["result"]["valid"]):
        raise ValueError(f"Invalid step response: {result.stdout[:300]}")
    data = []
    gains = replies[1]["result"]["gains"]
    for reply in replies[1:]:
        trial = reply["result"]
        if trial["endReason"] != "duration" or trial["gains"] != gains or trial["error"]:
            raise ValueError("Incomplete maneuver or mismatched gains")
        samples = trial["trace"]["samples"]
        data.append([[s["timeS"], s["signal"]["setpointRadps"], s["signal"]["measuredRadps"]]
                     for s in samples])
    samples = np.asarray(data)
    if (samples.shape != (3, 1200, 3) or not np.isfinite(samples).all()
            or not np.allclose(samples[:, :, 0], np.arange(1200) * .001, rtol=0, atol=1e-10)
            or not np.allclose(samples[:, :, 1], np.where(np.arange(1200) < 200, 0, math.radians(10)))):
        raise ValueError("Unexpected sample clock or command")
    return gains, samples[:, :, 2].T


def campaign(out):
    fixture = json.loads(FIXTURE.read_bytes())
    gains, nominal = run(BINARY, fixture, 1.)
    changed_gains, variant = run(BINARY, fixture, 1.05)
    if gains != changed_gains or np.any(np.all(nominal == variant, axis=0)):
        raise ValueError("Expected fixed controller and a response change on each axis")
    time = np.arange(len(nominal)) * .001
    axes = rates(time, nominal, variant)["axes"]
    for row in axes.values():
        del row["passed"]  # sensitivity only, no independent physical reference
    report = dict(scope="Three separate synthetic single-axis rate steps, Blaze internal controller.",
                  engine_sha256=hashlib.sha256(BINARY.read_bytes()).hexdigest(),
                  gains_sha256=hashlib.sha256(json.dumps(gains, sort_keys=True).encode()).hexdigest(),
                  step_radps=math.radians(10), step_at_s=.2, duration_s=1.2, inertia_scale=1.05,
                  axes=axes)
    out.mkdir(parents=True, exist_ok=False)
    with (out / "rates.csv").open("w", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(["time_s", *(prefix + a + "_radps" for prefix in ("nominal_", "variant_") for a in AXES)])
        writer.writerows(np.column_stack((time, nominal, variant)))
    (out / "closed-loop.json").write_text(json.dumps(report, allow_nan=False, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    campaign(parser.parse_args().out)
