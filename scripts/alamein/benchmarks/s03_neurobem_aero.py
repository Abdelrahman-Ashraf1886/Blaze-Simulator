"""Ablate the engine's airflow effects on the 13 pinned NeuroBEM flights.

Two thrust scales are reported for every combination, fixed before scoring:
the plain model's calibration scale, and a scale refitted with that
combination's effects on, using the February 3 and 5 calibration flights only.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import tarfile
from zipfile import ZipFile

import numpy as np

import neurobem as nb
from s03_output import BINARY, S03, chart, csv_rows, dump, engine

PREDICTIONS_SHA256 = "831017016064f00cfa7668ad24788944e3dc23705d8b5840717ca86c87f3a093"
EFFECTS = {"advance ratio": "advanceRatio", "dynamic inflow": "dynamicInflow", "descent": "descent"}
AUTHORS = "authors' BEM+NN"
FORWARD = "all and forward flight"


def combinations(configuration):
    base = {k: v for k, v in configuration.items() if k != "source"}
    keep = {"plain": set(), "all": set(EFFECTS)}
    keep |= {f"{name} only": {name} for name in EFFECTS}
    keep |= {f"all minus {name}": set(EFFECTS) - {name} for name in EFFECTS}
    out = {}
    for label, on in keep.items():
        config = deepcopy(base)
        for name, key in EFFECTS.items():
            if name not in on:
                config["aero"].pop(key)
        out[label] = config
    return out


def with_forward_flight(models):
    """Three rows: the plain model, the three effects, and those with forward-flight lift."""
    on = deepcopy(models["all"])
    on["aero"]["forwardFlight"] = True
    return {"plain": models["plain"], "all": models["all"], FORWARD: on}


def load(archive, key):
    rows = np.array(nb.read_segment(archive, key))
    records = np.hstack([rows[:, 20:24], rows[:, 14:17], rows[:, 4:7]]).astype("<f8").tobytes()
    return dict(target=rows[:, 13], x=(rows[:, 20:24] ** 2).sum(1), records=records,
                time=rows[:, 0], speed=float(np.linalg.norm(rows[:, 14:17], axis=1).max()))


def replay(binary, config, scale, segment):
    payload = json.dumps(dict(config, kt_over_mass=scale)).encode() + b"\n" + segment["records"]
    data = np.frombuffer(engine(binary, "replay", payload=payload).stdout, "<f8").reshape(-1, 2)
    if len(data) != len(segment["target"]):
        raise ValueError("Unexpected replay sample count")
    return data[:, 0], int(data[:, 1].sum())


def refit(pool, binary, config, start, segments, steps=4, tolerance=1e-7):
    """Gauss-Newton on the single thrust scale, from the plain fit."""
    scale = start
    for _ in range(steps):
        step = scale * 1e-3
        a = list(pool.map(lambda s: replay(binary, config, scale, s)[0], segments))
        b = list(pool.map(lambda s: replay(binary, config, scale + step, s)[0], segments))
        slopes = [(q - p) / step for p, q in zip(a, b)]
        change = (sum(g @ (s["target"] - p) for g, p, s in zip(slopes, a, segments))
                  / sum(g @ g for g in slopes))
        scale += change
        if abs(change) < tolerance * scale:
            return float(scale)
    raise ValueError("The thrust scale did not converge")


def score(key, model, fit, predicted, target, outside):
    error = (predicted - target) / nb.G0
    rmse, bias = float(np.sqrt(np.mean(error ** 2))), float(error.mean())
    return dict(segment=key, model=model, scale=fit, samples=len(error), rmse_g=rmse, bias_g=bias,
                within_diagnostic_limits=rmse <= nb.RMS_LIMIT and abs(bias) <= nb.BIAS_LIMIT,
                outside_engine_samples=outside)


def authors(path, segments, mass):
    """Published hybrid physics and network prediction. The network saw the training flights."""
    rows = []
    with tarfile.open(path, "r|xz") as files:
        for member in files:
            key = Path(member.name).stem.removeprefix("bem+nn_")
            if not member.isreg() or key not in segments:
                continue
            data = np.loadtxt(files.extractfile(member), delimiter=",")
            s = segments[key]
            if len(data) != len(s["time"]) or np.abs(data[:, 13] - s["target"]).max() > 1e-5:
                raise ValueError(f"Prediction rows do not match {key}")
            rows.append(score(key, AUTHORS, "published", data[:, 31] / mass, s["target"], 0))
    if len(rows) != len(segments):
        raise ValueError("Missing published predictions")
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--testset", type=Path, required=True)
    parser.add_argument("--predictions", type=Path)
    parser.add_argument("--configuration", type=Path, default=S03 / "neurobem-aero.json")
    parser.add_argument("--binary", type=Path, default=BINARY)
    parser.add_argument("--forward-flight", action="store_true",
                        help="Compare forward-flight lift. Needs an engine that has it.")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    nb.verify(args.archive, nb.ARCHIVE_SHA256)
    nb.verify(args.testset, nb.TESTSET_SHA256)
    if args.predictions:
        nb.verify(args.predictions, PREDICTIONS_SHA256)
    raw = args.configuration.read_bytes()
    configuration = json.loads(raw)
    models = combinations(configuration)
    # Forward flight needs more steps. Its limits were agreed before scoring.
    limits = dict(steps=12, tolerance=1e-6) if args.forward_flight else {}
    if args.forward_flight:
        models = with_forward_flight(models)
    with ZipFile(args.archive) as archive:
        train, tests = nb.split(archive.namelist(), args.testset.read_text(encoding="ascii").splitlines())
        calibration = [load(archive, key) for key in train]
        held_out = {key: load(archive, key) for key in tests}
    plain = float(sum(s["x"] @ s["target"] for s in calibration) / sum(s["x"] @ s["x"] for s in calibration))
    rows, scales, fits = [], {}, {}
    with ThreadPoolExecutor(4) as pool:
        for label, config in models.items():
            scales[label] = plain if label == "plain" else refit(pool, args.binary, config, plain, calibration, **limits)
            predicted = pool.map(lambda s: replay(args.binary, config, scales[label], s)[0], calibration)
            fits[label] = float(np.sqrt(np.mean(np.concatenate(
                [(p - s["target"]) / nb.G0 for p, s in zip(predicted, calibration)]) ** 2)))
            for fit, scale in (("plain scale", plain), ("refitted scale", scales[label])):
                if label == "plain" and fit != "plain scale":
                    continue
                replays = pool.map(lambda s: replay(args.binary, config, scale, s), held_out.values())
                rows += [score(key, label, fit, p, s["target"], n)
                         for (key, s), (p, n) in zip(held_out.items(), replays)]
    if args.predictions:
        rows += authors(args.predictions, held_out, configuration["mass_kg"])
    summary = []
    for model, fit in dict.fromkeys((r["model"], r["scale"]) for r in rows):
        part = [r for r in rows if (r["model"], r["scale"]) == (model, fit)]
        summary.append(dict(model=model, scale=fit, passing=sum(r["within_diagnostic_limits"] for r in part),
                            flights=len(part), rmse_g=nb.bootstrap([r["rmse_g"] for r in part]),
                            bias_g=nb.bootstrap([r["bias_g"] for r in part]),
                            outside_engine_samples=sum(r["outside_engine_samples"] for r in part)))
    args.out.mkdir(parents=True, exist_ok=True)
    dump(args.out / "aero.json", dict(
        processed_data_zip_sha256=nb.ARCHIVE_SHA256, testset_txt_sha256=nb.TESTSET_SHA256,
        predictions_tar_xz_sha256=PREDICTIONS_SHA256 if args.predictions else None,
        engine_sha256=hashlib.sha256(args.binary.read_bytes()).hexdigest(), forward_flight=args.forward_flight,
        configuration=configuration, rmse_limit_g=nb.RMS_LIMIT, abs_bias_limit_g=nb.BIAS_LIMIT,
        kt_over_mass=scales, calibration_rmse_g=fits,
        top_speed_m_s={key: s["speed"] for key, s in held_out.items()}, summary=summary, per_flight=rows))
    csv_rows(args.out / "aero.csv", rows)
    shown = [("plain", "plain scale"), *((f"{n} only", "refitted scale") for n in EFFECTS),
             ("all", "refitted scale"), (FORWARD, "refitted scale"), (AUTHORS, "published")]
    names = list(held_out)
    chart(args.out / "aero.svg", "S03 airflow effects on the NeuroBEM flights (scale refitted on calibration)",
          "Pinned test segment number (see CSV)",
          [(label, {m: [(names.index(r["segment"]) + 1, r[metric]) for r in rows if (r["model"], r["scale"]) == (m, f)]
                    for m, f in shown if any(r["model"] == m for r in rows)})
           for metric, label in (("rmse_g", "Body-Z specific force RMSE (g)"), ("bias_g", "Signed body-Z bias (g)"))],
          {i + 1: str(i + 1) for i in range(len(names))})


if __name__ == "__main__":
    main()
