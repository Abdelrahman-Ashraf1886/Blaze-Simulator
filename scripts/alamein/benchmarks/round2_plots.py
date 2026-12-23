"""Before and after pictures of the P05 receiver and the P08 copper heating, from recorded runs."""
import argparse
import csv
import json
from pathlib import Path

import numpy as np

from p02 import BLUE, INK, MUTED, TEAL, plt

EVIDENCE = Path(__file__).resolve().parents[3] / "documentation/alamein/evidence"
RED = "#b3402a"


def table(name):
    with (EVIDENCE / name).open() as fp:
        return list(csv.DictReader(fp))


def figure(kind, title, subtitle):
    fig = plt.figure(figsize=(16, 9), facecolor="white")
    fig.text(.06, .945, kind, color=RED if kind.startswith("BEFORE") else TEAL, size=14, weight="bold")
    fig.text(.06, .89, title, color=INK, size=22, weight="bold")
    fig.text(.06, .85, subtitle, color=MUTED, size=13)
    return fig


def tidy(ax, title, x, y):
    ax.set_title(title, loc="left", size=14, color=INK, pad=10)
    ax.set_xlabel(x, size=12)
    ax.set_ylabel(y, size=12)
    ax.grid(color="#dfe7ec", lw=.8)
    ax.spines[["top", "right"]].set_visible(False)
    ax.tick_params(labelsize=11, colors=MUTED)


def receiver():
    rows = table("P05-round2-gnss.csv")
    flights = json.loads((EVIDENCE / "P05-px4-receiver.json").read_text())
    for name, mode in (("before", "calibrated"), ("after", "receiver")):
        old = mode == "calibrated"
        fig = figure(f"{name.upper()}  ·  P05  ·  {mode} receiver model",
                     "The GPS jumped metres between fixes, so stock PX4 refused to arm" if old else
                     "GPS error now wanders like a real receiver, and stock PX4 arms and flies",
                     "Same 2 m CEP in both models. Simulated receiver standing still for 5 min; PX4 v1.16.0 software in the loop, no hardware.")
        data = np.array([[float(r[k]) for k in ("sample_s", "east_error_m", "north_error_m")] for r in rows if r["mode"] == mode])
        a = fig.add_axes([.06, .10, .40, .66])
        a.plot(data[:, 0], data[:, 1], color=BLUE, lw=.8 if old else 1.8, label="East")
        a.plot(data[:, 0], data[:, 2], color=TEAL, lw=.8 if old else 1.8, alpha=.75, label="North")
        a.set(xlim=(0, 300), ylim=(-7, 7))
        tidy(a, "Position error while standing still", "Time (s)", "Error (m)")
        a.legend(frameon=False, loc="upper right", ncol=2, fontsize=11)
        b = fig.add_axes([.55, .10, .40, .66])
        square = np.array([(0, 0), (0, 10), (10, 10), (10, 0), (0, 0)])
        b.plot(square[:, 0], square[:, 1], "--", color=INK, lw=1.4, label="Commanded")
        if old:
            b.text(5, 5.5, "Not armed", ha="center", size=24, weight="bold", color=RED)
            b.text(5, 4.2, "\n".join(flights["calibrated:42"]["refusals"]), ha="center", va="top", size=12, color=RED)
        else:
            trace = table("P05-px4-receiver-42.csv")
            get = lambda who: np.array([[float(r[f"{who}_east_m"]), float(r[f"{who}_north_m"])] for r in trace])
            b.plot(*get("px4").T, color=TEAL, lw=1.6, label="Where PX4 thought it was")
            b.plot(*get("true").T, color=BLUE, lw=2.2, label="Where it really was")
        b.set(xlim=(-3, 13), ylim=(-3, 13))
        b.set_aspect("equal")
        tidy(b, "PX4 10 m square, 3 m high", "East (m)", "North (m)")
        b.legend(frameon=False, loc="upper left" if not old else "lower center", fontsize=11)
        fig.savefig(EVIDENCE / f"P05-round2-{name}.png", dpi=100)
        plt.close(fig)


def heating():
    rows = table("P08-board-heat.csv")
    col = lambda k: np.array([float(r[k]) for r in rows])
    t = col("time_s")
    for name in ("before", "after"):
        old = name == "before"
        fig = figure(f"{name.upper()}  ·  P08  ·  power board copper",
                     "Board copper stayed at a fixed temperature for the whole flight" if old else
                     "Copper now heats in flight: 83 °C and 23% more loss after a 60 s sprint",
                     "Quad PDB test board in the desktop engine. Cruise at 50%, sprint at 85% from 20 to 80 s. "
                     "Thermal resistance of 25 K/W is an assumption.")
        temp = np.full_like(t, 20.) if old else col("heated_temp_c")
        for i, (y, label, lim) in enumerate([
                (temp, "Copper temperature (°C)", (0, 100)),
                (col("fixed_loss_w" if old else "heated_loss_w"), "Copper loss (W)", (0, 5)),
                (col("fixed_esc_v" if old else "heated_esc_v"), "Lowest ESC voltage (V)", (9.4, 10))]):
            ax = fig.add_axes([.06 + i * .32, .12, .26, .62])
            ax.axvspan(20, 80, color="#eef3f6")
            ax.plot(t, y, color=BLUE if old else TEAL, lw=2.2)
            ax.set(xlim=(0, 140), ylim=lim)
            tidy(ax, label, "Time (s)", "")
        fig.savefig(EVIDENCE / f"P08-round2-{name}.png", dpi=100)
        plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("which", choices=["receiver", "heating"])
    dict(receiver=receiver, heating=heating)[parser.parse_args().which]()
