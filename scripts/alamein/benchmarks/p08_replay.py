"""Replay pre-aligned 1 kHz motor commands with Blaze, or run the P08 synthetic sweep.

Input is time_ms,m1,m2,m3,m4 in vehicle motor order. The first command is
applied at t=0. Each replay.csv record is the state one tick after application.
Start level, at rest, in free space. P03 ESCs are armed throughout.
"""
import argparse
import copy
import csv
import hashlib
import io
import json
import math
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[3]
ENGINE = ROOT / "simulation-engine"
FIXTURE = ROOT / "scripts/release/fixtures/self-check.json"
HEADER = ["time_ms", "m1", "m2", "m3", "m4"]
POSITION = ("x_m", "y_m", "z_m")
RATES = ("roll_radps", "pitch_radps", "yaw_radps")


def build():
    target = ENGINE / "target"
    subprocess.run(["cargo", "build", "--offline", "--locked", "--manifest-path", ENGINE / "Cargo.toml",
                    "--target-dir", target, "-p", "engine-core", "--example", "p08_replay"], cwd=ROOT, check=True)
    return target / "debug/examples" / ("p08_replay.exe" if os.name == "nt" else "p08_replay")


def commands_from(path):
    commands = []
    with path.open(encoding="utf-8-sig", newline="") as f:
        rows = csv.reader(f, strict=True)
        if next(rows, None) != HEADER:
            raise ValueError("Expected " + ",".join(HEADER))
        for i, row in enumerate(rows):
            if len(row) != 5 or int(row[0]) != i or i >= 10000:
                raise ValueError(f"Expected contiguous commands at 0..9999 ms, invalid row {i+2}")
            duty = list(map(float, row[1:]))
            if not all(0 <= v <= 1 for v in duty):
                raise ValueError(f"Invalid normalized command at {i} ms")
            commands.append(duty)
    if not commands:
        raise ValueError("Empty command log")
    return commands


def synthetic():
    # Start near hover. Paired roll, pitch and yaw inputs in P00 motor order.
    commands = [[.37] * 4 for _ in range(1000)]
    for start, signs in [(150, (-1, 1, 1, -1)), (400, (-1, 1, -1, 1)), (650, (-1, -1, 1, 1))]:
        for tick in range(start, start+160):
            direction = 1 if tick < start+80 else -1
            commands[tick] = [.37 + .018 * direction * sign for sign in signs]
    return commands


def replay(binary, load, commands, delay_ms=3):
    request = json.dumps(dict(load=load, commands=commands, delay_ms=delay_ms), allow_nan=False)
    result = subprocess.run([binary], input=request, text=True, capture_output=True, timeout=60)
    if result.returncode:
        raise ValueError(f"Engine replay failed: {result.stderr.strip()}")
    trace = [{k: int(v) if k == "time_ms" else float(v) for k, v in row.items()}
             for row in csv.DictReader(io.StringIO(result.stdout))]
    if len(trace) != len(commands) or any(row["time_ms"] != i or not all(map(math.isfinite, row.values()))
                                          for i, row in enumerate(trace, 1)):
        raise ValueError("Invalid replay output or clock")
    return trace


def sweep(binary, load, commands, baseline):
    """One change at a time on P00's single lumped part. Keep torque coefficient fixed."""
    def delta(trace, fields):
        errors = (sum((a[k] - b[k])**2 for k in fields)
                  for a, b in zip(trace, baseline, strict=True))
        return round(math.sqrt(math.fsum(errors) / len(trace)), 10)

    results = []
    for parameter in ("mass_scale", "inertia_scale", "thrust_coefficient_scale", "esc_delay_ms"):
        cases = []
        for value in ((2, 4) if parameter == "esc_delay_ms" else (.95, 1.05)):
            variant = copy.deepcopy(load)
            vehicle = variant["vehicle"]
            body, = vehicle["parts"]
            delay = 3
            if parameter == "mass_scale":
                body["massKg"] = vehicle["totalMassKg"] = body["massKg"] * value
            elif parameter == "inertia_scale":
                body["inertia"] = vehicle["inertia"] = [x * value for x in body["inertia"]]
            elif parameter == "thrust_coefficient_scale":
                for motor in variant["propulsion"]["motors"]:
                    motor["thrustCoefNs2"] *= value
            else:
                delay = value
            trace = replay(binary, variant, commands, delay)
            cases.append(dict(value=value, position_rmse_m=delta(trace, POSITION),
                              body_rate_rmse_radps=delta(trace, RATES)))
        score = round(sum(case["position_rmse_m"] for case in cases) / 2, 10)
        results.append(dict(parameter=parameter, mean_position_rmse_m=score, cases=cases))
    results.sort(key=lambda r: r["mean_position_rmse_m"], reverse=True)
    canonical = json.dumps(load, sort_keys=True, separators=(",", ":")).encode()
    return dict(scope="Synthetic P00 Quad X, free space from rest, P03 ESC. No field validation.",
                vehicle_load_sha256=hashlib.sha256(canonical).hexdigest(),
                air_density_kg_m3=1.225, nominal_delay_ms=3, ticks=len(commands), tick_ms=1,
                ranking="Mean of low/high 3D position RMSE from nominal over all ticks. Local to these inputs and ranges.",
                top_three=[r["parameter"] for r in results[:3]], results=results)


def run(out, commands_path=None, vehicle_path=None):
    if vehicle_path and not commands_path:
        raise ValueError("--vehicle requires --commands")
    commands = commands_from(commands_path) if commands_path else synthetic()
    config = json.loads((vehicle_path or FIXTURE).read_text(encoding="utf8"))
    if not isinstance(config, dict) or not isinstance(config.get("vehicleLoad"), dict):
        raise ValueError("Expected a JSON object containing vehicleLoad")
    load = config["vehicleLoad"]
    binary = build()
    trace = replay(binary, load, commands)
    if replay(binary, load, commands) != trace:
        raise ValueError("Repeated nominal replay changed")
    report = None if commands_path else sweep(binary, load, commands, trace)
    out.mkdir(parents=True, exist_ok=False)
    with (out / "commands.csv").open("w", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(HEADER)
        writer.writerows([i, *row] for i, row in enumerate(commands))
    with (out / "replay.csv").open("w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=trace[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(trace)
    if report:
        report["commands_sha256"] = hashlib.sha256((out / "commands.csv").read_bytes()).hexdigest()
        report["nominal_repeated_exactly"] = True
        (out / "sensitivity.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")
    print(f"{len(trace)} matched nominal ticks in {out}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--commands", type=Path, help="Aligned 1 ms CSV. Omit to run the synthetic sensitivity study.")
    parser.add_argument("--vehicle", type=Path, help="JSON containing vehicleLoad. Default is the P00 fixture.")
    parser.add_argument("--out", type=Path, required=True, help="New output directory")
    options = parser.parse_args()
    try:
        run(options.out, options.commands, options.vehicle)
    except (OSError, ValueError, csv.Error, KeyError, subprocess.SubprocessError) as exc:
        parser.error(str(exc))
