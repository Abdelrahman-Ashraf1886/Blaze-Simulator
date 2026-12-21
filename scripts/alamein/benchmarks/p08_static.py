"""T08.2 diagnostic. Transfer a static thrust fit across two bench voltages."""

import argparse
import hashlib
import json
import math
from pathlib import Path

from fit_motor import CATALOG, RAD_PER_SEC, ROOT

MOTOR_ID = "848ce891-d434-50bd-93b7-ee012c0129f8"
PROP = "T-MOTOR12*4CF"
N_PER_GF = 9.80665e-3
UNITS = dict(voltage="V", throttle="%", current="A", thrust="gf", rpm="rpm")


def _points(table, voltage):
    rows = [r for r in table["value"]["rows"] if r["prop"] == PROP and r["voltage"] == voltage]
    if any(type(r[k]) not in (int, float) or not math.isfinite(r[k]) or r[k] <= 0 for r in rows for k in UNITS):
        raise ValueError("Invalid static measurement")
    rows.sort(key=lambda r: r["throttle"])
    if [r["throttle"] for r in rows] != [50, 65, 75, 85, 100] or len({r["rpm"] for r in rows}) != 5:
        raise ValueError(f"Review changed {voltage} V sweep")
    return rows


def analyze(path=ROOT / CATALOG):
    motor, = (c for c in json.loads(path.read_bytes())["components"] if c["id"] == MOTOR_ID)
    table = motor["specs"]["thrustTable"]
    if table["source"] != "manufacturer" or any(table["value"]["units"].get(k) != u for k, u in UNITS.items()):
        raise ValueError("Review changed bench source or units")

    # Hash just the canonical table so unrelated edits and CRLF do not change the evidence.
    canonical = json.dumps(table, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    fit = _points(table, 11.1)
    speeds = [r["rpm"] for r in fit]
    # As in fit_motor, least squares through zero. The table has no torque measurements.
    x = [(rpm * RAD_PER_SEC) ** 2 for rpm in speeds]
    k = math.fsum(a * r["thrust"] * N_PER_GF for a, r in zip(x, fit)) / math.fsum(a * a for a in x)

    def sweep(rows):
        points, errors = [], []
        for r in rows:
            rpm = r["rpm"]
            measured = r["thrust"] * N_PER_GF
            predicted = k * (rpm * RAD_PER_SEC) ** 2
            error = predicted - measured
            errors.append(error)
            domain = "interpolation" if min(speeds) <= rpm <= max(speeds) else "extrapolation"
            points.append(dict(throttle_pct=r["throttle"], rpm=rpm, current_a=r["current"],
                               rpm_domain="fit speed" if rpm in speeds else domain,
                               measured_n=round(measured, 6), predicted_n=round(predicted, 6),
                               error_n=round(error, 6), error_pct=round(100 * error / measured, 5)))
        return dict(voltage_v=rows[0]["voltage"], throttle_pct=[rows[0]["throttle"], rows[-1]["throttle"]],
                    rpm_range=[min(r["rpm"] for r in rows), max(r["rpm"] for r in rows)],
                    rmse_n=round(math.sqrt(math.fsum(e * e for e in errors) / len(errors)), 6),
                    max_abs_error_pct=max(abs(p["error_pct"]) for p in points), points=points)

    return dict(test="T08.2 static thrust", status="diagnostic only",
                source=CATALOG if path == ROOT / CATALOG else str(path),
                thrust_table_sha256=hashlib.sha256(canonical).hexdigest(), reference=table["reference"],
                motor_id=MOTOR_ID, motor=motor["manufacturer"] + " " + motor["name"], prop=PROP,
                model="Thrust [N] = kT * (measured RPM * 2*pi/60)^2. Errors are predicted minus measured.",
                n_per_gf=N_PER_GF, kT_N_s2=k, fit=sweep(fit), transfer=sweep(_points(table, 14.8)),
                saturation="100% is the last sampled command. Physical saturation is unknown.",
                limitations="One manufacturer table without session IDs, uncertainty or rise times. "
                            "Voltage separation alone cannot establish independent flight or bench validation.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    output = json.dumps(analyze(), indent=2, allow_nan=False)
    if args.out:
        if args.out.resolve() == (ROOT / CATALOG).resolve():
            parser.error("Use a separate output file")
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(output + "\n", encoding="utf-8")
    else:
        print(output)
