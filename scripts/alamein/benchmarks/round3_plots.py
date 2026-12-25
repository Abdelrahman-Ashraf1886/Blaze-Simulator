"""Before and after pictures of checkpoint 29, from recorded runs."""
import argparse
import json

import numpy as np

from p02 import BLUE, INK, MUTED, TEAL, plt
from round2_plots import EVIDENCE, RED, figure, table, tidy

DATA = EVIDENCE


def drift():
    flights = json.loads((DATA / "P05-px4-receiver.json").read_text())
    for name, mode in (("before", "receiver"), ("after", "rtk")):
        old = name == "before"
        run = flights[f"{mode}:1234"]
        fig = figure(f"{name.upper()}  ·  P05  ·  {'standard GPS' if old else 'RTK GPS'}, seed 1234",
                     f"{'The failed flight: the drone really moved' if old else 'Same seed with RTK: the largest drift is'} "
                     f"{run['peakTrueWanderPerAxisM']:.2f} m{' off its path' if old else ''}",
                     f"Limit fixed before flying: {run['wanderLimitM']:.2f} m. PX4 v1.16.0 software in the loop, no hardware.")
        trace = table(f"P05-px4-{mode}-1234.csv")
        col = lambda k: np.array([float(r[k]) for r in trace])
        a = fig.add_axes([.06, .10, .40, .66])
        square = np.array([(0, 0), (0, 10), (10, 10), (10, 0), (0, 0)])
        a.plot(*square.T, "--", color=INK, lw=1.4, label="Commanded")
        a.plot(col("px4_east_m"), col("px4_north_m"), color=TEAL, lw=1.6, label="Where PX4 thought it was")
        a.plot(col("true_east_m"), col("true_north_m"), color=BLUE, lw=2.2, label="Where it really was")
        a.set(xlim=(-3, 13), ylim=(-3, 14.5))
        a.set_aspect("equal")
        tidy(a, "10 m square, 3 m high", "East (m)", "North (m)")
        a.legend(frameon=False, loc="upper left", fontsize=11)
        b = fig.add_axes([.55, .10, .40, .66])
        t = col("route_s")
        for axis, color in (("east", BLUE), ("north", TEAL)):
            b.plot(t, col(f"true_{axis}_m") - col(f"px4_{axis}_m"), color=color, lw=2, label=axis.capitalize())
        for s in (-1, 1):
            b.axhline(s * run["wanderLimitM"], color=RED, lw=1.2, ls="--")
        b.text(2, run["wanderLimitM"] + .06, "Limit", color=RED, size=12)
        b.set(xlim=(0, 96), ylim=(-3, 3))
        tidy(b, "Real position minus PX4 position", "Time on route (s)", "Drift (m)")
        b.legend(frameon=False, loc="lower left", ncol=2, fontsize=11)
        fig.savefig(EVIDENCE / f"P05-round3-{name}.png", dpi=100)
        plt.close(fig)


def wall():
    rows, report = table("P04-wall.csv"), json.loads((DATA / "P04-wall.json").read_text())
    t = np.array([float(r["time_s"]) for r in rows])
    current = report["hoverCurrentA"]
    for name, on in (("before", "off"), ("after", "on")):
        old = name == "before"
        fig = figure(f"{name.upper()}  ·  P04  ·  wall and neighbouring rotors",
                     "A wall did nothing, and rotors ignored each other" if old else
                     f"A wall pulls the drone in, and hover needs {report['extraCurrentPct']:.1f}% more current",
                     f"Survey quad holding height and level attitude, nearest hubs {report['gapM']:.2f} m from the wall. Simulation, not measured on this drone.")
        a = fig.add_axes([.06, .10, .52, .66])
        for case, color, label in (("wall", BLUE, "Beside one wall"), ("corridor", TEAL, "Between two walls"), ("open", MUTED, "Open space")):
            y = np.array([float(r[f"{case}_{on}_x_m"]) for r in rows])
            use = (y - y[0] <= report["reachM"]) & (t <= (report["reachS"] if case == "wall" and not old else 6))
            a.plot(t[use], 100 * (y - y[0])[use], color=color, lw=4 if case == "corridor" else 2.2, alpha=.6 if case == "corridor" else 1, label=label)
        if not old:
            a.text(report["reachS"] + .1, 100 * report["reachM"] - 1.6, f"Drawing stops 1.2 rotor radii from the wall.\nWith position hold it moves at most {100 * report['positionHoldMaxM']:.0f} cm.", size=12, color=INK)
        a.set(xlim=(0, 6), ylim=(-3, 30))
        tidy(a, "Motion toward the wall", "Time (s)", "Distance (cm)")
        a.legend(frameon=False, loc="upper left", fontsize=12)
        b = fig.add_axes([.68, .10, .27, .66])
        b.bar([0], [current[on]], width=.5, color=MUTED if old else BLUE)
        b.text(0, current[on] + .15, f"{current[on]:.2f} A", ha="center", size=16, color=INK, weight="bold")
        b.set(xlim=(-.8, .8), ylim=(0, 9), xticks=[])
        b.set_axisbelow(True)
        tidy(b, "Battery current in hover", "", "Current (A)")
        fig.savefig(EVIDENCE / f"P04-round3-{name}.png", dpi=100)
        plt.close(fig)


def landing():
    report = json.loads((DATA / "P07/conditions.json").read_text())["landings"]
    names = {"cold-calm": "Cold, calm", "hot-clock": "Warm restart", "heat-hot": "Warm restart,\nheat model", "heat-fast": "Warms 2x\nfaster",
             "cold-wind3": "Wind 3 m/s", "heat-hot-wind3": "Warm,\nwind 3 m/s", "cold-wind6": "Wind 6 m/s"}
    for name, key in (("before", "uncorrected"), ("after", "corrected")):
        old = name == "before"
        fig = figure(f"{name.upper()}  ·  P07  ·  landing without GPS",
                     "Without the gyro correction it lands 8 to 20 m away" if old else
                     "With it, calm landings are within 0.5 m. Wind still carries the drone",
                     "Red marks are the limits fixed before flying: 0.5 m plus the distance wind can push it. ArduCopter 4.7.3 software, no hardware.")
        a = fig.add_axes([.06, .16, .89, .62])
        for i, (case, label) in enumerate(names.items()):
            value = report[case][key]["touchdownOffsetM"]
            a.bar(i, value, width=.6, color=MUTED if old else BLUE)
            limit = report[case]["corrected"]["limitM"]
            near = -.3 < limit - value < 1.4  # Keep the number off the limit mark.
            a.text(i, (limit if near else value) + .25, f"{value:.2f} m", ha="center", size=13, color=INK, weight="bold")
            a.plot([i - .38, i + .38], [limit] * 2, color=RED, lw=2.5)
        a.set(xlim=(-.6, len(names) - .4), ylim=(0, 22), axisbelow=True)
        tidy(a, "Distance from launch at touchdown", "", "Distance (m)")
        a.set_xticks(range(len(names)), names.values(), fontsize=12)
        fig.savefig(EVIDENCE / f"P07-round3-{name}.png", dpi=100)
        plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("which", choices=["drift", "wall", "landing"], nargs="+")
    for which in parser.parse_args().which:
        dict(drift=drift, wall=wall, landing=landing)[which]()
