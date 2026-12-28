"""S03 command-to-thrust voltage transfer for the existing P08 bench pair."""

import argparse
import json
import math
from pathlib import Path
from statistics import fmean

from p08_static import CATALOG, MOTOR_ID, N_PER_GF, RAD_PER_SEC, ROOT, _points, analyze
from s03_output import BINARY, EVIDENCE, chart, csv_rows, dump, engine


def evaluate(binary):
    original = analyze()
    published = json.loads((EVIDENCE / "static.json").read_bytes())
    if original["thrust_table_sha256"] != published["thrust_table_sha256"]:
        raise ValueError("The P08 bench table changed")
    motor, = (c for c in json.loads((ROOT / CATALOG).read_bytes())["components"] if c["id"] == MOTOR_ID)
    specs = motor["specs"]
    kv = specs["kv"]["value"] * RAD_PER_SEC
    resistance = specs["internalResistance"]["value"] / 1000
    idle = specs["noLoadCurrent"]["value"]
    train = _points(specs["thrustTable"], 11.1)
    tests = _points(specs["thrustTable"], 14.8)
    duty_map, torque = [], []
    for row in train:
        omega = row["rpm"] * RAD_PER_SEC
        emf = omega / kv
        # Invert P03 ideal-averaging ESC. Current in the bench table is supply current.
        duty = (emf + math.sqrt(emf**2 + 4 * row["voltage"] * resistance * row["current"])) / (2 * row["voltage"])
        if not 0 < duty <= 1:
            raise ValueError("Inferred duty is outside the hardware command range")
        duty_map.append([row["throttle"] / 100, duty])
        torque.append((omega**2, (row["current"] / duty - idle) / kv))
    kq = math.fsum(x * y for x, y in torque) / math.fsum(x * x for x, _ in torque)
    config = dict(kt=original["kT_N_s2"], kq=kq, kv=kv, resistance=resistance, noLoad=idle, dutyMap=duty_map,
                  rows=[[supply, r["throttle"] / 100, r["rpm"] * RAD_PER_SEC]
                        for sweep, supply in ((train, 11.1), (tests, 14.8), (tests, 11.1)) for r in sweep])
    model_rows = [json.loads(row) for row in engine(binary, "voltage", payload=json.dumps(config).encode()).stdout.splitlines()]
    points = []
    labels = ["calibration 11.1 V", "transfer 14.8 V", "transfer with supply held at 11.1 V"]
    for label, measured, predictions in zip(labels, [train, tests, tests],
            [model_rows[:len(train)], model_rows[len(train):len(train) + len(tests)], model_rows[len(train) + len(tests):]], strict=True):
        for r, (pred_rps, pred_n, conditioned) in zip(measured, predictions, strict=True):
            measured_n = r["thrust"] * N_PER_GF
            points.append(dict(case=label, throttle_pct=r["throttle"], measured_rpm=r["rpm"],
                               model_rpm=pred_rps / RAD_PER_SEC, measured_n=measured_n, model_n=pred_n,
                               measured_rpm_model_n=conditioned, error_n=pred_n - measured_n,
                               error_pct=100 * (pred_n / measured_n - 1),
                               measured_rpm_error_pct=100 * (conditioned / measured_n - 1)))
    summaries = {}
    for label in labels:
        block = [p for p in points if p["case"] == label]
        summaries[label] = dict(rmse_n=math.sqrt(fmean(p["error_n"]**2 for p in block)),
                                mean_signed_error_n=fmean(p["error_n"] for p in block),
                                max_positive_pct=max(p["error_pct"] for p in block),
                                max_abs_pct=max(abs(p["error_pct"]) for p in block))
    return dict(scope="Manufacturer table transfer. Supply voltage from table, no added pack loss.", points=points,
                calibration=original["fit"], source_sha256=original["thrust_table_sha256"],
                calibration_model_parameters={k: v for k, v in config.items() if k != "rows"},
                summary=summaries, published_measured_rpm_baseline=published["transfer"],
                outside_fit_voltage_v=3.7,
                measured_rpm_transfer_rmse_n=math.sqrt(fmean(
                    (p["measured_rpm_model_n"] - p["measured_n"])**2 for p in points if p["case"] == labels[1])))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=BINARY)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    results = evaluate(args.binary)
    args.out.mkdir(parents=True, exist_ok=True)
    dump(args.out / "voltage-transfer.json", results)
    csv_rows(args.out / "voltage-transfer.csv", results["points"])
    transfer = [p for p in results["points"] if p["case"] == "transfer 14.8 V"]
    held = [p for p in results["points"] if p["case"] == "transfer with supply held at 11.1 V"]
    chart(args.out / "voltage-transfer.svg", "S03 MN3110 transfer from 11.1 V to 14.8 V", "Command (%)",
          [("Thrust (N)", {label: [(r["throttle_pct"], r[key]) for r in points]
                          for label, points, key in (
                              ("manufacturer", transfer, "measured_n"), ("electrical model", transfer, "model_n"),
                              ("measured RPM baseline", transfer, "measured_rpm_model_n"),
                              ("held supply", held, "model_n"))}),
           ("Signed error (%)", {label: [(r["throttle_pct"], r[key]) for r in points]
                                for label, points, key in (
                                    ("electrical model", transfer, "error_pct"),
                                    ("measured RPM baseline", transfer, "measured_rpm_error_pct"),
                                    ("held supply", held, "error_pct"))})])


if __name__ == "__main__":
    main()
