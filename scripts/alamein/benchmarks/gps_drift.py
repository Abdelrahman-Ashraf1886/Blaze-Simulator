"""Explain the P07 GPS-loss landing drift from the recorded DataFlash log. Needs NumPy only.

python scripts/alamein/benchmarks/gps_drift.py [--plot out.png]
"""
import argparse
from collections import defaultdict
import json
import lzma
from pathlib import Path
import struct

import numpy as np

LOG = Path(__file__).resolve().parents[3] / "documentation/alamein/evidence/P07/gps/flight.BIN.xz"
TYPES = dict(a="64s", b="b", B="B", h="h", H="H", i="i", I="I", f="f", d="d", n="4s", N="16s", Z="64s",
             c="h", C="H", e="i", E="I", L="i", M="B", q="q", Q="Q", g="e")
SCALE = dict(c=.01, C=.01, e=.01, E=.01, L=1e-7)


def parse(data):
    """Rows per message name from a self-describing ArduPilot DataFlash log."""
    formats = {128: ("FMT", 89, "BBnNZ", "Type,Length,Name,Format,Columns")}
    rows, i = defaultdict(list), 0
    while i + 3 <= len(data):
        if data[i:i+2] != b"\xa3\x95" or data[i+2] not in formats:
            i += 1
            continue
        name, length, fmt, columns = formats[data[i+2]]
        if i + length > len(data):
            break
        values = struct.unpack("<" + "".join(TYPES[c] for c in fmt), data[i+3:i+length])
        row = dict(zip(columns.split(","), (
            v.rstrip(b"\0").decode("latin1") if isinstance(v, bytes) else v * SCALE.get(c, 1)
            for v, c in zip(values, fmt))))
        rows[name].append(row)
        if name == "FMT":
            formats[row["Type"]] = row["Name"], row["Length"], row["Format"], row["Columns"]
        i += length
    return rows


def analyse(rows):
    def series(name, key):
        use = [r for r in rows[name] if r.get("C", 0) == 0]
        return np.array([r["TimeUS"] for r in use]) / 1e6, np.array([r[key] for r in use], float)

    params = {r["Name"]: r["Value"] for r in rows["PARM"]}
    changed = [r["TimeUS"] / 1e6 for r in rows["MODE"] if r["ModeNum"] == 9]
    gps_t, status = series("GPS", "Status")
    lost = float(gps_t[(status < 3) & (gps_t > 50)][0])
    land = float(changed[0])
    t = np.arange(50, 79, .1)
    at = lambda name, key: np.interp(t, *series(name, key))
    w, x, y, z = (at("SIM", f"Q{i}") for i in range(1, 5))
    roll = np.degrees(np.arctan2(2*(w*x+y*z), 1-2*(x*x+y*y)))
    pitch = np.degrees(np.arcsin(2*(w*y-z*x)))
    tilt = np.hypot(at("XKF1", "Roll") - roll, at("XKF1", "Pitch") - pitch)
    speed = np.hypot(at("SIM2", "VN") - at("XKF1", "VN"), at("SIM2", "VE") - at("XKF1", "VE"))
    drift = np.hypot(at("SIM2", "PN"), at("SIM2", "PE"))
    height = -at("SIM2", "PD")
    descent = float(t[(t > land) & (height < height[t > land].max() - .1)][0])
    dead = (t >= lost) & (t < 76)   # EKF stops aiding at 76.09 s
    imu_t, gyro = series("IMU", "GyrX")
    ground = (imu_t > 5) & (imu_t < 40)
    slope = np.polyfit(imu_t[ground], np.degrees(gyro[ground]), 1)[0] * 60
    value = lambda y, when: round(float(np.interp(when, t, y)), 3)
    report = dict(
        gpsLostS=round(lost, 3), landModeS=round(land, 3), descentStartS=round(descent, 2),
        driftM=dict(atLoss=value(drift, lost), atLandMode=value(drift, land),
                    atDescent=value(drift, descent), at79s=value(drift, 78.9)),
        tiltErrorDeg=dict(atLoss=value(tilt, lost), at79s=value(tilt, 78.9)),
        gyroDriftDegSPerMin=round(float(slope), 4), simDriftSpeed=round(params["SIM_DRIFT_SPEED"], 4),
        correlation=round(float(np.corrcoef(np.cumsum(tilt[dead]), speed[dead])[0, 1]), 4))
    return report, t, tilt, drift


def plot(path, report, t, tilt, drift):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams.update({"font.family": ["Segoe UI", "DejaVu Sans"], "font.size": 11, "axes.spines.top": False,
                         "axes.spines.right": False, "axes.edgecolor": "#e6e6e6"})
    fig, axes = plt.subplots(2, 1, figsize=(11, 6.6), dpi=150, sharex=True, gridspec_kw=dict(hspace=.32))
    marks = [(report["gpsLostS"], "GPS lost"), (report["landModeS"], "Landing mode"),
             (report["descentStartS"], "Descent starts")]
    for ax, y, title in ((axes[0], tilt, "Error in the estimated tilt (degrees)"),
                         (axes[1], drift, "Distance from the hover point (m)")):
        ax.plot(t, y, color="#257de0", lw=2.5)
        ax.set_title(title, loc="left", fontsize=12, color="#666666")
        ax.set_ylim(0, y.max() * 1.15)
        ax.grid(axis="y", color="#e6e6e6")
        for when, label in marks:
            ax.axvline(when, color="#8a8a8a", ls="--", lw=1)
            if ax is axes[0]:
                ax.annotate(label, (when, ax.get_ylim()[1]), xytext=(5, -4), textcoords="offset points",
                            va="top", color="#191919", bbox=dict(fc="white", ec="none", pad=1))
    axes[1].set_xlabel("Time since boot (s)")
    axes[1].set_xlim(t[0], t[-1])
    fig.suptitle("P07 · A small tilt error grows into metres of drift without GPS", x=.125, ha="left",
                 fontsize=16, weight="bold", y=.98)
    fig.savefig(path, bbox_inches="tight")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--plot", type=Path)
    args = parser.parse_args()
    result, *curves = analyse(parse(lzma.open(LOG).read()))
    print(json.dumps(result, indent=1))
    if args.plot:
        plot(args.plot, result, *curves)
