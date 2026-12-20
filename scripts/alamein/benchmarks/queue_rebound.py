"""Reproduce the P01 delayed queue and P02 K4 impact measurements offline."""

import argparse
import csv
import math
import subprocess
from pathlib import Path

from p02 import BLUE, INK, MUTED, ROOT, TEAL, plt

OUTPUT = ROOT / "documentation/alamein/evidence"
AMBER = "#ad4c15"
QUEUE = "index session incoming_ms incoming_z_m retained_ms retained_z_m".split()
IMPACT = ("support incident_J peak_returned_J apex_m ideal_m penetration_m "
          "first_landed_s moving_landed_ticks peak_tilt_deg").split()


def measure(package, target, name, prefix, columns, keys, *options):
    cmd = ["cargo", "test", "--locked", "--offline", "--manifest-path",
           "simulation-engine/Cargo.toml", "-p", package, *options, "--test",
           target, name, "--", "--exact", "--nocapture", "--test-threads=1"]
    log = subprocess.run(cmd, cwd=ROOT, text=True, stdout=subprocess.PIPE)
    print(log.stdout)
    log.check_returncode()
    rows = []
    for line in log.stdout.splitlines():
        if prefix in line:
            fields = line.partition(prefix)[2].split(",")
            row = dict(zip(columns, fields, strict=True))
            if not all(math.isfinite(float(row[k])) for k in columns[1:]):
                raise ValueError(f"Non-finite measurement in {line}")
            rows.append(row)
    if [r[columns[0]] for r in rows] != keys:
        raise ValueError(f"Incomplete measurements for {name}")
    return rows


def save(directory, name, rows, fig):
    with (directory / (name + ".csv")).open("w", newline="", encoding="utf8") as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    fig.savefig(directory / (name + ".png"), dpi=145)
    plt.close(fig)


def chart(tag, title, subtitle):
    fig = plt.figure(figsize=(12, 6.25), facecolor="white")
    fig.text(.055, .913, "BLAZE    /    NEW ALAMEIN      •      " + tag,
             fontsize=10, weight="bold", color=TEAL)
    fig.text(.055, .824, title, fontsize=22, weight="bold", color=INK)
    fig.text(.055, .761, subtitle, fontsize=11, color=MUTED)
    return fig


def axes(fig, left, title, labels, ticks):
    ax = fig.add_axes([left, .28, .38, .33])
    fig.text(left, .666, title, color=INK, fontsize=13, weight="bold")
    ax.set_xticks(range(len(labels)), labels)
    ax.set_yticks(ticks)
    ax.spines[:].set_visible(False)
    ax.tick_params(length=0, labelsize=10, colors=MUTED, pad=7)
    ax.set_axisbelow(True)
    ax.grid(axis="y", color="#dce6eb")
    return ax


def queue_chart(rows):
    fig = chart("P01    /    GPS", "Which GPS reading survives a delayed queue?",
                "Same seven packets at simulation time 1,000 ms. The vertical axis shows the acquisition time in ms.")
    for left, label, field, color in [
        (.09, "Before   /   Keep every arrival", "incoming_ms", BLUE),
        (.575, "After   /   Keep newer fixes in session 42", "retained_ms", TEAL),
    ]:
        times = [int(r[field]) for r in rows]
        x = range(len(times))
        ax = axes(fig, left, label, ["1", "2", "3", "4", "5*", "6", "7"], [0, 200, 400, 600, 800])
        ax.set_ylim(-80, 990)
        ax.plot(x, times, "o-", color=color, linewidth=2, markersize=7)
        ax.set_xlabel("Arrival order", color=MUTED, labelpad=9)
        for i, value in enumerate(times):
            ax.text(i, value + 65, str(value), ha="center", weight="bold", color=color)
    fig.text(.055, .112, "* Packet 5 came from session 41. The cursor also skipped two older fixes and one duplicate.",
             fontsize=11, color=INK)
    fig.text(.055, .055, "Source   engine-host  •  Seed 721  •  Real sidecar samples, deliberately reordered in the test client. Both policies use the same build.",
             fontsize=9.5, color=MUTED)
    return fig


def impact_chart(rows):
    fig = chart("P02    /    K4", "Rebound depends on contact geometry",
                "Unpowered drop from 480 mm at 1 kHz. Friction 0.5 and restitution 0.5. Each group uses the same solver.")
    labels = ["Point", "Flat box", "Skid", "Four pads"]
    for left, title, fields, ticks, ymax in [
        (.09, "Before and after impact   /   Energy (J)", ["incident_J", "peak_returned_J"], range(0, 7, 2), 6.4),
        (.575, "First rebound   /   Height (mm)", ["apex_m"], [0, 40, 80, 120], 150),
    ]:
        ax = axes(fig, left, title, labels, ticks)
        ax.set_ylim(0, ymax)
        for j, field in enumerate(fields):
            energy = field != "apex_m"
            values = [float(r[field]) * (1 if energy else 1000) for r in rows]
            bars = ax.bar([i + (.36 * j - .18 if energy else 0) for i in range(4)], values,
                          width=.33 if energy else .55, color=BLUE if field == "incident_J" else TEAL)
            ax.bar_label(bars, fmt="%.2f" if energy else "%.1f", padding=4, color=INK, weight="bold")
        if len(fields) == 2:
            fig.text(left, .17, "Before • incident", color=BLUE, weight="bold")
            fig.text(left + .15, .17, "After • peak returned", color=TEAL, weight="bold")
        else:
            ax.axhline(float(rows[0]["ideal_m"]) * 1000, color=AMBER, linestyle="--", linewidth=1.3)
            fig.text(left, .17, "Dashed line • ideal vertical rebound, 120 mm", color=AMBER, weight="bold")
    fig.text(.055, .102, "Energy includes rotation and potential relative to the upright resting centre of mass. Point and box weigh 1 kg, skid and pads 1.12 kg.",
             fontsize=10, color=INK)
    fig.text(.055, .046, "Source   engine-core  •  Synthetic loads on a flat surface  •  Before and after refer to the impact in each simulation.",
             fontsize=9.5, color=MUTED)
    return fig


def audit(rows):
    # Diagnostic accuracy gates, separate from the Rust passivity checks.
    allowance = math.sqrt(2 * 9.80665 * .48) * .001 / .48
    for r in rows:
        name = r["support"]
        if abs(float(r["apex_m"]) / float(r["ideal_m"]) - 1) > .02:
            yield f"{name}: rebound height outside 2% of ideal"
        if float(r["peak_returned_J"]) / float(r["incident_J"]) > .25 + allowance:
            yield f"{name}: returned energy above e² plus one impact step"
        if int(r["moving_landed_ticks"]):
            yield f"{name}: motion during {r['moving_landed_ticks']} landed ticks"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=OUTPUT)
    parser.add_argument("--strict", action="store_true", help="Exit 1 for any open K4 accuracy gate")
    args = parser.parse_args()
    queue = measure("engine-host", "flight_session",
                    "alamein_gps_timing_survives_display_rate_changes_and_rejects_old_sessions",
                    "P01_QUEUE,", QUEUE, list(map(str, range(7))), "--features", "autopilot")
    drops = measure("engine-core", "alamein_contacts", "rebound_energy_and_landing",
                    "P02_BOUNCE,", IMPACT, ["point", "box", "skid", "pads"])
    args.out.mkdir(parents=True, exist_ok=True)
    save(args.out, "P01-queue", queue, queue_chart(queue))
    save(args.out, "P02-rebound", drops, impact_chart(drops))
    failures = list(audit(drops))
    for failure in failures:
        print("OPEN", failure)
    if failures and args.strict:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
