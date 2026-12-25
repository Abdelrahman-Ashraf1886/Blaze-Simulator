"""P08 • Independent NeuroBEM flight diagnostic for the quadratic rotor law.

Obtain processed_data.zip and testset.txt from https://download.ifi.uzh.ch/rpg/NeuroBEM/.
Run with --archive processed_data.zip --testset testset.txt [--out metrics.json].
Only selected CSVs are decoded from the archive. No data is extracted or installed.
Bauersfeld et al., "NeuroBEM: Hybrid Aerodynamic Quadrotor Model", RSS 2021.
Dataset schema: https://rpg.ifi.uzh.ch/neuro_bem/Readme.html
Dynamics, Eq. 1: https://rpg.ifi.uzh.ch/docs/RSS21_Bauersfeld.pdf
The measured rotor speeds bypass the ESC, motor, controller and battery models.
"""

import argparse
import csv
import hashlib
import io
import json
import math
from pathlib import Path
import random
from statistics import fmean, quantiles
from zipfile import BadZipFile, ZipFile

SOURCE = "https://download.ifi.uzh.ch/rpg/NeuroBEM/"
ARCHIVE_SHA256 = "a3e2e83d156b48a95c346c4fd9b3ded0b62781331dc613f1cb9ab285be2b36a8"
TESTSET_SHA256 = "d59cd589105cf4cd3fcfe0a34a0b4824d6ae2560db13d34b9a7acd169deeb367"
FIT_DAYS = ("2021-02-03", "2021-02-05")
CHECK_DAYS = ("2021-02-18", "2021-02-23")
G0 = 9.80665
RMS_LIMIT, BIAS_LIMIT = 0.10, 0.05  # Fractions of g0, exploratory only
PREFIX = "processed_data/merged_"
HEADER = ("t,ang acc x,ang acc y,ang acc z,ang vel x,ang vel y,ang vel z,"
          "quat x,quat y,quat z,quat w,acc x,acc y,acc z,vel x,vel y,vel z,"
          "pos x,pos y,pos z,mot 1,mot 2,mot 3,mot 4,dmot 1,dmot 2,dmot 3,dmot 4,vbat")


def split(names, testset):
    """Exclude siblings of test segments and even unrelated flights on the same days."""
    segments = [name[len(PREFIX):-4] for name in names
                if name.startswith(PREFIX) and name.endswith(".csv")]
    calibration = sorted(s for s in segments if s[:10] in FIT_DAYS)
    flights = {key.split("_seg_")[0] for key in testset}
    if (not testset or not calibration or len(segments) != len(set(segments))
            or len(flights) != len(testset) or not set(testset).issubset(segments)
            or any(key[:10] not in CHECK_DAYS for key in testset)):
        raise ValueError("Review the flight split, dates and duplicate or missing segments")
    return calibration, testset


def read_segment(archive, key):
    with archive.open(PREFIX + key + ".csv") as stream:
        reader = csv.reader(io.TextIOWrapper(stream, encoding="ascii"), strict=True)
        if next(reader, None) != HEADER.split(","):
            raise ValueError(f"Unexpected NeuroBEM columns for {key}")
        rows = []
        for record in reader:
            row = tuple(map(float, record))
            if (len(row) != 29 or not all(map(math.isfinite, row)) or min(row[20:24]) < 0
                    or (rows and row[0] <= rows[-1][0])):
                raise ValueError(f"Invalid sample {key}:{reader.line_num}")
            rows.append(row)
        if len(rows) < 3:
            raise ValueError(f"Insufficient samples for {key}")
        return rows


def kinematic_rmse(rows):
    """Compare the interior central difference with logged FLU specific force."""
    if len(rows) < 3:
        raise ValueError("Need at least three samples to differentiate")
    errors = []
    for before, r, after in zip(rows, rows[1:], rows[2:]):
        dvz = (after[16] - before[16]) / (after[0] - before[0])
        cross_z = r[4] * r[15] - r[5] * r[14]  # (body rate × body velocity).z
        gravity = 9.81 * (1 - 2 * (r[7] ** 2 + r[8] ** 2))  # qx, qy
        errors.append((dvz + cross_z + gravity - r[13]) ** 2)
    rms = math.sqrt(fmean(errors))
    if not math.isfinite(rms):
        raise ValueError("Nonfinite kinematic residual")
    return rms


def specific_force_check(rows):
    """Check body-z convention on calibration only, using Eq. 1 and its 9.81 m/s²."""
    rms = kinematic_rmse(rows)
    if not rms < 0.2:
        raise ValueError("Check FLU specific force, gravity and body velocity conventions")
    return rms


def samples(rows):
    # engine-core/src/propulsion.rs computes thrust = k_thrust * omega².
    # Fit only kT/m. The release README and paper disagree on vehicle mass.
    return [(sum(w * w for w in row[20:24]), row[13]) for row in rows]


class Coverage:
    """Accumulate ranges separately for fitting and evaluation."""

    def __init__(self):
        self.samples = 0
        self.max_gap_ms = 0
        self.rpm = [math.inf, -math.inf]
        self.specific_force_z_m_s2 = [math.inf, -math.inf]

    def add(self, rows):
        self.samples += len(rows)
        gap = max(b[0] - a[0] for a, b in zip(rows, rows[1:]))
        self.max_gap_ms = round(max(self.max_gap_ms, gap * 1000), 8)
        for span, low, high in (
            (self.rpm, min(min(r[20:24]) for r in rows) * 60 / math.tau,
             max(max(r[20:24]) for r in rows) * 60 / math.tau),
            (self.specific_force_z_m_s2, min(r[13] for r in rows), max(r[13] for r in rows))
        ):
            span[:] = [min(span[0], low), max(span[1], high)]


def fit(archive, keys):
    domain = Coverage()
    xy, xx = [], []
    for index, key in enumerate(keys):
        rows = read_segment(archive, key)
        if index == 0:
            convention = specific_force_check(rows)
        domain.add(rows)
        pairs = samples(rows)
        xy.append(math.fsum(x * y for x, y in pairs))
        xx.append(math.fsum(x * x for x, _ in pairs))
    if math.fsum(xx) <= 0 or math.fsum(xy) <= 0:
        raise ValueError("Cannot identify a positive coefficient")
    return dict(dates=FIT_DAYS, flights=len({s.split("_seg_")[0] for s in keys}),
                segments=len(keys), **vars(domain), check_segment=keys[0],
                specific_force_check_rmse_m_s2=convention, kT_over_mass=math.fsum(xy) / math.fsum(xx))


def score(key, pairs, coefficient):
    errors = [coefficient * x - y for x, y in pairs]
    rmse = math.sqrt(fmean(e * e for e in errors)) / G0
    bias = fmean(errors) / G0
    return dict(segment=key, samples=len(errors), rmse_g=rmse, bias_g=bias,
                within_diagnostic_limits=rmse <= RMS_LIMIT and abs(bias) <= BIAS_LIMIT)


def bootstrap(values):
    """Percentiles of means, resampling whole flights, conditional on the fit."""
    rng = random.Random(8)
    means = [fmean(rng.choices(values, k=len(values))) for _ in range(10_000)]
    pct = quantiles(means, n=1000, method="inclusive")
    return dict(mean=fmean(values), ci95=[pct[24], pct[974]])


def evaluate(archive, testset):
    training, held_out = split(archive.namelist(), testset)
    calibration = fit(archive, training)
    domain = Coverage()
    results = []
    for key in held_out:
        rows = read_segment(archive, key)
        domain.add(rows)
        results.append(score(key, samples(rows), calibration["kT_over_mass"]))
    return dict(
        scope="Measured rotor speeds to body-z specific force only. No T08 field acceptance.",
        source=SOURCE, processed_data_zip_sha256=ARCHIVE_SHA256, testset_txt_sha256=TESTSET_SHA256,
        model="FLU acc z [m/s²] = kT_over_mass * sum(omega [rad/s] squared), pooled OLS through zero",
        diagnostic_limits=dict(g0_m_s2=G0, max_rmse_g=RMS_LIMIT, max_abs_bias_g=BIAS_LIMIT,
                               bias="prediction minus reference"),
        calibration=calibration,
        evaluation=dict(dates=CHECK_DAYS, flights=len(results), **vars(domain),
                        within_limits=sum(r["within_diagnostic_limits"] for r in results),
                        rmse_g=bootstrap([r["rmse_g"] for r in results]),
                        bias_g=bootstrap([r["bias_g"] for r in results]),
                        uncertainty="Flight means, 10000 percentile bootstrap draws, seed 8. "
                                    "Conditional on fit and two dates, excludes instrument uncertainty.",
                        per_flight=results))


def verify(path, expected):
    with path.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != expected:
            raise ValueError(f"Unexpected data release for {path.name}. Review before evaluation.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--testset", required=True, type=Path)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    try:
        if args.out and args.out.exists() and any(
                args.out.samefile(path) for path in (args.archive, args.testset)):
            parser.error("Choose a separate output path")
        verify(args.testset, TESTSET_SHA256)
        verify(args.archive, ARCHIVE_SHA256)
        with ZipFile(args.archive) as archive:
            metrics = evaluate(archive, args.testset.read_text(encoding="ascii").splitlines())
        data = json.dumps(metrics, ensure_ascii=False, indent=2, allow_nan=False)
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(data + "\n", encoding="utf-8")
        else:
            print(data)
    except (OSError, BadZipFile, csv.Error, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
