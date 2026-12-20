"""Render and verify the two published SITL traces without running firmware."""
import argparse
import csv
import json
from pathlib import Path

from native_mixer import AXES, characterize
from p02 import BLUE, INK, MUTED, TEAL, plt


def plot(folder):
    scores = json.loads((folder / "metrics.json").read_text())
    fig, panels = plt.subplots(2, 2, figsize=(12, 7.2), gridspec_kw={"width_ratios": [1, 1.18]})
    fig.patch.set_facecolor("#f6f9fb")
    fig.subplots_adjust(left=.09, bottom=.16, right=.96, top=.77, hspace=.56, wspace=.23)
    fig.text(.09, .94, "BLAZE    /    P06    +    NATIVE SITL", color=TEAL, weight="bold")
    fig.text(.09, .87, "Quad X mixer response and RC interruption", size=20, weight="bold", color=INK)
    fig.text(.09, .815, "Change in the requested axis", color=MUTED, size=12)
    fig.text(.54, .815, "Mean of four normalized motor outputs", color=MUTED, size=12)
    for i, (name, version) in enumerate([("Betaflight", "2025.12.2"), ("INAV", "9.0.1")]):
        key = name.lower()
        with (folder / (key + ".csv")).open() as f:
            data = csv.reader(f)
            next(data)
            rows = [(int(k), *map(float, values)) for k, *values in data]
        result = characterize(rows)
        if any(scores[key].get(k) != v for k, v in result.items()):
            raise ValueError("Trace differs from published results")
        left, right = panels[i]
        left.set_title(f"{name}   {version}", loc="left", color=INK, weight="bold", pad=7, size=11)
        for ax in panels[i]:
            ax.spines[:].set_visible(False)
            ax.tick_params(colors=MUTED, labelsize=9, length=0, pad=6)
            ax.grid(axis="y", color="#dbe5ed", linewidth=.6)
            ax.set_axisbelow(True)
        left.axhline(0, color=MUTED, lw=.8)
        for offset, sign, color in [(-.18, "+", TEAL), (.18, "-", BLUE)]:
            values = [result["responseDelta"][source + "-" + axis + sign][j]
                      for source in ("stick", "gyro") for j, axis in enumerate(AXES)]
            left.bar([x + offset for x in range(6)], values, width=.32, color=color, label=sign + " pulse")
        left.set_xticks(range(6), ["Roll", "Pitch", "Yaw"] * 2)
        left.axvline(2.5, color="#c9d5df", lw=1)
        left.set_ylim(-.34, .34)
        for x, text in [(.24, "RC stick"), (.76, "FLU gyro")]:
            left.text(x, -.24, text, transform=left.transAxes, color=MUTED, ha="center", size=9)
        ts = [r[0] * .004 for r in rows]
        right.axvspan(18.8, 20, color="#fce5d0")
        right.axvline(18.884, ls=":", color="#915833", lw=1)
        right.step(ts, [sum(r[1:5])/4 for r in rows], where="post", label="Firmware", color="#b4502e", lw=2)
        right.step(ts, [sum(r[6:])/4 for r in rows], where="post", label="After gate", color=TEAL, lw=2, ls="--")
        right.set_xlim(18, 25.6)
        right.set_ylim(-.034, .56)
        right.text(19.4, .484, "RC gap", color="#914a20", size=9, ha="center")
        right.set_xlabel("Simulated time (s)", color=MUTED, size=9)
    for ax in panels[0]:
        ax.legend(frameon=False, loc="upper right", fontsize=8, ncols=2)
    fig.text(.09, .037, "Fixed level fixture    /    100 ms timeout from the last RC sample    /    Gate stays closed until a new session", color=MUTED, size=10)
    fig.savefig(folder / "response.png", dpi=145)
    plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    plot(parser.parse_args().folder)
