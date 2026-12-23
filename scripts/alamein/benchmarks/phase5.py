"""Replay sensor tests and exercise the staged desktop application with V8."""
import argparse
import csv
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
from collections import Counter

from landing_study import ENGINE, ROOT, prepare
from research_engine import EXE, PASSES
from phase4 import campus
from phase5_plot import plot
from phase5_wire import loopback

sys.path.insert(0, str(ROOT / "scripts/alamein/ros2"))
from sensor_bridge import SensorCursor, messages, simulation_time_us

SCHEMAS = {
    "NOISE": ("mode sample_ms accel_x_mps2 gyro_x_radps", 500),
    "STATS": ("axis mean variance predicted_variance", 6),
    "ALLAN": ("mode tau_ms accel_x_mps2 gyro_x_radps", 22),
    "TIMING": ("mode id sample_ms delivery_ms receipt_ms", 76),
    "COUNT": ("mode attempted delivered", 2),
    "GNSS": ("mode zone sample_ms delivery_ms sats error_m speed_error_mps east_variance_m2 speed_variance_m2ps2", 300),
    "RESPONSE": ("mode sample_ms input_m current_a yaw_deg heading_deg pressure_pa altitude_m", 200),
    "RANGE": ("zone distance_m", 2),
}


def require(condition, description):
    if not condition:
        raise ValueError(description)


def measure(workspace):
    text = subprocess.check_output([
        "cargo", "test", "--locked", "--offline", "--manifest-path", workspace / "Cargo.toml",
        "--target-dir", ENGINE / "target", "--workspace", "--features", "engine-host/autopilot",
        "p05", "--", "--nocapture", "--test-threads=1",
    ], cwd=ROOT, text=True)
    tables = {tag: [] for tag in SCHEMAS}
    for line in text.splitlines():
        _, marker, payload = line.partition("P05_")
        if not marker:
            continue
        tag, *values = payload.split(",")
        row = {}
        for key, value in zip(SCHEMAS[tag][0].split(), values, strict=True):
            if key in ("mode", "zone"):
                row[key] = value
            elif not value and tag == "GNSS" and row["sats"] == 0:
                row[key] = None
            else:
                row[key] = float(value)
                require(math.isfinite(row[key]), f"Non-finite {tag} value")
        tables[tag].append(row)
    for tag, (_, count) in SCHEMAS.items():
        require(len(tables[tag]) == count, f"Incomplete {tag} trace")
    require([x["delivered"] for x in tables["COUNT"]] == [1000, 900], "Wrong delivery count")
    require(sum(x["error_m"] is None for x in tables["GNSS"]) == 30, "Missing GNSS outage")
    return tables


# The app's default rotor effects (src/domain/detailed-physics.ts) for the 10x4.7 test vehicle.
ROTOR_AERO = dict(radiusM=.127, advanceRatio="apc-sf-10x4.7", pitchToDiameter=.47,
                  blade=dict(solidity=.125, liftSlopePerRad=5.73), dynamicInflow=True, descent=True,
                  coaxial=True, ceiling=True, wall=True, interaction=True)


def model(scene, position, mode, seed):
    fixture = json.loads((ROOT / "scripts/release/fixtures/self-check.json").read_text(encoding="utf8"))
    vehicle = fixture["vehicleLoad"]
    vehicle.pop("type")
    start = fixture["flight"]["requests"][0]
    for key in ("type", "controller", "sensors", "sampleEverySteps"):
        start.pop(key)
    start.update(environment=scene, startPositionM=position)
    return dict(vehicleLoad=vehicle, flightStart=start, motorChannels=[1, 2, 3, 4], twinWorldId="alamein",
                sensorSuite=dict(mode=mode, seed=seed))


def check_bridge(row):
    e = row["event"]
    outlets = dict(messages(row, 12.5))
    for data in outlets.values():
        stamp = data["header"]["stamp"]
        require(1000 * stamp["sec"] + stamp["nanosec"] / 1e6 == e["sample_ms"], "ROS sample clock")
    if e["sensor"] == "gnss":
        fix = outlets["fix"]
        if e["fix"] is None:
            require("velocity" not in outlets and fix["status"]["status"] == -1
                    and math.isnan(fix["latitude"]) and "lla_deg_deg_amsl_m" not in row, "Stale ROS fix")
        else:
            require(fix["altitude"] == row["lla_deg_deg_amsl_m"][2] + 12.5
                    and list(outlets["velocity"]["vector"].values()) == e["fix"]["velocity_enu_mps"]
                    and fix["position_covariance"][::4] == e["fix"]["variance_m2"], "ROS GNSS")
            require(math.isnan(dict(messages(row))["fix"]["altitude"]), "Unspecified geoid")
    elif e["sensor"] == "imu":
        require(list(outlets["imu"]["linear_acceleration"].values()) == e["accel_mps2"]
                and outlets["imu"]["orientation_covariance"][0] == -1, "ROS IMU")
    elif e["sensor"] == "baro":
        require(outlets["pressure"]["fluid_pressure"] == e["pressure_pa"], "ROS pressure")
    elif e["sensor"] == "mag":
        require(outlets["mag"]["magnetic_field"]["z"] == e["field_ut"][2] * 1e-6, "ROS magnetic field")
    elif e["sensor"] == "range":
        d = e["distance_m"]
        result = outlets["range"]["range"]
        require(math.isnan(result) if d is None else result == d, "ROS range")


def sidecar(binary, temp):
    scene = campus()
    path = temp / "probe.json"

    def run(data, reject=None):
        path.write_text(json.dumps(data), encoding="utf8")
        proc = subprocess.run([binary, "--autopilot", "sensor-stream", "480", path],
                              text=True, capture_output=True, timeout=30, cwd=ROOT)
        if reject:
            require(proc.returncode and reject in proc.stderr, proc.stderr or "Unexpected acceptance")
            return
        require(proc.returncode == 0, proc.stderr)
        rows = [json.loads(line) for line in proc.stdout.splitlines()]
        ids = set()
        cursor = SensorCursor()
        last = 0
        for row in rows:
            e = row["event"]
            require(e["sample_ms"] <= e["delivery_ms"] == row["receipt_ms"], "Bad simulation time")
            now = row.pop("host_receipt_us")
            require(now >= last and e["id"] not in ids, "Duplicate id or reversed wall clock")
            ids.add(e["id"])
            last = now
            require(cursor.accept(row) and not cursor.accept(row), "ROS acquisition cursor")
            require(simulation_time_us(row) == row["receipt_ms"] * 1000, "ROS receipt clock")
            check_bridge(row)
        return rows

    results = {}
    for zone, point in [("sky", [437.76407, 99.96612, 1.79]), ("hall", [404.33161, 115.38783, 1.79])]:
        data = model(scene, point, "faulted", 42)
        trace = run(data)
        wire = loopback(binary, path, zone)
        require(trace == run(data), "Replay mismatch")
        require(trace != run(model(scene, point, "faulted", 43)), "Seed ignored")
        events = [r["event"] for r in trace]
        counts = Counter(e["sensor"] for e in events)
        require(counts == dict(imu=120, mag=24, baro=12, range=10, gnss=4), f"Wrong rates {counts}")
        gps = [e for e in events if e["sensor"] == "gnss"]
        require(all((e["fix"] is None) == (zone == "hall") for e in gps), "GNSS availability")
        ranges = [e for e in events if e["sensor"] == "range"]
        require([e["sample_ms"] for e in ranges] == [40 * i for i in range(1, 12) if i != 10], "Range gap")
        results[zone] = dict(counts=dict(counts), firstRangeM=ranges[0]["distance_m"], firstGps=gps[0], loopback=wire)
    data = model(scene, [404.33161, 115.38783, 1.79], "ideal", 42)
    ideal = run(data)
    require(all(r["event"]["fix"] is not None for r in ideal if r["event"]["sensor"] == "gnss"), "Ideal hall")
    calibrated = run(model(scene, [437.76407, 99.96612, 15.], "calibrated", 42))
    returns = [e["event"]["distance_m"] for e in calibrated if e["event"]["sensor"] == "range"]
    require(len(returns) == 11 and all(d is None for d in returns), "Above maximum range")
    for suite, err in [({"mode": "typo", "seed": 0}, "unknown variant"),
                       ({"mode": "ideal", "seed": -1}, "invalid value"),
                       ({"mode": "ideal", "seed": 0, "bias": 1}, "unknown field")]:
        run(dict(data, sensorSuite=suite), err)
    run(dict(data, twinWorldId="warehouse"), "Alamein ENU")
    run(dict(data, sensorSuite=None), "invalid type")
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT.parent / "sensor-run")
    parser.add_argument("--model", type=Path, help="Write a new Alamein courtyard probe model")
    args = parser.parse_args()
    if args.model:
        with args.model.open("x", encoding="utf8") as fp:
            json.dump(model(campus(), [437.76407, 99.96612, 1.79], "faulted", 42), fp)
        return
    binary = ENGINE / "target/app" / EXE
    if not binary.is_file():
        raise FileNotFoundError("Run npm run engine:build first")
    with tempfile.TemporaryDirectory(prefix="blaze-p05-") as tmp:
        workspace = prepare(Path(tmp), PASSES, substep=True)
        tables = measure(workspace)
        require(tables == measure(workspace), "Non-reproducible traces")
        report = sidecar(binary, Path(tmp))
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    for tag, rows in tables.items():
        with (out / f"P05-{tag.lower()}.csv").open("w", newline="", encoding="utf8") as fp:
            writer = csv.DictWriter(fp, fieldnames=SCHEMAS[tag][0].split(), lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
    (out / "P05-sidecar.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")
    plot(tables, out)
    print(f"{sum(map(len, tables.values()))} rows replayed, 8 sidecar runs, 2 TCP probes, 5 malformed or incompatible profiles rejected")


if __name__ == "__main__":
    main()
