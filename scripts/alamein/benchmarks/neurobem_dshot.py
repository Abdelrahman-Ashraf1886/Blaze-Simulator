"""P08 conditional DShot-to-shaft response on the pinned NeuroBEM Blackbox logs.

Uses raw logged commands and terminal voltage. Neither measured speed nor current
is a predictor. See documentation/alamein/dshot-calibration.md.
"""

import argparse
import io
import json
import math
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import numpy as np
from scipy.linalg import solve_banded

import neurobem as nb
import neurobem_power as power

DECODER = "1ceaf145fdbb279e44936747210e4f94a716730f"
POLES = 14
RAD_PER_COUNT = 100 * math.tau / (60 * (POLES / 2))
EXPECTED = {"Firmware revision": "Betaflight 4.2.0 (4064a2fb5) RADIX", "motorOutput": "158,2047",
            "motor_pwm_protocol": "7", "debug_mode": "45", "dshot_bidir": "1"}
# Fixed candidates cover plausible small-rotor response times. Fit dates alone select one.
TAUS_MS = (0, 5, 10, 15, 20, 25, 30, 35, 40)


def decode(archive, flight, decoder, temporary):
    path = temporary / (flight + ".BFL")
    log = archive.read("raw_data/" + path.name)
    header = dict(line[2:].decode("ascii").split(":", 1) for line in log[:4096].splitlines()
                  if line.startswith(b"H ") and b":" in line and line.isascii())
    if any(header.get(k) != v for k, v in EXPECTED.items()):
        raise ValueError(f"Unexpected telemetry mode in {flight}")
    path.write_bytes(log)
    try:
        output = subprocess.check_output([decoder, "--unit-vbat", "raw", "--stdout", path], timeout=60)
    finally:
        path.unlink()
    line, body = output.split(b"\n", 1)
    names = [s.strip() for s in line.decode("ascii").split(",")]
    fields = ["time (us)", "vbatLatest", *(f"motor[{i}]" for i in range(4)),
              *(f"debug[{i}]" for i in range(4))]
    rows = np.loadtxt(io.BytesIO(body), delimiter=",", usecols=[names.index(k) for k in fields])
    if (rows.ndim != 2 or len(rows) < 2 or not np.isfinite(rows).all()
            or not np.all((np.diff(rows[:, 0]) > 0) & (np.diff(rows[:, 0]) <= 5000))
            or np.any(rows[:, 1] <= 0) or np.any(rows[:, 6:] < 0)):
        raise ValueError(f"Invalid clock, voltage or telemetry in {flight}")
    return (rows[:, 0] - rows[0, 0])*1e-6, rows[:, 1]/100, rows[:, 2:6], rows[:, 6:]*RAD_PER_COUNT


def features(v, codes):
    if not np.all((codes >= 48) & (codes <= 2047)):
        raise ValueError("Expected armed DShot codes")
    u = (codes - 48) / (2047 - 48)
    return np.stack((np.ones_like(u), np.sqrt(u), u), axis=2)*v[:, None, None]


def lag(t, equilibrium, tau_ms):
    """Exact first-order recurrence under left-endpoint, zero-order-held inputs."""
    if tau_ms == 0:
        return equilibrium.copy()
    if tau_ms < 0 or np.any(np.diff(t) <= 0):
        raise ValueError("Invalid lag or time step")
    decay = np.exp(-np.diff(t) * (1000/tau_ms))
    # Solve w[k+1] - decay[k] w[k] = (1 - decay[k]) target[k] by forward substitution.
    matrix = np.ones((2, len(t)))
    matrix[1, :-1] = -decay
    flat = equilibrium.reshape(len(t), -1)
    rhs = np.empty_like(flat, dtype=float)
    rhs[0] = flat[0]
    rhs[1:] = flat[:-1]*(1 - decay[:, None])
    return solve_banded((1, 0), matrix, rhs, overwrite_b=True).reshape(equilibrium.shape)


def calibrate(recordings):
    """Train one common response over all four channels. Never use an evaluation day here."""
    grams = {tau: np.zeros((4, 4)) for tau in TAUS_MS}
    lower, upper, n = [math.inf, math.inf], [-math.inf, -math.inf], 0
    for flight, (t, v, codes, measured) in recordings:
        if flight[:10] not in nb.FIT_DAYS:
            raise ValueError("Unexpected calibration day")
        lower = np.minimum(lower, (v.min(), codes.min()))
        upper = np.maximum(upper, (v.max(), codes.max()))
        x = features(v, codes)
        n += measured.size
        for tau in TAUS_MS:
            a = np.column_stack((lag(t, x, tau).reshape(-1, 3), measured.ravel()))
            grams[tau] += a.T @ a
    if not n:
        raise ValueError("Empty calibration set")
    candidates = {}
    for tau, gram in grams.items():
        weights = np.linalg.solve(gram[:3, :3], gram[:3, 3])
        rmse = math.sqrt(max(0., gram[3, 3] - gram[:3, 3] @ weights)/n)
        candidates[tau] = dict(weights=weights.tolist(), rmse_rad_s=rmse)
    best = min(candidates, key=lambda tau: candidates[tau]["rmse_rad_s"])
    return dict(samples=n, min_v_code=lower.tolist(), max_v_code=upper.tolist(),
                lag_ms=best, candidates=candidates)


PROFILE = Path(__file__).resolve().parents[3] / "simulation-engine/engine-core/profiles/p08/dshot.json"


def response(binary, t, v, codes):
    # The Rust update yields speed at the beginning of each interval. The final
    # throwaway update uses the preceding duration and contributes no prediction.
    steps = np.diff(t)
    payload = np.column_stack((np.r_[steps, steps[-1]], v, codes)).astype("<f8").tobytes()
    output = subprocess.check_output([binary], input=payload, timeout=60)
    predicted = np.frombuffer(output, dtype="<f8").reshape(-1, 4)
    if predicted.shape != codes.shape or not np.isfinite(predicted).all():
        raise ValueError("Incomplete Rust prediction")
    return predicted


def metrics(predicted, measured):
    if not np.any(measured > 0):
        raise ValueError("No measured shaft rotation")
    errors = predicted - measured
    return dict(rmse_rad_s=float(np.sqrt(np.mean(errors**2))),
                normalized_rmse_pct=float(100*np.linalg.norm(errors)/np.linalg.norm(measured)),
                bias_rad_s=float(errors.mean()))


def evaluate(binary, recording, fit):
    t, v, codes, measured = recording
    x = features(v, codes)
    tau = fit["lag_ms"]
    reference = lag(t, x @ fit["candidates"][tau]["weights"], tau)
    prediction = response(binary, t, v, codes)
    if not np.allclose(reference, prediction, atol=1e-7, rtol=0):
        raise ValueError("Rust DShot dynamics disagree with reference")
    a, b = fit["min_v_code"], fit["max_v_code"]
    outside = ((v < a[0]) | (v > b[0]))[:, None] | (codes < a[1]) | (codes > b[1])
    return dict(samples=measured.size, outside_fit=int(outside.sum()),
                static=metrics(x @ fit["candidates"][0]["weights"], measured),
                lagged=metrics(prediction, measured))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("archive", "testset", "decoder"):
        parser.add_argument("--" + name, type=Path, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--binary", type=Path)
    mode.add_argument("--write-profile", action="store_true")
    args = parser.parse_args()
    with ZipFile(args.archive) as archive, TemporaryDirectory() as temp:
        train, test, _ = power.selection(archive, args.testset)
        def recording(name):
            return decode(archive, name, args.decoder.resolve(), Path(temp))

        fit = calibrate((key, recording(key)) for key in train)
        profile = dict(tau_ms=fit["lag_ms"], weights=fit["candidates"][fit["lag_ms"]]["weights"],
                       min_v_code=fit["min_v_code"], max_v_code=fit["max_v_code"])
        if args.write_profile:
            PROFILE.write_text(json.dumps(profile, indent=2, allow_nan=False)+"\n")
            return
        frozen = json.loads(PROFILE.read_text())
        if any(not np.allclose(value, frozen[key], atol=1e-9, rtol=1e-9) for key, value in profile.items()):
            raise ValueError("Stale DShot profile")
        rows = {flight: evaluate(args.binary.resolve(), recording(flight), fit) for flight in test}
    summary = dict(samples=sum(row["samples"] for row in rows.values()),
                   outside_fit=sum(row["outside_fit"] for row in rows.values()))
    for model in ("static", "lagged"):
        summary[model] = {metric: nb.bootstrap([row[model][metric] for row in rows.values()])
                          for metric in ("rmse_rad_s", "normalized_rmse_pct", "bias_rad_s")}
    print(json.dumps(dict(scope="Conditional command and terminal voltage to shaft speed. No field acceptance.",
                          source=nb.SOURCE, blackbox_manifest_sha256=power.MANIFEST,
                          testset_sha256=nb.TESTSET_SHA256, reference_decoder=DECODER,
                          motor_poles=POLES, erpm_per_count=100, calibration_dates=nb.FIT_DAYS,
                          training_flights=len(train), fit=fit, evaluation_dates=nb.CHECK_DAYS,
                          evaluation=summary, per_flight=rows), indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
