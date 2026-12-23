"""P08 rotor load replays, using the public flight split, hashes and limits from neurobem.py.

--write-profile fits the two calibration dates only. --binary verifies the
frozen profile against that fit, then scores the Rust model on every test row.
"""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
from zipfile import ZipFile

import numpy as np

import neurobem as nb


PROFILE = Path(__file__).resolve().parents[3] / "simulation-engine/engine-core/profiles/p08/neurobem.json"
RIDGE = 0.0001
DT = 0.0025
TERMS = (
    "rotor_square", "rotor_cubic", "axial_rotor", "forward_square", "lateral_square",
    "axial_square", "axial_speed", "forward_rotor", "lateral_rotor", "axial_inflow",
    "axial_cubic", "forward_axial", "lateral_axial", "side_axial", "rotor_variance",
    "roll_square", "pitch_square", "yaw_square", "rotor_slew",
)
HISTORY = (
    "fast_mean", "roll_lateral", "slow_mean_speed", "slow_roll_rate", "slow_q", "slow_pitch",
    "slow_square_axial", "pitch_lateral", "slow_square_speed", "fast_p", "roll_square_mix",
    "roll_mean", "fast_roll", "fast_q_lateral",
)


def inputs(rows):
    """Only time, four shaft rates, FLU air-relative velocity and body rates."""
    return rows[:, [0, 20, 21, 22, 23, 14, 15, 16, 4, 5, 6]]


def deviation(signal, span):
    """Deviation from the exponential mean through the prior sample."""
    from scipy.signal import lfilter

    alpha = 2 / (span + 1)
    previous = lfilter([alpha], [1, alpha - 1], signal[:-1], zi=[(1 - alpha)*signal[0]])[0]
    return signal - np.r_[signal[0], previous]


def basis(trace, history=False):
    if trace.ndim != 2 or trace.shape[1] != 11 or len(trace) < 3 or not np.isfinite(trace).all():
        raise ValueError("Invalid rotor trace")
    if np.any(np.abs(np.diff(trace[:, 0]) - DT) > 1e-9):
        raise ValueError("Expected a continuous 400 Hz segment")
    shafts = trace[:, 1:5] / 1000
    if np.any(shafts < 0):
        raise ValueError("Negative rotor speed")
    x, y, z, p, q, r = trace[:, 5:].T
    mean = shafts.mean(axis=1)
    square = (shafts ** 2).mean(axis=1)
    speed = np.sqrt(x*x + y*y + z*z)
    # Smooth speed scale in m/s, with a hover basis scale of 6 m/s per krad/s.
    scale = np.sqrt(speed**2 + 36*square)
    if np.any(scale == 0):
        raise ValueError("Undefined inflow at rest")
    # Backward difference in krad/s². Never span a segment boundary.
    slew = np.diff(mean, prepend=mean[0]) / DT
    static = np.column_stack((
        square, square*mean, z*mean, x*x, y*y, z*z, z*speed,
        x*x*mean/scale, y*y*mean/scale, z*z*mean/scale,
        z**3/scale, x*x*z/scale, y*y*z/scale, y*z, square - mean**2,
        p*p, q*q, r*r, slew,
    ))
    if not history:
        return static
    br, fr, bl, fl = shafts.T
    roll, pitch = bl + fl - br - fr, br + bl - fr - fl
    horizontal = np.hypot(x, y)
    d2 = deviation(square, 60)
    return np.column_stack((
        static, deviation(mean, 4), roll*y, deviation(mean, 60)*horizontal, deviation(roll, 60)*p,
        deviation(q, 60), deviation(pitch, 60), d2*z, pitch*y, d2*horizontal,
        deviation(p, 4), roll*roll, roll*mean, deviation(roll, 4), deviation(q, 4)*y,
    ))


def read(archive, key, check_frame=False):
    rows = nb.read_segment(archive, key)
    if check_frame:
        nb.specific_force_check(rows)
    table = np.asarray(rows)
    return inputs(table), table[:, 13]


def solve(gram, rhs):
    diagonal = gram.diagonal()
    if not np.all(diagonal > 0):
        raise ValueError("Unexcited aerodynamic feature")
    coefficients = np.linalg.solve(gram + RIDGE*np.diag(diagonal), rhs)
    if not np.isfinite(coefficients).all() or coefficients[0] <= 0:
        raise ValueError("Invalid force law")
    return coefficients


def calibrate(archive, keys, history=False):
    """Pool unfiltered samples from the two training days. Each day also predicts the other."""
    if any(key[:10] not in nb.FIT_DAYS for key in keys):
        raise ValueError("Unexpected calibration day")
    terms = TERMS + HISTORY if history else TERMS
    stats = {}
    spans = []
    for day in nb.FIT_DAYS:
        gram = np.zeros((len(terms), len(terms)))
        rhs = np.zeros(len(terms))
        count, yy = 0, 0.
        for key in keys:
            if not key.startswith(day):
                continue
            trace, target = read(archive, key, check_frame=not spans)
            x = basis(trace, history)
            gram += x.T @ x
            rhs += x.T @ target
            count += len(x)
            yy += target @ target
            spans.append([
                np.r_[fn(trace[:, 1:5]), fn(trace[:, 5:], axis=0), fn(x[:, len(TERMS) - 1])]
                for fn in (np.min, np.max)
            ])
        stats[day] = gram, rhs, count, yy
    cross = {}
    for day, (gram, rhs, _, _) in stats.items():
        coefficients = solve(gram, rhs)
        other, = set(nb.FIT_DAYS) - {day}
        a, b, n, yy = stats[other]
        cross[other] = float(np.sqrt((yy - 2*coefficients@b + coefficients@a@coefficients) / n))
    gram, rhs, count, _ = (sum(v) for v in zip(*stats.values()))
    coef = solve(gram, rhs)
    profile = dict(
        coefficients={key: float(f"{value:.11g}") for key, value in zip(TERMS, coef[:len(TERMS)], strict=True)},
        lower=np.min(np.asarray(spans)[:, 0], axis=0).tolist(),
        upper=np.max(np.asarray(spans)[:, 1], axis=0).tolist(),
    )
    if history:
        profile["history"] = [float(f"{v:.11g}") for v in coef[len(TERMS):]]
    scales = np.sqrt(gram.diagonal())
    condition = np.linalg.cond(gram / np.outer(scales, scales) + RIDGE*np.eye(len(scales)))
    return profile, dict(
        regularized_condition=float(condition),
        fit_dates=nb.FIT_DAYS, flights=len({k.split("_seg_")[0] for k in keys}), segments=len(keys),
        samples=count, ridge=RIDGE, day_held_out_rmse_m_s2=cross,
        quadratic_kt_over_mass=rhs[0] / gram[0, 0] / 4e6,
    )


def check_profile(fitted, frozen):
    """Allow BLAS round-off and reject stale profiles before reading test targets."""
    if set(fitted) != set(frozen) or set(frozen["coefficients"]) != set(TERMS):
        raise ValueError("Unexpected frozen terms")
    for key, value in fitted.items():
        actual = frozen[key]
        if key == "coefficients":
            value, actual = ([d[name] for name in TERMS] for d in (value, actual))
        if np.shape(actual) != np.shape(value) or not np.allclose(actual, value, rtol=1e-8, atol=1e-11):
            raise ValueError(f"Stale profile {key}")


def envelope(trace, features, profile):
    """Require all four rotors, six state components and shaft slew within their fit ranges."""
    values = np.column_stack((trace[:, 1:], features[:, len(TERMS) - 1]))
    indices = [0, 0, 0, 0, *range(1, 8)]
    return np.all((values >= np.asarray(profile["lower"])[indices])
                  & (values <= np.asarray(profile["upper"])[indices]), axis=1)


def replay(binary, trace, features, profile):
    """Pass only present inputs to Rust. A new process resets filters at every segment."""
    history = "history" in profile
    cmd = [str(binary.resolve())] + (["--history"] if history else [])
    output = subprocess.run(cmd, input=np.asarray(trace[:, 1:], dtype="<f8").tobytes(),
                            check=True, stdout=subprocess.PIPE, timeout=60).stdout
    values = np.frombuffer(output, dtype="<f8").reshape(-1, 2)
    coefficients = [profile["coefficients"][name] for name in TERMS] + profile.get("history", [])
    if (len(values) != len(trace)
            or not np.array_equal(values[:, 1], envelope(trace, features, profile))
            or not np.allclose(values[:, 0], features @ coefficients, atol=1e-8, rtol=0)):
        raise ValueError("Rust predictions or coverage disagree with reference")
    return values[:, 0], int((values[:, 1] == 0).sum())


def measure(key, predicted, target):
    return nb.score(key, zip(predicted.tolist(), target.tolist(), strict=True), 1.0)


def summary(results):
    return dict(flights=len(results), samples=sum(r["samples"] for r in results),
                within_limits=sum(r["within_diagnostic_limits"] for r in results),
                rmse_g=nb.bootstrap([r["rmse_g"] for r in results]),
                bias_g=nb.bootstrap([r["bias_g"] for r in results]))


def evaluate(archive, tests, profile_path, binary, calibration, fitted):
    profile = json.loads(profile_path.read_text(encoding="utf-8"))
    check_profile(fitted, profile)
    results, controls = [], []
    for key in tests:
        trace, target = read(archive, key)
        x = basis(trace, history="history" in profile)
        predicted, outside = replay(binary, trace, x, profile)
        results.append(dict(**measure(key, predicted, target), outside_fit_ranges=outside))
        controls.append(measure(key, 4e6*x[:, 0]*calibration["quadratic_kt_over_mass"], target))
    return dict(
        scope="NeuroBEM FLU body-Z specific force from measured rotor speeds, velocity and rates. "
              "All rows retained. No T08 field acceptance.",
        source=nb.SOURCE, processed_data_zip_sha256=nb.ARCHIVE_SHA256, testset_txt_sha256=nb.TESTSET_SHA256,
        profile=profile_path.name, profile_sha256=hashlib.sha256(profile_path.read_bytes()).hexdigest(),
        diagnostic_limits=dict(g0_m_s2=nb.G0, max_rmse_g=nb.RMS_LIMIT, max_abs_bias_g=nb.BIAS_LIMIT,
                               bias="prediction minus reference"),
        calibration=calibration, quadratic_control=summary(controls),
        evaluation=dict(**summary(results), dates=nb.CHECK_DAYS,
                        outside_fit_ranges=sum(r["outside_fit_ranges"] for r in results),
                        uncertainty="Equal flight means, 10000 percentile bootstrap draws, seed 8. "
                                    "Conditional on fit and two dates, excludes instrument uncertainty.",
                        per_flight=results))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--testset", type=Path, required=True)
    parser.add_argument("--history", action="store_true")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--binary", type=Path)
    mode.add_argument("--write-profile", action="store_true")
    args = parser.parse_args()
    nb.verify(args.archive, nb.ARCHIVE_SHA256)
    nb.verify(args.testset, nb.TESTSET_SHA256)
    path = PROFILE.with_name("neurobem-history.json") if args.history else PROFILE
    with ZipFile(args.archive) as archive:
        keys, tests = nb.split(archive.namelist(), args.testset.read_text(encoding="ascii").splitlines())
        profile, calibration = calibrate(archive, keys, args.history)
        if args.write_profile:
            path.write_text(json.dumps(profile, indent=2, allow_nan=False) + "\n", encoding="utf-8")
        else:
            report = evaluate(archive, tests, path, args.binary, calibration, profile)
            print(json.dumps(report, indent=2, allow_nan=False, ensure_ascii=False))


if __name__ == "__main__":
    main()
