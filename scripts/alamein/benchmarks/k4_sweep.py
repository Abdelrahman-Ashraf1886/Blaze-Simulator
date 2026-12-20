"""Export the K4 box experiment. Run with --out DIR from a locked Rust checkout."""

import argparse
import csv
from itertools import product
import math
from pathlib import Path
import subprocess

from p02 import BLUE, INK, MUTED, ROOT, TEAL, plt

COLUMNS = ("clearance_m e passes impact_tick apex_m ideal_m max_error_mps "
           "kinetic_ratio tilt_deg spin_rad_s peak_mechanical_ratio lateral_mps").split()
HEIGHTS = (.12, .48, 1.92)
COEFFICIENTS = (.2, .5, .8)
PASSES = (1, 2, 4, 8, 16, 32)


def parse(log, *, coupled=False):
    """Check that every reported pass belongs to the same impact as its control."""
    data = {}
    tag = "P02_COUPLED," if coupled else "P02_K4,"
    passes = (32,) if coupled else PASSES
    for line in log.splitlines():
        _, marker, tail = line.partition(tag)
        if not marker:
            continue
        fields = tail.split(",")
        row = dict(zip(COLUMNS, map(float, fields), strict=True))
        if any(not math.isfinite(v) or v < 0 for v in row.values()):
            raise ValueError(f"Invalid K4 measurement: {line}")
        for name in ("passes", "impact_tick"):
            if not row[name].is_integer() or row[name] < 1:
                raise ValueError(f"Invalid {name}: {line}")
            row[name] = int(row[name])
        h, e = row["clearance_m"], row["e"]
        key = (h, e, row["passes"])
        if key in data:
            raise ValueError(f"Duplicate K4 result: {key}")
        if row["tilt_deg"] > 180 or not math.isclose(row["ideal_m"], h * e**2, rel_tol=1e-7):
            raise ValueError(f"Check angle or height units: {line}")
        data[key] = row

    if set(data) != set(product(HEIGHTS, COEFFICIENTS, passes)):
        raise ValueError(f"Incomplete or unexpected {tag} matrix")
    for h, e in product(HEIGHTS, COEFFICIENTS):
        if len({data[h, e, p]["impact_tick"] for p in passes}) != 1:
            raise ValueError(f"Unmatched impact times for {h} m, e={e}")
    return data


def plot(data, coupled, path):
    fig = plt.figure(figsize=(13, 6.6), facecolor="white")
    fig.text(.05, .917, "BLAZE    /    NEW ALAMEIN      •      P02    /    K4",
             fontsize=10, color=TEAL, weight="bold")
    fig.text(.05, .83, "Flat-box rebound after one and 32 restitution passes",
             fontsize=22, weight="bold", color=INK)
    fig.text(.05, .765, "Before   /   Rapier, 1 pass", color=BLUE, fontsize=11, weight="bold")
    fig.text(.30, .765, "After   /   32 passes with friction correction at first impact (isolated replay)", color=TEAL, fontsize=11, weight="bold")

    fig.text(.05, .66, "First apex as a percentage of the ideal height", fontsize=13, weight="bold", color=INK)
    ax = fig.add_axes([.083, .322, .465, .266])
    ax.set_axisbelow(True)
    ax.spines[:].set_visible(False)
    ax.grid(axis="y", color="#dce6eb")
    ax.tick_params(length=0, colors=MUTED, pad=7)
    ax.set_xticks(range(9), [f"{e:.1f}" for _ in HEIGHTS for e in COEFFICIENTS])
    ax.set_xlim(-.6, 8.6)
    ax.set_yticks([0, 25, 50, 75, 100], ["0", "25", "50", "75", "100%"])
    for x in [2.5, 5.5]:
        ax.axvline(x, color="#dce6eb", lw=1)
    for i, h in enumerate(HEIGHTS):
        ax.text(i * 3 + 1, -.37, f"{h * 1000:.0f} mm", ha="center",
                transform=ax.get_xaxis_transform(), color=INK, weight="bold")
    for passes, shift, color in [(1, -.19, BLUE), (32, .19, TEAL)]:
        source = data if passes == 1 else coupled
        rows = [source[h, e, passes] for h, e in product(HEIGHTS, COEFFICIENTS)]
        ax.bar([i + shift for i in range(9)], [100 * r["apex_m"] / r["ideal_m"] for r in rows],
               width=.34, color=color)
    ax.set_ylim(0, max(112, ax.get_ylim()[1]))
    ax.axhline(100, linestyle="--", color=INK, lw=1)
    fig.text(.083, .142, "Restitution e grouped by drop clearance h. Dashed line = e²h.", fontsize=10, color=MUTED)

    fig.text(.608, .66, "Reference drop   /   480 mm, e = 0.5", fontsize=13, weight="bold", color=INK)
    for x, label, color in [(.835, "Before", BLUE), (.95, "After", TEAL)]:
        fig.text(x, .584, label, ha="right", fontsize=11, weight="bold", color=color)
    metrics = [
        ("First apex (mm)", "apex_m", 1000, ".2f"),
        ("Tilt at apex (°)", "tilt_deg", 1, ".3f"),
        ("Spin (rad/s)", "spin_rad_s", 1, ".3g"),
        ("Corner error (m/s)", "max_error_mps", 1, ".3g"),
        ("Peak energy (%)", "peak_mechanical_ratio", 100, ".2f"),
        ("Lateral speed (m/s)", "lateral_mps", 1, ".3f"),
    ]
    for i, (label, field, scale, fmt) in enumerate(metrics):
        y = .514 - i * .066
        fig.text(.608, y, label, fontsize=10.5, color=INK)
        for x, p, color in [(.835, 1, BLUE), (.95, 32, TEAL)]:
            source = data if p == 1 else coupled
            value = source[.48, .5, p][field] * scale
            fig.text(x, y, format(value, fmt), fontsize=11, weight="bold", ha="right", color=color)

    fig.add_artist(plt.Line2D([.05, .95], [.107, .107], color="#dce6eb"))
    fig.text(.05, .05, "Corner error, spin and lateral speed are measured at impact. Peak mechanical energy through the first apex is relative to incident energy.",
             color=MUTED, fontsize=10)
    fig.savefig(path, dpi=145)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="Output directory")
    out = parser.parse_args().out
    run = subprocess.run([
        "cargo", "test", "--release", "--offline", "--locked", "--manifest-path",
        "simulation-engine/Cargo.toml", "-p", "engine-core", "--lib", "k4_iterative_matrix",
        "--", "--nocapture", "--test-threads=1",
    ], cwd=ROOT, text=True, stdout=subprocess.PIPE)
    print(run.stdout)
    run.check_returncode()
    data = parse(run.stdout)
    coupled = parse(run.stdout, coupled=True)
    for key, result in coupled.items():
        if result["impact_tick"] != data[key]["impact_tick"]:
            raise ValueError(f"Unmatched friction replay for {key}")
    out.mkdir(parents=True, exist_ok=True)
    with (out / "P02-sweep.csv").open("w", newline="", encoding="utf8") as stream:
        writer = csv.DictWriter(stream, fieldnames=["mode", *COLUMNS], lineterminator="\n")
        writer.writeheader()
        for key in sorted(data):
            mode = "rapier" if key[2] == 1 else "normal"
            writer.writerow(dict(mode=mode, **data[key]))
            if key in coupled:
                writer.writerow(dict(mode="coupled", **coupled[key]))
    plot(data, coupled, out / "P02-sweep.png")
    # Existing P02 tolerance scaled to each clearance. Passing this early
    # check cannot establish the full drop's energy bound.
    for h, e in product(HEIGHTS, COEFFICIENTS):
        limit = e**2 + math.sqrt(2 * 9.80665 * h) * .001 / h
        for mode, results in [("normal", data), ("coupled", coupled)]:
            ratio = results[h, e, 32]["peak_mechanical_ratio"]
            if ratio > limit:
                print(f"OPEN {mode} h={h} e={e}: energy {ratio:.6f} exceeds {limit:.6f}")


if __name__ == "__main__":
    main()
