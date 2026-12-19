"""Plot before/after hover captures and reproduce the P01 Rust contract test.

Usage: python3 scripts/alamein/benchmarks/p00_p01.py BEFORE_DIR AFTER_DIR
Use two separate capture_pair.py output directories. Requires Matplotlib and Rust.
"""

import argparse
from collections import Counter
import csv
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile

from p02 import BLUE, INK, MUTED, ROOT, TEAL, plt

OUT = ROOT / "documentation/alamein/evidence"
ENGINE = ROOT / "simulation-engine"
RUST = ENGINE / "alamein-contract"


def board(label, title, subtitle, source, caveat):
    plt.rcParams.update({"font.family": "DejaVu Sans", "text.color": INK,
                         "xtick.color": MUTED, "ytick.color": MUTED})
    fig = plt.figure(figsize=(13, 6.7), dpi=145, facecolor="white")
    fig.text(.05, .92, "BLAZE    /    ALAMEIN      •      " + label,
             color=TEAL, fontsize=10, weight="bold")
    fig.text(.05, .835, title, fontsize=23, weight="bold")
    fig.text(.05, .775, subtitle, fontsize=11, color=MUTED)
    fig.add_artist(plt.Line2D([.05, .95], [.122, .122], color="#c7d7df"))
    fig.text(.05, .063, "Source   " + source, fontsize=9.5, color=MUTED)
    fig.text(.95, .063, caveat, fontsize=9.5, ha="right", color=MUTED)
    return fig


def captured(folder):
    capture = json.loads((folder / "comparison.json").read_text(encoding="utf-8"))
    path = folder / "run1.json"
    payload = path.read_bytes()
    if (capture["status"] != "equal" or
            hashlib.sha256(payload).hexdigest() != capture["trace_comparison"]["before"]["sha256"]):
        raise ValueError(f"Unverified run pair in {folder}")
    result = json.loads(payload)["result"]
    if result["report"]["name"] != "balanced_hover" or not result["report"]["passed"]:
        raise ValueError("Expected completed balanced_hover runs")
    return result, capture["inputs"]["binary"]["sha256"], capture["commands"]["sha256"]


def hover(before, after):
    first, last = captured(before), captured(after)
    if before.samefile(after) or first[2] != last[2]:
        raise ValueError("Expected distinct captures from identical inputs")
    a, b = first[0], last[0]
    if a["channels"] != b["channels"] or a["samples"]["steps"] != b["samples"]["steps"]:
        raise ValueError("Different channels or sample schedules")
    count = len(a["samples"]["steps"])
    same = a["samples"] == b["samples"] and a["stateHash"] == b["stateHash"]
    title = "Hover telemetry matched across builds" if same else "Hover comparison detected a change"
    fig = board("P00     BASELINE", title,
                f"Balanced hover   /   {count:,} samples per run   /   "
                f"{len(a['channels'])} channels   /   Identical simulation requests",
                "Blaze engine-host  •  balanced_hover  •  run1.json from each pair",
                "Internal controller  •  Simulated vehicle")
    times, height = (a["channels"].index(k) for k in ("time", "state.position.z"))
    for x, heading, color, (data, binary, _) in [
            (.07, "Before  /  Reference build", BLUE, first),
            (.57, "After  /  Candidate build", TEAL, last)]:
        rows = data["samples"]["rows"]
        fig.text(x, .687, heading, fontsize=15, weight="bold", color=color)
        fig.text(x, .642, "Vertical position (cm)     •     Binary SHA-256   " + binary[:12],
                 fontsize=10, color=MUTED)
        ax = fig.add_axes([x, .31, .385, .29])
        ax.plot([r[times] for r in rows], [100*r[height] for r in rows], color=color, lw=2.4)
        ax.grid(axis="y", color="#dee6eb")
        ax.set(xticks=range(0, 21, 5), yticks=range(0, 41, 10), xlim=(0, 20), ylim=(-3, 40))
        ax.set_xlabel("Simulation time (s)", color=MUTED)
        ax.spines[:].set_visible(False)
        ax.tick_params(length=0, pad=6)
        error_mm = abs(data["report"]["finalAltitudeErrorM"]) * 1000
        fig.text(x, .164, f"Final error   {error_mm:.4f} mm     •     State   {data['stateHash']}",
                 fontsize=10, color=INK)
    fig.savefig(OUT / "P00.png")
    plt.close(fig)


def contract():
    flags = ["--offline", "--locked", "--quiet", "-p", "alamein-contract"]
    subprocess.run(["cargo", "test", *flags, "--test", "p01"], check=True, cwd=ENGINE)
    csv_text = subprocess.check_output(["cargo", "run", *flags, "--example", "timing_csv"],
                                       text=True, cwd=ENGINE)
    events = list(csv.DictReader(csv_text.splitlines()))
    # Exercise the exact Rust conversions from T01.2 without modifying the crate.
    source = """
        #[path = "src/frames.rs"] mod frames;
        fn main() {
            let stair = frames::EnuM([429.1924, 105.1165, 0.0]);
            println!("{:?}", [frames::NwuM(stair.0).ned().0, stair.ned().0]);
        }
    """
    with tempfile.TemporaryDirectory() as folder:
        binary = Path(folder).resolve() / ("anchor.exe" if os.name == "nt" else "anchor")
        subprocess.run(["rustc", "--edition=2021", "-Adead_code", "-", "-o", str(binary)],
                       input=source, text=True, check=True, cwd=RUST)
        wrong, corrected = json.loads(subprocess.check_output([str(binary)]))
    fig = board("P01     FRAMES AND CLOCK", "Where the Engineering stairs appear",
                "One V8 anchor in local metres. The left panel is hypothetical. "
                "The reference build did not offer an Alamein world.",
                "alamein-contract  •  frames.rs  +  timing_csv",
                "Coordinate and scheduler tests  •  No GPS measurements")
    target = (105.1165, 429.1924, 0.0)  # NED
    for x, heading, color, point in [
            (.07, "Before  /  Hypothetical mismatch", BLUE, wrong),
            (.57, "After  /  Rust frame conversion", TEAL, corrected)]:
        north, east, _ = point
        fig.text(x, .69, heading, fontsize=14, weight="bold", color=color)
        fig.text(x, .643, f"North {north:,.2f} m     •     East {east:,.2f} m", fontsize=10.5, color=MUTED)
        ax = fig.add_axes([x, .326, .385, .292])
        ax.set(xlim=(-200, 550), ylim=(0, 480), xticks=[-100, 0, 200, 400], yticks=[0, 200, 400])
        ax.set_aspect("equal", adjustable="box")
        ax.grid(color="#dee6eb")
        ax.spines[:].set_visible(False)
        ax.tick_params(length=0, pad=6, labelsize=9.5)
        ax.set_ylabel("North (m)", color=MUTED)
        ax.set_xlabel("East (m)", color=MUTED)
        ax.plot([east, target[1]], [north, target[0]], color=MUTED, ls="--", lw=1.5)
        ax.scatter(target[1], target[0], s=180, facecolor="white", edgecolor=TEAL, lw=1.7, zorder=3)
        ax.scatter(east, north, s=50, facecolor=color, edgecolor="none", zorder=4)
        ax.annotate("Stairs", (target[1], target[0]), xytext=(-15, -4), ha="right",
                    color=TEAL, textcoords="offset points", weight="bold")
        ax.text(.55, .815, f"{math.dist(point, target):.2f} m offset", transform=ax.transAxes,
                color=color, fontsize=11, weight="bold")
    steps = [0] + [int(r["tick"]) for r in events]
    gaps = Counter(y-x for x, y in zip(steps, steps[1:]))
    worst_us = max(float(r["delay_ns"]) for r in events) / 1000
    fig.text(.5, .166, f"30 Hz schedule over 60 s    /    {len(events):,} requests    /    "
             f"{gaps[33]:,} gaps of 33 ms and {gaps[34]:,} of 34 ms    /    "
             f"Peak delay {worst_us:.1f} µs", ha="center", fontsize=10.5)
    fig.savefig(OUT / "P01.png")
    plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    options = parser.parse_args()
    OUT.mkdir(exist_ok=True, parents=True)
    hover(options.before, options.after)
    contract()
