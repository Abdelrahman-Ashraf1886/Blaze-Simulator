"""S03 physical rotor ablation and range screens."""

import argparse
import json
import math
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "alamein/benchmarks"))
from s03_output import BINARY, S03, chart, csv_rows, dump, engine

# Point sweeps use proximity/flow ranges already documented by the models.
# Per-case rate comparisons use the same conditions at all three rates.
STUDIES = {
    "dynamicInflow": ("time (s)", [], [], 0),
    "voltage": ("time (s)", [], [], 0),
    "esc": ("time (s)", [], [], 0),
    "coaxial": ("time (s)", [], [], 0),
    "interaction": ("time (s)", [], [], 0),
    "descent": ("axial speed / hover inflow", [i / 20 for i in range(-50, 1)], [-2, 0], -1),
    "crosswind": ("crosswind speed / hover inflow", [i / 20 for i in range(41)], [1], 1),
    "advanceRatio": ("advance ratio (dimensionless)", [i / 100 for i in range(81)], [0, 0.782], 0.4),
    "ground": ("ground clearance (rotor radii)", [i / 20 for i in range(5, 61)], [0.5], 1),
    "wall": ("wall clearance (rotor radii)", [i / 20 for i in range(15, 101)], [1.2, 4], 2.5),
    "ceiling": ("ceiling clearance (rotor radii)", [i / 20 for i in range(4, 61)], [0.25, 10], 1),
}
METRICS = (
    ("force_x_n", "Lateral rotor force (N)"), ("force_z_n", "Axial rotor force (N)"),
    ("shaft_power_w", "Total aerodynamic shaft power (W)"),
)
COLUMNS = ("time_s", *(name for name, _ in METRICS), "min_thrust_n", "min_shaft_power_w", "outside_range")


def probe(binary, effect, on, hz, point, ticks):
    data = json.loads(engine(binary, "screen", effect, str(on).lower(), hz, point, ticks).stdout)
    data["rows"] = [dict(zip(COLUMNS, row, strict=True)) for row in data["rows"]]
    return data


def rows(probe_result, mode, hz, point):
    for row in probe_result["rows"]:
        yield dict(mode=mode, rate_hz=hz, point=point, **row)


def rate_error(test, reference, ratio, scales):
    metrics = {}
    for name, _ in METRICS:
        pairs = [(a[name], b[name]) for a, b in zip(test, reference[::ratio], strict=True)]
        metrics[name] = (max(abs(a - b) for a, b in pairs) / scales[name]
                         if all(a is not None and b is not None for a, b in pairs) else None)
    return metrics


def study(binary, out, effect, protocol):
    xlabel, points, boundaries, fixed = STUDIES[effect]
    rates, ref = protocol["rates_hz"], protocol["reference_hz"]
    comparison = {hz: {mode: probe(binary, effect, on, hz, fixed, round(hz * protocol["duration_s"]))
                       for mode, on in (("plain", False), ("effect on", True))} for hz in rates}
    scale = {key: max(1.0, max(abs(row[key]) for row in comparison[ref]["plain"]["rows"] if row[key] is not None))
             for key, _ in METRICS}
    sensitivity = {hz: {mode: rate_error(data["rows"], comparison[ref][mode]["rows"], ref // hz, scale)
                        for mode, data in pair.items()} for hz, pair in comparison.items()}
    delta = protocol["continuity_probe_delta_radii"]
    near = sorted({round(b + sign * delta, 9) for b in boundaries for sign in (-1, 1)})
    samples = {point: {mode: probe(binary, effect, on, ref, point, 1)
                       for mode, on in (("plain", False), ("effect on", True))}
               for point in sorted(set(points + near))}
    all_rows = [row for hz, pair in comparison.items() for mode, result in pair.items()
                for row in rows(result, mode, hz, fixed)]
    sweep = [row for point, pair in samples.items() for mode, result in pair.items()
             for row in rows(result, mode, ref, point)]
    point_axis = xlabel if points else "fixed fixture"
    csv_rows(out / f"{effect}.csv", [dict(study="rate", point_axis=point_axis, **r) for r in all_rows]
             + [dict(study="operating point", point_axis=point_axis, **r) for r in sweep])

    jumps = {}
    for boundary in boundaries:
        lo, hi = [samples[round(boundary + sign * delta, 9)]["effect on"]["rows"][0] for sign in (-1, 1)]
        jumps[boundary] = rate_error([lo], [hi], 1, scale)
    finite = all(row[key] is not None and math.isfinite(row[key])
                 for row in all_rows + sweep for key in COLUMNS[1:-1])
    nonnegative = finite and all(r["min_thrust_n"] >= protocol["minimum_thrust_n"]
                                 and r["min_shaft_power_w"] >= protocol["minimum_shaft_power_w"]
                                 for r in all_rows + sweep)
    converges = all(x is not None and x <= protocol["max_relative_rate_error"]
                    for pair in sensitivity.values() for metrics in pair.values() for x in metrics.values())
    continuous = all(x is not None and x <= protocol["max_relative_continuity_jump"]
                     for metrics in jumps.values() for x in metrics.values())
    effect_delta = {
        key: max((abs(a[key] - b[key]) for a, b in zip(comparison[ref]["effect on"]["rows"],
                     comparison[ref]["plain"]["rows"], strict=True)
                  if a[key] is not None and b[key] is not None), default=None)
        for key, _ in METRICS
    }
    outside_points = [p for p, pair in samples.items() if pair["effect on"]["rows"][0]["outside_range"]]
    outside_runs = {hz: sum(r["outside_range"] for r in pair["effect on"]["rows"]) for hz, pair in comparison.items()}
    # The ground source reports adverse effect above V/v_h about one at
    # Z/R=0.88. The engine has no general crosswind validity boundary.
    adverse_unmodelled = effect == "crosswind" and any(p > 1 for p in points)
    passed = finite and nonnegative and converges and continuous
    status = ("fail" if not passed else "outside its valid range"
              if outside_points or any(outside_runs.values()) or adverse_unmodelled else "pass")
    selected = sweep if sweep else [row for row in all_rows if row["rate_hz"] == ref]
    x = "point" if sweep else "time_s"
    chart(out / f"{effect}.svg", f"S03 {effect}", xlabel,
          [(label, {mode: [(r[x], r[key]) for r in selected if r["mode"] == mode]
                    for mode in ("plain", "effect on")}) for key, label in METRICS])
    return dict(status=status, operating_point_axis=point_axis, finite=finite, nonnegative_thrust_and_power=nonnegative,
                max_absolute_delta_vs_plain=effect_delta,
                matched_rate_error_fraction=sensitivity, boundary_jump_fraction=jumps,
                normalization=dict(force_x_n=scale["force_x_n"], force_z_n=scale["force_z_n"],
                                   shaft_power_w=scale["shaft_power_w"]),
                outside_points=outside_points, outside_steps=outside_runs,
                range_extents={p: pair["effect on"]["ranges"] for p, pair in samples.items()
                               if pair["effect on"]["ranges"]},
                rate_ranges={hz: pair["effect on"]["ranges"] for hz, pair in comparison.items()},
                missing_adverse_ground_effect=adverse_unmodelled,
                ns_per_step={hz: {mode: data["nsPerStep"] for mode, data in pair.items()}
                             for hz, pair in comparison.items()},
                hover_inflow_m_s=comparison[ref]["effect on"]["hoverInflowMps"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=BINARY)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    protocol = json.loads((S03 / "protocol.json").read_bytes())["screen"]
    findings = {effect: study(args.binary, args.out, effect, protocol) for effect in STUDIES}
    dump(args.out / "screen.json", dict(protocol=protocol, studies=findings,
         scope="Analytical fixture screen. Rates compare aligned samples against 2000 Hz."))
    for effect, result in findings.items():
        print(f"{effect:16s} {result['status']}")


if __name__ == "__main__":
    main()
