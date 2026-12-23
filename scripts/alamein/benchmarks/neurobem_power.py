"""External power diagnostic on the pinned NeuroBEM Blackbox recording set.

Only motor outputs, time and the starting voltage reach the Rust model on
the evaluation dates. The input is a Blackbox recording, not an ESC duty
measurement. See documentation/alamein/external-power.md.
"""

import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import numpy as np
from scipy.optimize import least_squares

import neurobem as nb
from p08_replay import FIXTURE

MANIFEST = "3a1edff044ef8379dd7b61bf3bd4fb376b8bae6a88726c67da6db073ee5bbead"
KV = 240.0  # rad/s/V. Electrical scale choice, not an identified motor constant.
TAU = 0.020  # s, assumed no-load first-order response
LIMIT = 0.10


def selection(archive, testset):
    nb.verify(testset, nb.TESTSET_SHA256)
    test = sorted(line.split("_seg_")[0] for line in testset.read_text().splitlines())
    train = sorted(
        Path(p).stem
        for p in archive.namelist()
        if p.startswith("raw_data/") and p.endswith(".BFL") and Path(p).stem[:10] in nb.FIT_DAYS
    )
    if len(train) != 37 or len(test) != 13 or len(set(train + test)) != 50:
        raise ValueError("Unexpected flight split")
    identities = {}
    for flight in sorted(train + test):
        name = f"raw_data/{flight}.BFL"
        if archive.getinfo(name).file_size > 16_000_000:
            raise ValueError("Unexpected Blackbox size")
        identities[name] = hashlib.sha256(archive.read(name)).hexdigest()
    listing = "".join(f"{n} {digest}\n" for n, digest in identities.items())
    if hashlib.sha256(listing.encode()).hexdigest() != MANIFEST:
        raise ValueError("Unexpected Blackbox release")
    return train, test, identities


def decode(archive, flight, decoder, directory):
    import neurobem_raw as raw

    path = directory / (flight + ".BFL")
    path.write_bytes(archive.read("raw_data/" + path.name))
    try:
        t, _, volts, amps, _, motors = raw.blackbox(path, decoder)
    finally:
        path.unlink()
    if (
        len(t) < 2
        or t[-1] < 1
        or np.any(np.diff(t) <= 0)
        or np.max(np.diff(t)) > 0.005
        or np.min(volts) <= 0
        or np.min(motors) < 0
        or np.max(motors) > 2047
    ):
        raise ValueError(f"Bad clock, voltage or motor code in {flight}")
    return t, volts, amps, motors / 2047


def calibration_blocks(trace):
    # Average over 100 ms to reduce instantaneous current/command timing error.
    t, volts, amps, duty = trace
    starts = np.arange(0, t[-1], 0.1)
    edges = np.searchsorted(t, starts)
    samples = np.column_stack((volts, amps, duty))[: edges[-1]]
    means = np.add.reduceat(samples, edges[:-1], axis=0)
    means /= np.diff(edges)[:, None]
    return means


def fit(blocks):
    # Estimate the common pack slope with a separate nuisance intercept per log.
    centered = np.concatenate([x[:, :2] - x[:, :2].mean(axis=0) for x in blocks])
    pack = -np.dot(*centered.T) / np.dot(centered[:, 1], centered[:, 1])
    if not np.isfinite(pack) or pack <= 0:
        raise ValueError("No identifiable load sag")
    sample = np.concatenate(blocks)
    v, current, d = sample[:, 0:1], sample[:, 1], sample[:, 2:]

    def residual(x):
        r, i0, drag = x
        # With E=omega/Kv, load current = I0 + (Kq * Kv^3) E².
        c = np.maximum(0, d * v - i0 * r)
        emf = 2 * c / (1 + np.sqrt(1 + 4 * drag * r * c))
        return np.sum(d * (d * v - emf) / r, axis=1) - current

    result = least_squares(
        residual, [0.08, 0.5, 0.35], bounds=([0.01, 0, 0.001], [0.5, 5, 10]), loss="soft_l1"
    )
    if not result.success:
        raise ValueError("Calibration failed")
    r, i0, drag = result.x
    return dict(
        internalResistanceOhm=pack,
        resistanceOhm=r,
        noLoadCurrentA=i0,
        torqueCoefNms2=drag / KV**3,
        kvRadPerSV=KV,
        inertiaKgM2=TAU / (KV**2 * r),
    )


def predict(binary, params, t, duty, start_v):
    # Use only the fixture's schema and part IDs. No 6-DoF trajectory, thrust,
    # or capacity estimate is used by Propulsion.step.
    load = json.loads(FIXTURE.read_text())["vehicleLoad"]
    prop = load["propulsion"]
    prop["battery"].update(openCircuitVoltageV=start_v, internalResistanceOhm=params["internalResistanceOhm"])
    for motor in prop["motors"]:
        motor.update({k: v for k, v in params.items() if k != "internalResistanceOhm"})
    stream = (json.dumps(load, allow_nan=False) + "\n").encode() + np.column_stack((t, duty)).astype(
        "<f8"
    ).tobytes()
    output = subprocess.check_output([binary], input=stream, timeout=60)
    predicted = np.frombuffer(output, dtype="<f8").reshape(-1, 3)
    if len(predicted) != len(t) or not np.isfinite(predicted).all():
        raise ValueError("Incomplete prediction")
    return predicted.T


def score(trace, prediction):
    t, v, i, _ = trace
    pv, pi, q = prediction
    measured = float(np.trapezoid(i, t))
    if measured <= 0:
        raise ValueError("Expected net discharge")
    err = float((q[-1] - measured) / measured)
    return dict(
        samples=len(t),
        durationS=round(float(t[-1]), 6),
        chargeC=round(measured, 5),
        predictedC=round(float(q[-1]), 5),
        signedErrorPct=round(100 * err, 5),
        within10pct=abs(err) <= LIMIT,
        measuredWh=round(float(np.trapezoid(i * v, t)) / 3600, 6),
        predictedWh=round(float(np.trapezoid(pi * pv, t)) / 3600, 6),
        voltageRmseV=round(math.sqrt(np.mean((pv - v) ** 2)), 6),
        currentRmseA=round(math.sqrt(np.mean((pi - i) ** 2)), 6),
    )


def voltage_plot(path, curves):
    # Fixed width time bins only for readability. All samples enter the metrics.
    lo = math.floor(min(min(v.min(), pv.min()) for _, v, pv in curves.values()))
    hi = math.ceil(max(max(v.max(), pv.max()) for _, v, pv in curves.values()))
    colors = ("#126894", "#bf4a1b")
    height = 130 + 115 * len(curves)
    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 {height}" width="1024" height="{height}">',
        '<rect width="100%" height="100%" fill="#ffffff"/>',
        '<g font-family="sans-serif" font-size="14" fill="#172d40">',
        '<text x="28" y="40" font-size="24" font-weight="bold">NeuroBEM · Pack voltage under load</text>',
        '<text x="28" y="69">Each row spans one held-out flight. Lines show 160 bin means. Metrics use the full log.</text>',
        '<text x="760" y="40" fill="#126894">Measured</text><text x="873" y="40" fill="#bf4a1b">Blaze</text>',
    ]
    for i, (name, (t, v, pv)) in enumerate(curves.items()):
        y = 100 + i * 115
        lines.extend(
            [
                f'<text x="28" y="{y+35}">{name}</text>',
                f'<text x="28" y="{y+57}" fill="#536679">0 – {t[-1]:.2f} s</text>',
            ]
        )
        for level in (hi, (lo + hi) / 2, lo):
            pos = y + 84 * (hi - level) / (hi - lo)
            lines.append(f'<text x="225" text-anchor="end" y="{pos+5:g}">{level:g} V</text>')
            lines.append(f'<path stroke="#cedae1" d="M240 {pos:g}h756"/>')
        index = np.minimum(159, (t / t[-1] * 160).astype(int))
        for values, color in zip((v, pv), colors):
            curve = np.bincount(index, weights=values) / np.bincount(index)
            points = " ".join(
                f"{240+(j+.5)*756/160:.1f},{y+84*(hi-q)/(hi-lo):.1f}" for j, q in enumerate(curve)
            )
            lines.append(f'<polyline stroke="{color}" points="{points}" fill="none" stroke-width="1.8"/>')
    path.write_text("\n".join([*lines, "</g></svg>"]) + "\n", encoding="utf-8")


def run(args):
    import neurobem_raw as raw

    with ZipFile(args.archive) as archive, TemporaryDirectory() as tmp:
        train, test, ids = selection(archive, args.testset)

        def read(key):
            return decode(archive, key, args.decoder, Path(tmp))

        params = fit([calibration_blocks(read(key)) for key in train])
        params = {key: float(f"{x:.9g}") for key, x in params.items()}
        held, curves = {}, {}
        for key in test:
            trace = read(key)
            t, v, _, duty = trace
            prediction = predict(args.binary, params, t, duty, float(v[0]))
            held[key] = score(trace, prediction)
            curves[key] = (t, v, prediction[0])
        if args.plot:
            voltage_plot(args.plot, curves)
        return dict(
            scope="Electrical replay only. No aircraft, board or field acceptance.",
            source=nb.SOURCE + "raw_data.zip",
            decoderReference=raw.DECODER,
            manifestSha256=MANIFEST,
            testsetSha256=nb.TESTSET_SHA256,
            calibrationFlights=train,
            effectiveFit=params,
            flightsWithin10pct=sum(row["within10pct"] for row in held.values()),
            heldOut=held,
            logSha256=ids,
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("archive", "testset", "decoder", "binary", "out"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--plot", type=Path)
    a = parser.parse_args()
    paths = [p.resolve() for p in (a.archive, a.testset, a.decoder, a.binary, a.plot, a.out) if p]
    if len(paths) != len(set(paths)):
        parser.error("Choose a separate output path")
    a.out.write_text(json.dumps(run(a), indent=2, allow_nan=False) + "\n")
