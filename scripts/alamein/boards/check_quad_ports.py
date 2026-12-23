"""Check four ESC taps against independent branch sums at each simulated millisecond."""

import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[3]
LEVELS = (.3, .8, .1, .7, .35)


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def section_resistance(path):
    board = json.loads(path.read_text(encoding="utf-8"))
    source = Path(__file__).with_name("quad-pdb.kicad_pcb").read_bytes()
    require(board["sourceSha256"] in {sha256(data).hexdigest() for data in (source, source.replace(b"\r\n", b"\n"))},
            "Expected the quad PDB fixture")
    tracks = board["tracks"]
    expected = {(net, x, x+8, y, y) for net, y in (("VBAT", 3), ("GND", -3)) for x in (-16, -8, 0, 8)}
    actual = {(t["net"], t["x1"], t["x2"], t["y1"], t["y2"]) for t in tracks}
    require(not board["unsupportedNets"] and len(tracks) == 8 and actual == expected and
            all(t["layer"] == "F.Cu" and t["widthMm"] == 2 and t["lengthMm"] == 8 for t in tracks),
            "Review the KiCad import before using the four-section solution")
    return 2 * .008 / (58 * 2 * .035)  # two rails at 20 °C, 35 µm copper


def check(engine, board):
    r = section_resistance(board)
    fixture = json.loads((ROOT / "scripts/release/fixtures/self-check.json").read_text(encoding="utf-8"))
    load = fixture["vehicleLoad"]
    load["propulsion"]["boardPortsOhm"] = [[r * (1 + min(i, j)) for j in range(4)] for i in range(4)]
    start, step = fixture["flight"]["requests"][:2]
    requests = [load, start]
    for level in LEVELS:
        requests.extend([dict(step, steps=50, setpoint=dict(step["setpoint"], collective=level))] * 20)
    lines = "".join(json.dumps(dict(req, id=i)) + "\n" for i, req in enumerate(requests, 1))
    run = subprocess.run([engine], input=lines, stdout=subprocess.PIPE, check=True, timeout=90, text=True)
    replies = [json.loads(line) for line in run.stdout.splitlines()]
    require(len(replies) == len(requests) and all(v["ok"] and v["id"] == i for i, v in enumerate(replies, 1)),
            "Incomplete or rejected flight session")
    initial = replies[1]["result"]
    require(replies[0]["result"]["valid"] and initial["dtS"] == .001, "Invalid vehicle or timestep")
    channels = initial["channels"]
    count, worst, peak, energy, minimum = 0, 0., 0., 0., math.inf
    for reply in replies[2:]:
        rows = reply["result"]["samples"]["rows"]
        require(len(rows) == 50, "Missing electrical samples")
        for sample in rows:
            row = dict(zip(channels, sample, strict=True))
            count += 1
            require(row["step"] == count, "Discontinuous sample clock")
            # Each section carries the signed currents of all downstream ESCs.
            tap = [row[f"motor.{i}.current"] * row[f"motor.{i}.throttle"] for i in range(4)]
            branch = [sum(tap[i:]) for i in range(4)]
            pack = 10 - .01 * sum(tap)
            loss = r * sum(a*a for a in branch)
            voltage = [pack - r * sum(branch[:i+1]) for i in range(4)]
            power = sum(a*v for a, v in zip(tap, voltage, strict=True))
            require(abs(row["pack.current"] - sum(tap)) < 1e-9 and abs(row["pack.voltage"] - pack) < 1e-9 and
                    abs(row["board.busVoltage"] - min(voltage)) < 1e-9, "Pack or ESC voltage mismatch")
            for i, v in enumerate(voltage):
                winding = (v * row[f"motor.{i}.throttle"] - row[f"motor.{i}.speed"] / 100) / .1
                require(abs(winding - row[f"motor.{i}.current"]) < 1e-9, "Winding current mismatch")
            err = max(abs(loss - row["board.loss"]), abs(pack * sum(tap) - loss - power))
            require(err < 1e-8, "Power mismatch")
            worst, peak, minimum = max(worst, err), max(peak, loss), min(minimum, *voltage)
            energy += loss * .001
    require(count == 5000 and 0 < minimum < 10 and peak > 0, "No powered samples")
    return dict(samples=count, maxPowerResidualW=worst, minEscV=minimum, peakLossW=peak, sampledHeatJ=energy)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, required=True)
    parser.add_argument("--board", type=Path, default=ROOT / "documentation/alamein/evidence/P08/quad-pdb.json")
    args = parser.parse_args()
    print(json.dumps(check(args.engine.resolve(strict=True), args.board), indent=2, allow_nan=False))
