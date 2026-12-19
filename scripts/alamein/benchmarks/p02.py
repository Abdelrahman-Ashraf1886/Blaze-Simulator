"""Run Blaze's P02 tests and plot the measured configuration contrasts.

From the repository root, use python3 scripts/alamein/benchmarks/p02.py
with Matplotlib and a Rust toolchain with the locked dependencies cached.
"""

from pathlib import Path
import subprocess

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parents[3]
OUTPUT = ROOT / "documentation/alamein/evidence/P02.png"
INK, MUTED = "#12354b", "#456174"
BLUE, TEAL = "#32669c", "#027d70"


def measure():
    # One thread keeps nocapture lines in order. Rust prints the first row
    # after a test-name prefix, hence partition instead of startswith.
    run = subprocess.run([
        "cargo", "test", "--locked", "--offline", "--manifest-path",
        "simulation-engine/Cargo.toml", "-p", "engine-core",
        "--test", "alamein_rigid_body", "--test", "alamein_contacts",
        "--", "--nocapture", "--test-threads=1",
    ], cwd=ROOT, text=True, stdout=subprocess.PIPE)
    print(run.stdout)
    run.check_returncode()
    errors, drops = {}, {}
    for line in run.stdout.splitlines():
        fields = line.partition("P02_")[2].split(",")
        if fields[:2] == ["CSV", "free_fall"]:
            errors[int(fields[2])] = float(fields[3]) * 1000
        if fields[0] == "DROP":
            data = dict(zip(fields[2::2], fields[3::2]))
            drops[int(fields[1])] = (float(data["max_penetration_m"]) * 1000, float(data["landed_s"]))
    if set(errors) != {250, 500, 1000, 2000} or set(drops) != {1, 4}:
        raise ValueError("Incomplete P02 test output")
    return errors, drops


def plot(errors, drops):
    fig = plt.figure(figsize=(13, 6.7), dpi=145, facecolor="white")
    plt.rcParams.update({"font.family": "DejaVu Sans", "text.color": INK,
                         "xtick.color": MUTED, "ytick.color": MUTED})
    fig.text(.05, .92, "BLAZE    /    ALAMEIN      •      P02     RIGID BODY TESTS",
             color=TEAL, fontsize=10, weight="bold")
    fig.text(.05, .835, "Free fall and landing in the Blaze simulator",
             fontsize=23, weight="bold")
    fig.text(.05, .775, "Controlled numerical tests in one Rust / Rapier build. "
             "Only the step size (left) or support geometry (right) changes.", fontsize=11, color=MUTED)

    def panel(left, title, subtitle, labels, values, ticks, colors, digits):
        ax = fig.add_axes([left, .298, .388, .31])
        fig.text(left, .688, title, fontsize=15, weight="bold")
        fig.text(left, .64, subtitle, fontsize=10.5, color=MUTED)
        ax.set_yticks(ticks)
        ax.set_ylim(0, ticks[-1] * 1.18)
        ax.set_xticks(range(len(labels)), labels)
        ax.tick_params(length=0, pad=8, labelsize=10)
        for y in ticks[:-1]:
            ax.axhline(y, color="#dee6eb", linewidth=.9, zorder=0)
        ax.set_axisbelow(True)
        ax.spines[:].set_visible(False)
        bars = ax.bar(range(len(labels)), values, color=colors,
                      width=.57 if len(labels) > 2 else .47)
        ax.margins(x=.1)
        ax.bar_label(bars, fmt=f"%.{digits}f", padding=4, fontsize=11, weight="bold", color=INK)

    rates = sorted(errors)
    panel(.07, "Free fall  /  Position error (mm)",
          "2 kg block after 1 s, relative to the analytical solution",
          [f"{hz:,} Hz" for hz in rates], [errors[hz] for hz in rates],
          [0, 1, 2, 3, 4, 5], [BLUE, "#91abc2", TEAL, "#91abc2"], 3)
    panel(.57, "Landing  /  Peak penetration (mm)",
          "0.40 m initial clearance, equal mass and outer dimensions",
          ["Single skid", "Four pads"], [drops[n][0] for n in (1, 4)],
          [0, .03, .06, .09, .12], [BLUE, TEAL], 5)
    fig.text(.07, .174, f"At 1,000 Hz, position error was "
             f"{100*(1-errors[1000]/errors[250]):.1f}% lower than at 250 Hz.", fontsize=10.5)
    fig.text(.57, .174, f"Landing detected at {drops[1][1]:.3f} s (skid) and "
             f"{drops[4][1]:.3f} s (pads).", fontsize=10.5)
    fig.add_artist(plt.Line2D([.05, .95], [.122, .122], color="#c7d7df"))
    fig.text(.05, .063, "Source   engine-core/tests/alamein_rigid_body.rs  +  alamein_contacts.rs",
             fontsize=9.5, color=MUTED)
    fig.text(.95, .063, "Simulated loads only  •  No flight data", fontsize=9.5, ha="right", color=MUTED)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(OUTPUT)
    plt.close(fig)


if __name__ == "__main__":
    plot(*measure())
