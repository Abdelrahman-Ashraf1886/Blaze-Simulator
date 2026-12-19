#!/usr/bin/env python3
"""Run the local Blaze release self-check twice and compare sampled scenario responses."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

from baseline import SCHEMA, check, compare, environment, identity, trace


def encode(data):
    return json.dumps(data, separators=(",", ":"), allow_nan=False).encode() + b"\n"


def requests(fixture, interval):
    check(type(interval) is int and 1 <= interval <= 20_000, "Invalid sample interval")
    load = fixture["vehicleLoad"]
    scenario = fixture["scenario"]["requests"][0]
    check(load["type"] == "vehicle.load" and len(load["vehicle"]["motors"]) == 4,
          "Expected a four-motor self-check fixture")
    check(scenario["type"] == "scenario.run" and
          scenario["scenario"] == {"type": "builtin", "name": "balanced_hover"},
          "Expected balanced_hover as the first self-check scenario")
    run = {**scenario, "config": {**scenario["config"], "sampleEverySteps": interval}}
    commands = [{"type": "hello"}, load, run, {"type": "shutdown"}]
    return b"".join(encode({**c, "id": i}) for i, c in enumerate(commands, 1))


def capture(binary, commands, output):
    process = subprocess.run([str(binary.resolve())], input=commands, capture_output=True,
                             timeout=120, check=True)
    lines = process.stdout.splitlines()
    check(len(lines) == 4, "Expected four sidecar responses")
    data = []
    for i, line in enumerate(lines, 1):
        response = json.loads(line)
        check(response.get("id") == i and response.get("ok") is True,
              f"Sidecar request {i} failed: {response.get('error')}")
        data.append(response["result"])
    hello, vehicle, result, _ = data
    check(hello["protocolVersion"] == 2, "Unknown sidecar protocol")
    check(vehicle["valid"] is True and vehicle["motorCount"] == 4, "Vehicle failed to load")
    check(result["stateHash"] == result["report"]["finalStateHash"], "Inconsistent state hashes")
    output.write_bytes(lines[2] + b"\n")
    channels, rows = trace(output)
    check(len(rows) >= 2 and rows[0][0] == 0, "Expected at least two samples starting at tick 0")
    for i in range(4):
        check(f"motor.{i}.throttle" in channels, f"Missing motor {i} throttle")
    return {"engine": hello, "vehicle": vehicle, "channels": len(channels),
            "first_tick": rows[0][0], "last_tick": rows[-1][0], "report": result["report"]}


def pair(repo, binary, out, interval):
    fixture = repo / "scripts/release/fixtures/self-check.json"
    commands = requests(json.loads(fixture.read_text(encoding="utf-8")), interval)
    inputs = {"environment": environment(repo, {}), "binary": identity(binary),
              "fixture": identity(fixture)}
    out.mkdir(parents=True, exist_ok=False)
    commands_path = out / "requests.ndjson"
    commands_path.write_bytes(commands)
    a, b = out / "run1.json", out / "run2.json"
    runs = [capture(binary, commands, path) for path in (a, b)]
    diff = compare(a, b)
    hashes = [r["report"]["finalStateHash"] for r in runs]
    matched = not diff["first_divergence"] and hashes[0] == hashes[1]
    passed = all(r["report"]["passed"] is True for r in runs)
    result = {
        "schema": SCHEMA, "operation": "capture_pair", "engine_executed": True,
        "source": "local_closed_loop_balanced_hover", "inputs": inputs,
        "commands": identity(commands_path), "sample_every_steps": interval,
        "runs": runs, "trace_comparison": diff, "matching_final_state_hash": hashes[0] == hashes[1],
        "status": "different" if not matched else ("equal" if passed else "scenario_failed")
    }
    (out / "comparison.json").write_text(json.dumps(result, sort_keys=True, indent=2,
                                                     allow_nan=False) + "\n", encoding="utf-8")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[3])
    parser.add_argument("--binary", type=Path, help="Locally built protocol v2 sidecar")
    parser.add_argument("--out", type=Path, required=True, help="New output folder")
    parser.add_argument("--interval", type=int, default=20, help="Sample every N steps")
    args = parser.parse_args()
    name = "drone-engine.exe" if os.name == "nt" else "drone-engine"
    binary = args.binary or args.repo / "simulation-engine/target/release" / name
    try:
        result = pair(args.repo, binary, args.out, args.interval)
    except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError,
            subprocess.SubprocessError) as exc:
        print(json.dumps({"schema": SCHEMA, "operation": "capture_pair",
                          "status": "invalid", "error": str(exc)}))
        return 2
    print(json.dumps(result, sort_keys=True, indent=2))
    return int(result["status"] != "equal")


if __name__ == "__main__":
    sys.exit(main())
