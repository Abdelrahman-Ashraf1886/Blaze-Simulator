"""Score a preregistered pair of logs on a common event clock. See sim-to-real.md."""
import argparse
import csv
import hashlib
import json
from pathlib import Path

import numpy as np

import p08_metrics as metrics


RATES = ["roll_radps", "pitch_radps", "yaw_radps"]
RPM = [f"rpm{i}" for i in range(1, 5)]
POWER = ["current_a", "voltage_v"]
COLUMNS = {
    "hover": ["command"],
    "motor": ["rpm"],
    "rates": [*RATES, "heading_rad"],
    "power": POWER,
    "trajectory": ["x_m", "y_m", "z_m", "vx_mps", "vy_mps", "vz_mps", "heading_rad"],
    "replay": [*RPM, *RATES, *POWER],
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_plan(plan):
    kind = plan["test"]
    require(kind in COLUMNS, "Unknown test")
    labels = ["vehicle", "firmware", "conditions", "uncertainty", "event", "validation_session"]
    require(all(isinstance(plan[k], str) and plan[k].strip() for k in labels), "Missing study metadata")
    calibration = plan["calibration_sessions"]
    require(isinstance(calibration, list) and calibration and
            all(isinstance(s, str) and s.strip() for s in calibration), "List calibration sessions")
    ids = [s.strip().casefold() for s in [*calibration, plan["validation_session"]]]
    require(len(ids) == len(set(ids)), "Repeated session or calibration leakage")
    require(plan["reference_frame"] in ("ENU/FLU", "NED/FRD"), "Unknown axes")
    def positive(name):
        return type(plan[name]) in (float, int) and plan[name] > 0

    require(positive("max_gap_s"), "Invalid gap limit")
    start, end = plan["window_s"]
    require(0 <= start < end, "Invalid time window")
    # These are event pairs in seconds from the two clocks, independent of signal values.
    (r0, s0), (r1, s1) = plan["clock_pairs_s"]
    require(all(type(v) in (float, int) for v in (r0, s0, r1, s1, start, end)), "Invalid clock")
    require(r1 > r0 and s0 <= start < end <= s1, "Events must bracket the entire window")
    if kind == "trajectory":
        require(plan["position_source"] in ("ekf", "independent"), "Unknown position source")
        require(plan["reference_point"] == "centre_of_mass", "Correct the sensor lever arm first")
        require(positive("position_limit_m"), "Specify a positive mission threshold before scoring")
        if plan["position_source"] == "independent":
            require(positive("accuracy_m"), "Missing independent reference accuracy")
    if kind in ("rates", "hover", "trajectory"):
        require(plan["matched_controls"] is True, "Match targets and controller settings first")
    if kind == "hover":
        require(plan["matched_load_voltage"] is True, "Match payload and voltage first")
    # Reject NaN and Infinity, including in metadata.
    json.dumps(plan, allow_nan=False)


def read_csv(path, columns, frame):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        rows = csv.reader(stream, strict=True)
        fields = next(rows, [])
        clock, = [c for c in fields if c in ("time_s", "time_ms")]
        require(len(fields) == len(set(fields)), "Duplicate columns")
        indices = [fields.index(c) for c in [clock, *columns]]
        values = []
        for row in rows:
            require(len(row) == len(fields), f"Malformed row in {path}")
            values.append([float(row[i]) for i in indices])
    data = np.array(values)
    require(len(data) >= 2 and np.isfinite(data).all(), f"Missing or nonfinite samples in {path}")
    time = data[:, 0] / (1000 if clock == "time_ms" else 1)
    require(np.all(np.diff(time) > 0), f"Clock reversed or repeated in {path}")
    values = dict(zip(columns, data[:, 1:].T, strict=True))
    if frame == "NED/FRD":
        for axes in (("x_m", "y_m", "z_m"), ("vx_mps", "vy_mps", "vz_mps")):
            x, y, z = axes
            if x in values:
                values[x], values[y], values[z] = values[y], values[x], -values[z]
        for field in ("pitch_radps", "yaw_radps"):
            if field in values:
                values[field] = -values[field]
        if "heading_rad" in values:
            values["heading_rad"] = np.pi / 2 - values["heading_rad"]
    if "heading_rad" in values:
        values["heading_rad"] = np.unwrap(values["heading_rad"])
    return time, np.column_stack([values[c] for c in columns])


def align(plan, reference, simulation):
    columns = COLUMNS[plan["test"]]
    rt, ref = read_csv(reference, columns, plan["reference_frame"])
    st, sim = read_csv(simulation, columns, "ENU/FLU")
    (r0, s0), (r1, s1) = plan["clock_pairs_s"]
    scale = (s1 - s0) / (r1 - r0)
    rt = s0 + (rt - r0) * scale
    start, end = plan["window_s"]
    gaps = {}
    for name, times in (("reference", rt), ("simulation", st)):
        require(times[0] <= start + 1e-9 and times[-1] >= end - 1e-9, f"Incomplete {name} window")
        overlap = (times[:-1] < end) & (times[1:] > start)
        gaps[name] = float(np.max(np.diff(times)[overlap]))
        require(gaps[name] <= plan["max_gap_s"] + 1e-9, f"Gap in {name} clock")
    # One grid, one event mapping, no channel-specific lag fitting. Include both boundaries.
    t = np.r_[start, rt[(rt > start + 1e-9) & (rt < end - 1e-9)], end]
    require(len(t) >= 3, "Insufficient reference coverage")
    if plan["test"] in ("power", "hover"):
        # Keep simulator pulses between measured samples for time integrals.
        t = np.union1d(t, st[(st > start) & (st < end)])

    def sample(times, matrix):
        return np.column_stack([np.interp(t, times, col) for col in matrix.T])
    return t, sample(rt, ref), sample(st, sim), dict(
        reference_drift_ppm=(1 / scale - 1) * 1e6, max_gap_s=gaps, samples=len(t))


def compare(plan, t, ref, sim):
    kind = plan["test"]
    if kind in ("hover", "motor"):
        return getattr(metrics, kind)(t, ref[:, 0], sim[:, 0])
    if kind == "rates":
        return metrics.rates(t, ref[:, :3], sim[:, :3], ref[:, 3], sim[:, 3])
    if kind == "power":
        return metrics.power(t, ref[:, 0], sim[:, 0], ref[:, 1], sim[:, 1])
    if kind == "trajectory":
        result = metrics.trajectory(t, ref[:, :3], sim[:, :3], ref[:, 3:6], sim[:, 3:6],
                                    ref[:, 6], sim[:, 6])
        if plan["position_source"] == "ekf":
            return dict(result, interpretation="agreement between estimates", passed=None)
        return dict(result, interpretation="independent position comparison",
                    passed=result["position_rmse_m"] <= plan["position_limit_m"])
    require(np.all(ref[:, :4] >= 0) and np.all(sim[:, :4] >= 0), "Negative RPM")
    return dict(rmse=dict(zip(COLUMNS["replay"], np.sqrt(np.mean((sim - ref)**2, axis=0)),
                              strict=True)))


def score(plan_path, expected, reference, simulation, out):
    raw = plan_path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == expected, "Plan changed since registration")
    plan = json.loads(raw)
    check_plan(plan)
    identities = {}
    for name, path in (("reference", reference), ("simulation", simulation)):
        with path.open("rb") as stream:
            identities[name] = hashlib.file_digest(stream, "sha256").hexdigest()
    require(len(set(identities.values())) == 2, "Identical input files")
    t, ref, sim, timing = align(plan, reference, simulation)
    report = dict(plan=plan, plan_sha256=expected, inputs_sha256=identities, timing=timing,
                  result=compare(plan, t, ref, sim), scope="Single paired window. No phase qualification.")
    encoded = json.dumps(report, allow_nan=False, indent=2)
    out.mkdir(parents=True, exist_ok=False)
    with (out / "aligned.csv").open("w", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(["time_s", *(p + c for p in ("ref_", "sim_") for c in COLUMNS[plan["test"]])])
        writer.writerows(np.column_stack([t, ref, sim]))
    (out / "metrics.json").write_text(encoded + "\n", encoding="utf-8")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", type=Path)
    parser.add_argument("digest", help="SHA-256 published before inspecting the validation flight")
    parser.add_argument("reference", type=Path)
    parser.add_argument("simulation", type=Path)
    parser.add_argument("out", type=Path, help="New output directory")
    args = parser.parse_args()
    try:
        result = score(args.plan, args.digest, args.reference, args.simulation, args.out)["result"]
    except (KeyError, TypeError, ValueError, OSError, csv.Error, OverflowError) as error:
        parser.error(str(error))
    print(json.dumps(result, allow_nan=False))
    if result.get("passed") is False:
        raise SystemExit(1)
