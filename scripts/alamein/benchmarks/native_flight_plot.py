"""P06 round 2 pictures: vehicle body rate on the fixed stand and in closed-loop flight.

After: recorded truth from native_flight.py (seed 7, not used for tuning). Before: the fixed
stand of native_mixer.py never integrated a vehicle, so its body rate is 0 by construction;
the shaded bands are the times that stand sent a stick command."""
import csv
from pathlib import Path

from p02 import BLUE, INK, MUTED, plt

EVIDENCE = Path(__file__).resolve().parents[3] / "documentation/alamein/evidence"
STACKS = (("betaflight", "Betaflight 2025.12.2"), ("inav", "INAV 9.0.1"))
AXES = (("x", "Roll"), ("y", "Pitch"), ("z", "Yaw"))
START_S, END_S, LIMIT = 9.5, 17.7, 145  # the doublets and the disarm; same axes on both pictures
# native_mixer.demand: six 240 ms stick pulses, 600 ms apart, from tick 1900 of 4 ms
STAND_PULSES = [((1900 + 150 * i) * .004, (1900 + 150 * i + 60) * .004, i // 2) for i in range(6)]


def grid(title, subtitle):
    fig, axes = plt.subplots(3, 2, figsize=(16, 9), dpi=100, sharex=True, sharey=True, facecolor="white")
    fig.subplots_adjust(left=.07, right=.985, top=.83, bottom=.08, hspace=.14, wspace=.05)
    fig.text(.07, .955, title, fontsize=21, fontweight="bold", color=INK)
    fig.text(.07, .915, subtitle, fontsize=13.5, color=MUTED)
    for column, (_, label) in enumerate(STACKS):
        axes[0][column].set_title(label, fontsize=14, color=INK, loc="left")
        axes[2][column].set_xlabel("Time since session start (s)", fontsize=12)
    for row, (_, label) in enumerate(AXES):
        axes[row][0].set_ylabel(f"{label} rate (deg/s)", fontsize=12)
        for axis in axes[row]:
            axis.set_xlim(START_S, END_S)
            axis.set_ylim(-LIMIT, LIMIT)
            axis.set_yticks([-100, -50, 0, 50, 100])
            axis.grid(alpha=.25, linewidth=.6)
            axis.spines[["top", "right"]].set_visible(False)
    return fig, axes


def before():
    fig, axes = grid("Before: on the fixed stand the drone never turned",
                     "No vehicle moved, so body rate is 0 by construction. The stand sent its commands at 7.6 to 10.8 s; "
                     "only the yaw ones fall in this window.")
    for row in range(3):
        for column in range(2):
            axis = axes[row][column]
            for start, stop, which in STAND_PULSES:
                if which == row:
                    axis.axvspan(start, stop, color=MUTED, alpha=.3, linewidth=0, label="Stick command sent")
            axis.plot([START_S, END_S], [0, 0], color=BLUE, linewidth=2, label="Vehicle body rate")
    handles, labels = axes[0][0].get_legend_handles_labels()
    unique = dict(zip(labels, handles))
    fig.legend(unique.values(), unique.keys(), loc="upper right", bbox_to_anchor=(.985, .895),
               ncol=2, frameon=False, fontsize=12.5)
    fig.savefig(EVIDENCE / "P06-round2-before.png", facecolor="white")


def after():
    fig, axes = grid("After: both firmwares turn the simulated drone at the commanded rate",
                     "Closed loop: Blaze physics and IMU, firmware rate loop and mixer. Software in the loop, "
                     "no hardware. Seed 7, not used for tuning; disarmed at 17.6 s.")
    for column, (name, _) in enumerate(STACKS):
        with (EVIDENCE / f"native-flight/{name}-seed7.csv").open() as source:
            rows = list(csv.DictReader(source))
        seconds = [int(r["ms"]) / 1000 for r in rows]
        for row, (letter, _) in enumerate(AXES):
            axis = axes[row][column]
            axis.plot(seconds, [float(r[f"w{letter}_dps"]) for r in rows], color=BLUE, linewidth=2,
                      label="Vehicle body rate")
            axis.plot(seconds, [float(r[f"sp_{letter}_dps"]) for r in rows], color=INK, linewidth=1.2,
                      linestyle=(0, (4, 3)), label="Commanded rate")
    fig.legend(*axes[0][0].get_legend_handles_labels(), loc="upper right", bbox_to_anchor=(.985, .895),
               ncol=2, frameon=False, fontsize=12.5)
    fig.savefig(EVIDENCE / "P06-round2-after.png", facecolor="white")


if __name__ == "__main__":
    before()
    after()
