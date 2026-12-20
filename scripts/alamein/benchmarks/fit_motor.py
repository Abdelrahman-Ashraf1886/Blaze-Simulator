"""P03 static rotor fits in SI, independent of the workshop implementation.

Default inputs are the existing workshop presets' manufacturer tables. Thrust
is reported by the manufacturer. Torque is inferred using an ideal averaging
ESC and constant no-load current. Neither fit identifies the synthetic P00 quad.

For a different pair, supply --csv data.csv --source "pair and test conditions".
Use rpm,thrust_n,torque_nm with positive steady-state magnitudes from ONE pair
and condition. No input rows are copied into the summary. The script does not
change the simulator's motor definitions.
"""

import argparse
import csv
import hashlib
import io
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
CATALOG = "database/seed/components.v1.json"
MOTOR = "ed8bd3e2-a6fa-555f-acae-018e66ef83fd"
PAIRS = {
    "T-MOTO13*4.4CF": ["survey-quad-13", "light-quad-13"],
    "T-MOTOR15*5CF": ["endurance-quad-15"],
}
RAD_PER_SEC = math.tau / 60


def fit(samples):
    """Least squares through zero. RMS and maximum errors are relative fractions."""
    if any(not math.isfinite(x) or x <= 0 for row in samples for x in row):
        raise ValueError("Expected positive finite RPM, thrust and torque")
    if len({row[0] for row in samples}) < 3:
        raise ValueError("Need at least three distinct speeds")
    rpm, thrust, torque = zip(*samples, strict=True)
    x = [(r * RAD_PER_SEC) ** 2 for r in rpm]
    denominator = math.fsum(a * a for a in x)
    if not math.isfinite(denominator) or denominator == 0:
        raise ValueError("Invalid speed scale")

    def solve(y):
        k = math.fsum(a * b for a, b in zip(x, y)) / denominator
        errors = [(k * a - b) / b for a, b in zip(x, y)]
        rms = math.sqrt(math.fsum(e * e for e in errors) / len(y))
        if k <= 0 or not math.isfinite(k) or not math.isfinite(rms):
            raise ValueError("Invalid fit scale")
        return dict(k=k, rms_relative=rms, max_abs_relative=max(map(abs, errors)))

    return dict(count=len(rpm), rpm_range=[min(rpm), max(rpm)],
                kT_N_s2=solve(thrust), kQ_Nm_s2=solve(torque))


def catalog():
    raw = (ROOT / CATALOG).read_bytes()
    motor, = (c for c in json.loads(raw)["components"] if c["id"] == MOTOR)
    specs = motor["specs"]
    table = specs["thrustTable"]
    units = table["value"]["units"]
    if table["source"] != "manufacturer" or any(
        units[k] != unit for k, unit in dict(voltage="V", current="A", thrust="gf", rpm="rpm").items()
    ):
        raise ValueError("Review changed bench units or source")

    def spec(name, unit):
        item = specs[name]
        if item["unit"] != unit or not math.isfinite(item["value"]) or item["value"] <= 0:
            raise ValueError(f"Invalid motor parameter {name}")
        return item["value"]

    kv = spec("kv", "rpm/V") * RAD_PER_SEC
    resistance = spec("internalResistance", "mΩ") / 1000
    idle = spec("noLoadCurrent", "A")
    voltage = 14.8
    fits = []
    for label, presets in PAIRS.items():
        samples = []
        for row in table["value"]["rows"]:
            if row["prop"] != label or row["voltage"] != voltage:
                continue
            rpm, amps = row["rpm"], row["current"]
            emf = rpm * RAD_PER_SEC / kv
            duty = (emf + math.sqrt(emf * emf + 4 * voltage * resistance * amps)) / (2 * voltage)
            if not 0 < duty <= 1:
                raise ValueError(f"Invalid effective duty for {label}")
            torque = (amps / duty - idle) / kv
            samples.append((rpm, row["thrust"] * 9.80665e-3, torque))
        if len(samples) != 5:
            raise ValueError(f"Review changed table for {label}")
        fits.append(dict(prop=label, presets=presets, **fit(samples)))
    return dict(source=CATALOG, sha256=hashlib.sha256(raw).hexdigest(),
                reference=table["reference"], motor=motor["name"], voltage_v=voltage,
                thrust="manufacturer bench", torque="inferred from current, ideal ESC and constant I0",
                density="workshop assumes 1.225 kg/m³", fits=fits)


def imported(path, source):
    if not source or not source.strip():
        raise ValueError("Identify the pair and test conditions with --source")
    raw = path.read_bytes()
    rows = csv.reader(io.StringIO(raw.decode("utf-8-sig")), strict=True)
    if next(rows, None) != ["rpm", "thrust_n", "torque_nm"]:
        raise ValueError("Expected rpm,thrust_n,torque_nm")
    samples = [(float(r), float(t), float(q)) for r, t, q in rows]
    return dict(source=source.strip(), sha256=hashlib.sha256(raw).hexdigest(),
                thrust="user supplied", torque="user supplied", fits=[fit(samples)])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", type=Path)
    parser.add_argument("--source")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.csv is None and args.source is not None:
        parser.error("--source requires --csv")
    if args.out and args.out.resolve() in {(ROOT / CATALOG).resolve(), args.csv and args.csv.resolve()}:
        parser.error("Use a separate output file")
    try:
        result = imported(args.csv, args.source) if args.csv else catalog()
        output = json.dumps(result, indent=2, allow_nan=False, ensure_ascii=False)
    except (OSError, ValueError, OverflowError, csv.Error) as exc:
        parser.error(str(exc))
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(output + "\n", encoding="utf-8")
    else:
        print(output)


if __name__ == "__main__":
    main()
