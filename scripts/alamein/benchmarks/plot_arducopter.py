"""Rebuild the P07 charts from the published CSV samples and full-rate metrics."""
import argparse
import json
from pathlib import Path

import numpy as np

from p02 import BLUE, INK, MUTED, TEAL, plt

RUST = "#ae4429"
SHADE = "#e6eef4"


def canvas(title, subtitle):
    fig = plt.figure(figsize=(12, 7.6), facecolor="#f6f9fb")
    fig.text(.08, .937, "BLAZE    /    P07     +     ARDUCOPTER 4.7.3     /     LINUX SITL",
             color=TEAL, weight="bold", fontsize=10)
    fig.text(.08, .867, title, color=INK, fontsize=21, weight="bold")
    fig.text(.08, .818, subtitle, color=MUTED, fontsize=11)
    return fig


def axis(fig, rect, title, ylabel):
    ax = fig.add_axes(rect)
    ax.set_title(title, loc="left", fontsize=12, color=INK, weight="bold", pad=10)
    ax.spines[:].set_visible(False)
    ax.set_axisbelow(True)
    ax.tick_params(colors=MUTED, length=0, pad=6, labelsize=9)
    ax.set_ylabel(ylabel, color=MUTED, fontsize=10)
    ax.grid(color="#dce5ec", lw=.65)
    return ax


def read(folder, case):
    return np.genfromtxt(folder / case / "trace.csv", names=True, delimiter=",")


def route(folder, totals):
    fig = canvas("One square with two navigation sources",
                 "Same 10 m legs, 3 m climb and calm air. The external navigation flight used simulated Vicon with GPS off.")
    path = axis(fig, [.08, .245, .345, .48], "Ground track", "North (m)")
    path.set(xlim=(-1, 11), ylim=(-1, 11), aspect="equal")
    path.set_xlabel("East (m)", color=MUTED)
    path.plot([0, 0, 10, 10, 0], [0, 10, 10, 0, 0], lw=6, color="#d2dee8", label="Reference")
    e = axis(fig, [.515, .505, .44, .22], "3D error to the moving reference", "Error (m)")
    h = axis(fig, [.515, .155, .44, .22], "Height relative to launch", "Height (m)")
    h.set_xlabel("Route time (s)", color=MUTED)
    for a in [e, h]:
        a.set_xlim(0, 96)
        a.set_xticks([0, 8, 28, 45, 62, 79, 96])
        for start, end in [(8, 28), (40, 45), (57, 62), (74, 79), (91, 96)]:
            a.axvspan(start, end, color=SHADE, zorder=-2)
    for k, name, color, style in [("square", "GPS", BLUE, "-"), ("external", "Vicon", TEAL, "--")]:
        d = read(folder, k)
        d = d[np.isfinite(d["error_m"])]
        t = d["route_s"]
        path.plot(d["e"], d["n"], ls=style, color=color, lw=1.65, label=name)
        path.text(.5, .59 if k == "square" else .44,
                  f"{name}   {totals[k]['routeRmseM']:.3f} m", transform=path.transAxes,
                  ha="center", weight="bold", fontsize=13, color=color)
        e.plot(t, d["error_m"], color=color, ls=style, lw=1.55)
        h.plot(t, -d["d"], color=color, ls=style, lw=1.65)
    h.plot(t, -d["ref_d"], color=INK, ls=":", lw=1.2)
    path.text(.5, .72, "3D ROUTE RMSE", transform=path.transAxes, ha="center", fontsize=9, color=MUTED)
    path.scatter([0], [0], s=32, color=INK, zorder=5)
    path.annotate("Start and finish", (.02, 0), (.7, 1.1), color=MUTED, fontsize=9)
    path.legend(loc="upper center", bbox_to_anchor=(.5, -.15), frameon=False, ncols=3, fontsize=9)
    fig.text(.08, .035, "Shading marks holds. Curves use 10 Hz samples. Scores use 500 Hz plant data. One accepted flight per source.",
             color=MUTED, fontsize=10)
    fig.savefig(folder / "square.png", dpi=145)
    plt.close(fig)


def faults(folder, totals):
    gps = read(folder, "gps")
    compass = read(folder, "compass")
    g, c = totals["gps"], totals["compass"]
    fig = canvas("GPS loss triggered LAND with horizontal drift",
                 "Two independent flights. The compass interruption produced a sensor error while the vehicle stayed in GUIDED.")
    alt = axis(fig, [.08, .525, .405, .20], "GPS loss and descent", "Height (m)")
    drift = axis(fig, [.56, .525, .395, .20], "Distance from launch", "Horizontal distance (m)")
    for ax in [alt, drift]:
        ax.axvspan(58, 61, color="#fff0c7")
        ax.axvspan(g["noFixS"], g["fixRestoredS"], color="#fee7de")
        ax.axvline(g["landModeS"], color=RUST, lw=1.4, ls="--")
        ax.set_xlim(55, 85)
    alt.plot(gps["boot_s"], -gps["d"], color=BLUE, lw=2)
    alt.text(g["landModeS"]+.45, 2.2, "LAND", weight="bold", fontsize=9, color=RUST)
    alt.text(61.7, .5, "No GPS fix", color=RUST, fontsize=9)
    drift.plot(gps["boot_s"], np.hypot(gps["n"], gps["e"]), color=BLUE, lw=2, label="Blaze")
    drift.plot(gps["boot_s"], np.hypot(gps["ekf_n"], gps["ekf_e"]), color=TEAL, ls="--", lw=2, label="EKF3")
    drift.legend(loc="upper left", frameon=False, fontsize=9)
    drift.set_ylim(-.25, max(12., g["restOffsetM"]*1.2))
    mag = axis(fig, [.08, .15, .875, .235], "Compass disturbance and loss", "EKF3 X innovation (mG)")
    mag.axvspan(61, 66, color="#fff0c7")
    mag.axvspan(c["compassUnhealthyS"], c["compassHealthyS"], color="#fee7de")
    mag.plot(compass["boot_s"], compass["mag_x_innov"], color=BLUE, lw=1.7)
    mag.set(xlim=(55, 90), ylim=(-125, 185))
    mag.text(63.5, 150, "Bias applied", ha="center", fontsize=9, color="#805819")
    mag.text(73.5, 150, "Compass unhealthy", ha="center", fontsize=9, color=RUST)
    mag.text(81, 150, "Health restored", color=TEAL, fontsize=9)
    mag.set_xlabel("Firmware time since boot (s)", color=MUTED)
    fig.text(.08, .035, f"GPS run   /   {g['lossToLandS']:.2f} s from lost fix to LAND   /   {g['touchdownOffsetM']:.2f} m from launch at contact   /   {g['restOffsetM']:.2f} m after settling", color=MUTED, fontsize=10)
    fig.savefig(folder / "faults.png", dpi=145)
    plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    folder = parser.parse_args().folder
    totals = json.loads((folder / "metrics.json").read_text())
    route(folder, totals)
    faults(folder, totals)
