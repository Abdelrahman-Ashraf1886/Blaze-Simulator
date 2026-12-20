"""Run the P02 contact study and export complete solver traces to --out."""

import argparse
import csv
import math
import os
from pathlib import Path
import subprocess

from p02 import BLUE, INK, MUTED, ROOT, TEAL, plt

FRAME = "e tick com_z_m vz_mps speed_mps spin_rad_s tilt_deg normal_impulse_ns"
POINT = "e tick x_m y_m z_m separation_m normal_impulse_ns"
SURFACE = "surface first_landed_s penetration_m peak_tilt_deg final_tilt_deg moving_landed_ticks"
CASES = ("0", "0.5")


def read_rows(log, tag, columns):
    marker = f"P02_{tag},"
    rows = []
    for line in log.splitlines():
        if marker in line:
            fields = line.partition(marker)[2].split(",")
            row = dict(zip(columns.split(), fields, strict=True))
            if not all(math.isfinite(float(v)) for k, v in row.items() if k != "surface"):
                raise ValueError(f"Non-finite {tag} record")
            rows.append(row)
    return rows


def measure():
    run = subprocess.run([
        "cargo", "test", "--offline", "--locked", "--manifest-path",
        "simulation-engine/Cargo.toml", "-p", "engine-core", "--test", "alamein_contacts",
        "--", "--test-threads=1", "--nocapture", "impulses::", "landing_on_campus_surfaces",
    ], cwd=ROOT, env=dict(os.environ, BLAZE_CONTACT_TRACE="1"),
        stdout=subprocess.PIPE, text=True)
    if run.returncode:
        print(run.stdout[-2000:])
        run.check_returncode()
    frames = read_rows(run.stdout, "FRAME", FRAME)
    points = read_rows(run.stdout, "POINT", POINT)
    surfaces = read_rows(run.stdout, "SURFACE", SURFACE)
    if [r["surface"] for r in surfaces] != ["tile", "turf", "ramp", "stair"]:
        raise ValueError("Incomplete surface matrix")
    expected = [(e, str(i)) for e in CASES for i in range(1, 2501)]
    if [(r["e"], r["tick"]) for r in frames] != expected:
        raise ValueError("Missing or out-of-order K4 frames")
    # Cross-check the exported point stream against step totals, including
    # flight intervals with no rows. Tick indexes the end of each 1 ms step.
    totals = dict.fromkeys(expected, 0.)
    for row in points:
        totals[row["e"], row["tick"]] += float(row["normal_impulse_ns"])
    for row in frames:
        actual = totals[row["e"], row["tick"]]
        if not math.isclose(actual, float(row["normal_impulse_ns"]), rel_tol=1e-12):
            raise ValueError(f"Incomplete point stream at {row}")
    return frames, points, surfaces


def save(path, rows):
    with path.open("w", newline="", encoding="utf8") as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0].keys(), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def plot(path, frames, surfaces):
    fig = plt.figure(figsize=(12, 7.1), facecolor="white")
    fig.text(.06, .93, "BLAZE    /    NEW ALAMEIN      •      P02    /    CONTACT TRACE",
             color=TEAL, fontsize=10, weight="bold")
    fig.text(.06, .858, "How a level box turns over on rebound",
             color=INK, fontsize=23, weight="bold")
    fig.text(.06, .8, "Two 1 kg drops from 480 mm clearance. Same solver and friction. Only restitution changes.",
             color=MUTED, fontsize=11)
    ax = fig.add_axes([.085, .494, .853, .24])
    for e, color in zip(CASES, (BLUE, TEAL)):
        subset = [r for r in frames if r["e"] == e and int(r["tick"]) <= 1000]
        ax.plot([int(r["tick"]) for r in subset], [float(r["tilt_deg"]) for r in subset],
                color=color, linewidth=2.6, label=f"e = {e}")
    ax.set(xlim=(0, 1000), ylim=(-9, 191), yticks=[0, 45, 90, 135, 180])
    ax.set_ylabel("Tilt from upright (°)", color=INK)
    ax.set_xlabel("Simulation time (ms)", color=INK)
    ax.axvline(313, ls="--", color=MUTED, linewidth=1)
    ax.text(301, 133, "First impulse\n313 ms", ha="right", color=MUTED)
    ax.spines[:].set_visible(False)
    ax.tick_params(length=0, colors=MUTED)
    ax.grid(axis="y", color="#dce6eb")
    ax.legend(loc="center right", ncols=2, frameon=False)
    fig.text(.06, .35, "Four-pad landings   /   Separate 1.12 kg fixture, 100 mm clearance",
             color=INK, fontsize=14, weight="bold")
    for i, (r, label) in enumerate(zip(surfaces, ["Tile", "Rigid turf", "5° ramp", "Stair lip"], strict=True)):
        x = .06 + i * .23
        fig.text(x, .291, label, color=MUTED, fontsize=11)
        fig.text(x, .233, f"{float(r['penetration_m']) * 1000:.5f} mm", color=TEAL, fontsize=16, weight="bold")
        fig.text(x, .19, f"Peak tilt   {float(r['peak_tilt_deg']):.3f}°", color=INK, fontsize=10)
        fig.text(x, .15, f"Landed   {r['first_landed_s']} s", color=INK, fontsize=10)
    fig.text(.06, .066, "Values in mm show maximum pad penetration. Rigid synthetic surfaces, unpowered drops, 1 ms steps. No campus survey data.",
             color=MUTED, fontsize=10)
    fig.savefig(path, dpi=145)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path, help="Directory for the chart and CSV files")
    out = parser.parse_args().out
    frames, points, surfaces = measure()
    out.mkdir(parents=True, exist_ok=True)
    save(out / "frames.csv", frames)
    save(out / "points.csv", points)
    save(out / "P02-impact.csv", [r for r in points if r["tick"] == "313"])
    save(out / "P02-surfaces.csv", surfaces)
    plot(out / "P02-contact-trace.png", frames, surfaces)
    for e in CASES:
        rows = [r for r in frames if r["e"] == e]
        last = max(int(r["tick"]) for r in rows if max(float(r["speed_mps"]), float(r["spin_rad_s"])) >= .001)
        print(f"e={e}   last moving tick {last}   final tilt {float(rows[-1]['tilt_deg']):.3f} deg")
    print(f"Exported {len(frames)} steps, {len(points)} solved points and {len(surfaces)} landings")


if __name__ == "__main__":
    main()
