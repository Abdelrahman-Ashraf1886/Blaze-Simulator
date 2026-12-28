"""Replay the pinned NeuroBEM test split through engine-core's physical rotors."""

import argparse
from copy import deepcopy
import json
import math
from pathlib import Path
import struct
import time
from zipfile import ZipFile

import neurobem as nb
from s03_output import BINARY, EVIDENCE, chart, csv_rows, dump, engine

RECORD = struct.Struct("<10d")
RESULT = struct.Struct("<2d")
DT = 0.0025
OPTIONAL_COEFFICIENTS = {"advanceRatio", "rotorDragNsPerMRad"}
SWITCHES = {
    "advanceRatio": "APC 10x4.7 curve transfer and the installed pitch ratio are unverified",
    "dynamicInflow": "Blade solidity, lift slope, density and installed hub locations are unavailable",
    "descent": "Blade solidity, lift slope, density and installed hub locations are unavailable",
    "rotorDragNsPerMRad": "No drag coefficient for the installed rotor",
    "coaxial": "No stacked rotor pairs on the research quad",
    "interaction": "Installed hub positions are unavailable; this changes power, not thrust at measured speed",
    "ground": "Per-sample rotor clearance above registered surfaces is unavailable",
    "wall": "Registered wall and hub clearances are unavailable",
    "ceiling": "Registered ceiling and hub clearances are unavailable",
    "campusWind": "Indoor replay uses zero wind; no local wind measurements",
    "voltage": "Fixed measured speed conditions on the electrical response",
    "esc": "Fixed measured speed conditions on ESC delay and slew",
    "winding": "Fixed measured speed conditions on the motor winding response",
}


def read_evidence():
    baselines = {}
    for key, file in (("quadratic", "neurobem.json"), ("causal history", "neurobem-history.json")):
        data = json.loads((EVIDENCE / file).read_bytes())
        if (data["testset_txt_sha256"] != nb.TESTSET_SHA256
                or data["processed_data_zip_sha256"] != nb.ARCHIVE_SHA256):
            raise ValueError(f"Frozen baseline hashes changed in {file}")
        baselines[key] = {item["segment"]: item for item in data["evaluation"]["per_flight"]}
    return baselines


def calibration_envelope(archive, keys):
    # Independent marginal bounds in predictor units. The frozen baseline
    # already uses this same shaft window (pooled across all four rotors).
    low, high = [math.inf] * 7, [-math.inf] * 7
    for key in keys:
        for row in nb.read_segment(archive, key):
            values = [min(row[20:24]), *row[14:17], *row[4:7]]
            maxima = [max(row[20:24]), *row[14:17], *row[4:7]]
            for i in range(7):
                low[i] = min(low[i], values[i])
                high[i] = max(high[i], maxima[i])
    return low, high


def variants(configuration, kt):
    config = dict(configuration or {})
    source = config.pop("source", None)
    aero = config.get("aero") or {}
    if config and (not isinstance(source, str) or not source.strip()):
        raise ValueError("A rotor configuration needs a source")
    active = {key for key in SWITCHES if aero.get(key)}
    active.update(key for key in OPTIONAL_COEFFICIENTS if aero.get(key) is not None)
    if active:
        density = config.get("air_density_kg_m3")
        if type(density) not in (int, float) or not math.isfinite(density) or density <= 0:
            raise ValueError("Aerodynamic replay needs a positive sourced air density")
    if active & {"wall", "ceiling", "coaxial"}:
        raise ValueError("The NeuroBEM free-flight geometry cannot support wall, ceiling or coaxial ablations")
    plain = dict(config, kt_over_mass=kt, aero=None)
    models = {"physical plain": plain}
    if active:
        models["physical all configured"] = dict(config, kt_over_mass=kt)
        for key in sorted(active):
            ablated = deepcopy(models["physical all configured"])
            if key in OPTIONAL_COEFFICIENTS:
                del ablated["aero"][key]
            else:
                ablated["aero"][key] = False
            models[f"minus {key}"] = ablated
    return models, {k: ("evaluated" if k in active else reason) for k, reason in SWITCHES.items()}, source


def physical(binary, config, records):
    data = engine(binary, "replay", payload=json.dumps(config).encode() + b"\n" + records)
    duration = json.loads(data.stderr)
    rows = list(RESULT.iter_unpack(data.stdout))
    if len(rows) != len(records) // RECORD.size or any(out not in (0, 1) for _, out in rows):
        raise ValueError("Unexpected physical replay sample count or range marker")
    return rows, duration["runtimeNs"], duration["ranges"]


def score(segment, model, predicted, target, runtime, out_count, engine_count=0, ranges=None):
    row = nb.score(segment, zip(predicted, target, strict=True), 1.0)
    return dict(model=model, **row, outside_range_samples=out_count, outside_engine_samples=engine_count,
                ns_per_sample=runtime / len(target), excursions=ranges or [])


def check_baseline(row, saved):
    for field in ("samples", "rmse_g", "bias_g", "within_diagnostic_limits"):
        if not math.isclose(row[field], saved[field], rel_tol=0, abs_tol=1e-8):
            raise ValueError(f"Frozen {row['model']} mismatch for {row['segment']} ({field})")
    if "outside_fit_ranges" in saved and row["outside_range_samples"] != saved["outside_fit_ranges"]:
        raise ValueError(f"Frozen causal range mismatch for {row['segment']}")


def evaluate(archive, testset, binary, history_binary, configuration=None, saved=None):
    train, tests = nb.split(archive.namelist(), testset)
    if saved is not None and (len(tests) != 13 or any(set(groups) != set(tests) for groups in saved.values())):
        raise ValueError("Expected the same 13 pinned holdouts as both P08 baselines")
    fit = nb.fit(archive, train)
    low, high = calibration_envelope(archive, train)
    models, effect_status, source = variants(configuration, fit["kT_over_mass"])
    results = []
    for key in tests:
        data = nb.read_segment(archive, key)
        if any(abs(b[0] - a[0] - DT) > 1e-9 for a, b in zip(data, data[1:])):
            raise ValueError(f"Expected a contiguous 400 Hz segment: {key}")
        target = [r[13] for r in data]
        inputs = [(*r[20:24], *r[14:17], *r[4:7]) for r in data]
        records = b"".join(RECORD.pack(*r) for r in inputs)
        outside = [min(r[:4]) < low[0] or max(r[:4]) > high[0] or
                   any(not lo <= x <= hi for x, lo, hi in zip(r[4:], low[1:], high[1:]))
                   for r in inputs]
        start = time.perf_counter_ns()
        quadratic = [fit["kT_over_mass"] * sum(w * w for w in r[:4]) for r in inputs]
        duration = time.perf_counter_ns() - start
        shaft_out = sum(min(r[:4]) < low[0] or max(r[:4]) > high[0] for r in inputs)
        results.append(score(key, "quadratic", quadratic, target, duration, shaft_out))
        start = time.perf_counter_ns()
        history = engine(history_binary, "--history", payload=records)
        duration = time.perf_counter_ns() - start
        history_rows = list(RESULT.iter_unpack(history.stdout))
        results.append(score(key, "causal history", [p for p, _ in history_rows], target,
                             duration, sum(flag == 0 for _, flag in history_rows)))
        if saved is not None:
            for row in results[-2:]:
                check_baseline(row, saved[row["model"]][key])
        for name, config in models.items():
            output, duration, ranges = physical(binary, config, records)
            engine_out = [bool(flag) for _, flag in output]
            mask = ([min(r[:4]) < low[0] or max(r[:4]) > high[0] for r in inputs]
                    if name == "physical plain" else outside)
            results.append(score(key, name, [p for p, _ in output], target, duration,
                                 sum(a or b for a, b in zip(mask, engine_out, strict=True)),
                                 sum(engine_out), ranges))
        for row in results[-len(models):]:
            references = {r["model"]: r for r in results if r["segment"] == key and r["model"] in ("quadratic", "causal history")}
            for field in ("rmse_g", "bias_g"):
                row[f"delta_{field}_quadratic"] = row[field] - references["quadratic"][field]
                row[f"delta_{field}_history"] = row[field] - references["causal history"][field]

    summary = {}
    for name in ("quadratic", "causal history", *models):
        rows = [r for r in results if r["model"] == name]
        summary[name] = dict(rmse_g=nb.bootstrap([r["rmse_g"] for r in rows]),
                             bias_g=nb.bootstrap([r["bias_g"] for r in rows]),
                             passing=sum(r["within_diagnostic_limits"] for r in rows),
                             flights=len(rows), outside_range_samples=sum(r["outside_range_samples"] for r in rows))
    return dict(calibration=fit, physical_input_envelope=dict(min=low, max=high,
                order=["shaft rad/s", "vx m/s", "vy m/s", "vz m/s", "p rad/s", "q rad/s", "r rad/s"]),
                configuration_source=source, configuration=configuration, effect_status=effect_status,
                rmse_limit_g=nb.RMS_LIMIT, abs_bias_limit_g=nb.BIAS_LIMIT, per_flight=results, summary=summary,
                runtime="Quadratic Python loop, history Rust process including IPC, physical Rust predictor only")


def run(archive, testset, binary, history_binary, out, configuration=None, *, synthetic_hashes=None):
    hashes = synthetic_hashes or (nb.ARCHIVE_SHA256, nb.TESTSET_SHA256)
    nb.verify(archive, hashes[0])
    nb.verify(testset, hashes[1])
    with ZipFile(archive) as data:
        metrics = evaluate(data, testset.read_text(encoding="ascii").splitlines(), binary, history_binary,
                           configuration, None if synthetic_hashes else read_evidence())
    metrics.update(status="synthetic mechanics check" if synthetic_hashes else "diagnostic",
                   processed_data_zip_sha256=hashes[0], testset_txt_sha256=hashes[1])
    out.mkdir(parents=True, exist_ok=True)
    dump(out / "neurobem.json", metrics)
    rows = metrics["per_flight"]
    columns = dict.fromkeys(key for row in rows for key in row)
    csv_rows(out / "neurobem.csv", [{key: row.get(key) for key in columns} for row in rows])
    names = list(dict.fromkeys(row["segment"] for row in rows))
    chart(out / "neurobem.svg", "S03 " + metrics["status"] + " NeuroBEM comparison",
          "Pinned test segment number (see CSV)",
          [(label, {model: [(names.index(r["segment"]) + 1, r[metric]) for r in rows if r["model"] == model]
                    for model in metrics["summary"]})
           for metric, label in (("rmse_g", "Body-Z specific force RMSE (g)"), ("bias_g", "Signed body-Z bias (g)"))],
          dict((i + 1, str(i + 1)) for i in range(len(names))))
    return metrics


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--testset", type=Path, required=True)
    parser.add_argument("--binary", type=Path, default=BINARY)
    parser.add_argument("--history-binary", type=Path, default=BINARY.with_name("p08_force" + BINARY.suffix))
    parser.add_argument("--configuration", type=Path, help="Sourced physical rotor settings as JSON")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if not args.archive.is_file() or not args.testset.is_file():
        parser.exit(1, "blocked: data not present (processed_data.zip and testset.txt required)\n")
    inputs = {path.resolve() for path in (args.archive, args.testset, args.configuration) if path}
    if any((args.out / name).resolve() in inputs
           for name in ("neurobem.json", "neurobem.csv", "neurobem.svg")):
        parser.error("Choose an output directory that leaves inputs intact")
    configuration = json.loads(args.configuration.read_bytes()) if args.configuration else None
    run(args.archive, args.testset, args.binary, args.history_binary, args.out, configuration)


if __name__ == "__main__":
    main()
