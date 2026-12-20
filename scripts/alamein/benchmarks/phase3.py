"""Rebuild the P03 fixed-stand evidence with the desktop contact solver."""

import argparse
import csv
from itertools import product
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile

from fit_motor import catalog
from power_plot import plot
from research_engine import ENGINE, PASSES, ROOT, cargo, environment, prepare

MODES = ("before", "after")
VOLTS = (8, 10)
DIRECTIONS = ("up", "down")
SCHEMAS = {
    "BALANCE": ("height_m restitution tick vz_mps lateral_mps spin_radps residual_radps",
                [(.12, .48, 1.92), (.2, .5, .8)]),
    "CHANNEL": ("channel part_id command rpm thrust_n roll_nm pitch_nm yaw_nm", [range(1, 5)]),
    "HOVER": ("payload_kg mass_kg duty rpm weight_n thrust_n torque_norm_nm vertical_velocity_mps voltage_v current_a",
              [(0, .25)]),
    "ESC": ("mode voltage_v tick command applied rpm thrust_n torque_nm current_a",
            [MODES, VOLTS, range(0, 401, 5)]),
    "RESPONSE": ("mode voltage_v direction t10_ms t90_ms span_ms", [MODES, VOLTS, DIRECTIONS]),
    "SWEEP": ("voltage_v direction command applied rpm thrust_n torque_nm current_a",
              [VOLTS, DIRECTIONS, [i / 10 for i in range(11)]]),
    "ENERGY": ("case tick ocv_v terminal_v current_a thrust_n charge_c soc temperature_c cutoff",
               [MODES, range(100, 10001, 100)]),
    "CUTOFF": ("case tick charge_c reason reset_ok", [("constant_load", "motor_sag")]),
    "FAULT": ("case tick channel thrust_n fx_n fy_n fz_n tx_nm ty_nm tz_nm",
              [("efficiency", "loss", "imbalance", "blade", "payload"), (99, 100, 101)]),
    "STAND": ("case tick terminal_v current_a charge_c m3_thrust_n total_thrust_n yaw_nm",
              [("healthy", "disconnect"), (500, 501, 1000)]),
}


def parse(log):
    tables = {tag: [] for tag in SCHEMAS}
    for line in log.splitlines():
        _, marker, data = line.partition("P03_")
        if not marker:
            continue
        tag, *values = data.split(",")
        fields = SCHEMAS[tag][0].split()
        row = {}
        for field, value in zip(fields, values, strict=True):
            if field in {"case", "mode", "part_id", "direction", "cutoff", "reason"}:
                row[field] = value
            else:
                number = int(value) if value.isdigit() else float(value)
                if not math.isfinite(number):
                    raise ValueError(f"Nonfinite {tag} {field}")
                row[field] = number
        tables[tag].append(row)
    for tag, rows in tables.items():
        axes = SCHEMAS[tag][1]
        expected = set(product(*axes))
        keys = {tuple(r.values())[:len(axes)] for r in rows}
        if keys != expected or len(rows) != len(expected):
            raise ValueError(f"Missing, unexpected or duplicate {tag} samples")
    # These checks distinguish the 32-pass desktop solver from a successful
    # run of the unpatched stock test harness with the same motor model.
    for r in tables["BALANCE"]:
        incoming = (r["tick"] - 1) * .001 * 9.80665
        if (abs(r["vz_mps"] - r["restitution"] * incoming) > 1e-8 or
                max(r["lateral_mps"], r["spin_radps"], r["residual_radps"]) > 1e-8):
            raise ValueError(f"Coupled restitution mismatch {r}")
    return tables


def run(out):
    subprocess.run([sys.executable, "-B", Path(__file__).with_name("test_fit_motor.py")],
                   check=True, cwd=ROOT)
    targets = ["quad", "esc", "energy", "faults", "power"]
    with tempfile.TemporaryDirectory(prefix="blaze-p03-") as folder:
        workspace = prepare(Path(folder), PASSES, substep=True)
        args = [item for name in targets for item in ("--test", "alamein_" + name)]
        def execute(*selection):
            cmd = cargo(workspace, "test", "-p", "engine-core", *selection,
                        "--nocapture", "--test-threads=1")
            result = subprocess.run(cmd, cwd=ROOT, env=environment(), text=True, stdout=subprocess.PIPE)
            if result.returncode:
                print(result.stdout[-1800:], file=sys.stderr)
                result.check_returncode()
            return result.stdout

        def measure():
            balance = execute("--test", "alamein_contacts", "--", "impulses::coupled_balance")
            return parse(balance + execute(*args, "--"))

        tables = measure()
        if measure() != tables:
            raise ValueError("Repeated simulator traces differ")
    out.mkdir(exist_ok=True, parents=True)
    for tag, rows in tables.items():
        with (out / f"P03-{tag.lower()}.csv").open("w", encoding="utf8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=rows[0], lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
    (out / "P03-fit.json").write_text(json.dumps(catalog(), allow_nan=False, indent=2,
                                                ensure_ascii=False) + "\n", encoding="utf8")
    plot(tables, out)
    print(f"{sum(map(len, tables.values()))} matched measurements per run in {out}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ENGINE / "target/p03/results")
    run(parser.parse_args().out.resolve())
