#!/usr/bin/env python3
"""P01 capture-deadline error over 60 s of real engine time (T01.3).

Runs the Rust integration test, which steps the live sidecar session for 60,000
ticks and prints, for each 30 Hz request k: the engine time of the request the
integer clock raised, and the engine time a schedule rounded to whole steps
(one request every 33 steps) would have used. The second one is a
counterfactual. The engine never scheduled captures that way, or at all.
Writes a CSV and the P01-round2 pictures. Requires Matplotlib.
"""
import argparse
import csv
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[3]
EVIDENCE = ROOT / "documentation/alamein/evidence"
TEST = "alamein_t01_3_sixty_seconds_of_engine_time_keep_the_capture_grid"


def run_test():
    out = subprocess.run(
        ["cargo", "test", "-j2", "--locked", "--manifest-path", str(ROOT / "simulation-engine/Cargo.toml"),
         "-p", "engine-host", "--features", "autopilot", "--test", "flight_session",
         TEST, "--", "--exact", "--nocapture"],
        check=True, stdout=subprocess.PIPE, text=True).stdout
    rows = [line.split(",")[1:] for line in out.splitlines() if line.startswith("P01_CAPTURE,")]
    if len(rows) != 1800:
        raise SystemExit(f"expected 1800 requests, got {len(rows)}")
    return [(int(k), int(a), float(ta), int(b), float(tb)) for k, a, ta, b, tb in rows]


def error_ms(k, time_s):
    return (time_s - k / 30) * 1000


def plot(path, times, errors, title, note):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots(figsize=(16, 9), dpi=100, facecolor="#fcfcfb")
    ax.set_facecolor("#fcfcfb")
    ax.scatter(times, errors, s=12, color="#2a78d6", linewidths=0)
    ax.set_yscale("symlog", linthresh=1, linscale=2)
    ax.set_ylim(-1000, 2)
    ax.set_yticks([-600, -100, -10, -1, -0.5, 0, 0.5, 1])
    ax.set_yticklabels(["-600", "-100", "-10", "-1", "-0.5", "0", "0.5", "1"])
    ax.set_xlim(0, 60)
    ax.set_xlabel("Ideal capture time k/30 (s of simulated time)", fontsize=15)
    ax.set_ylabel("Request time minus ideal time (ms; linear within ±1 ms, log beyond)", fontsize=15)
    ax.tick_params(labelsize=13, colors="#52514e")
    ax.grid(color="#e4e3df", linewidth=0.8)
    ax.spines[["top", "right"]].set_visible(False)
    ax.set_title(title, fontsize=19, loc="left", pad=16)
    ax.text(0.5, 0.45, note, transform=ax.transAxes, ha="center", fontsize=15, color="#0b0b0b",
            bbox=dict(facecolor="#fcfcfb", edgecolor="#c9c8c4", pad=10))
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=EVIDENCE)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    rows = run_test()
    with (args.out / "P01-round2-capture.csv").open("w", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(("request", "clock_step", "clock_time_s", "clock_error_ms",
                         "rounded_step", "rounded_time_s", "rounded_error_ms"))
        for k, a, ta, b, tb in rows:
            writer.writerow((k, a, ta, f"{error_ms(k, ta):.6f}", b, tb, f"{error_ms(k, tb):.6f}"))
    ideal = [k / 30 for k, *_ in rows]
    before = [error_ms(k, tb) for k, _, _, _, tb in rows]
    after = [error_ms(k, ta) for k, _, ta, _, _ in rows]
    made = sum(1 for k in range(1, 3000) if 33 * k <= 60000)
    plot(args.out / "P01-round2-before.png", ideal, before,
         "Counterfactual: a 30 Hz camera rounded to every 33 ms drifts 0.6 s early in one minute",
         f"Last of 1,800 requests: {before[-1]:.0f} ms. The schedule fires {made:,} times in 60 s.\n"
         "Computed from real engine step times. Blaze never scheduled captures this way.")
    plot(args.out / "P01-round2-after.png", ideal, after,
         "Integer clock: all 1,800 requests in 60 s of engine time land within one 1 ms step",
         f"Largest error {max(after):+.3f} ms, smallest {min(after):+.3f} ms. No accumulated drift.\n"
         "The clock runs beside the engine in the T01.3 test. The host itself schedules no camera yet.")
    print(f"before last {before[-1]:.3f} ms; after min {min(after):.6f} max {max(after):.6f} ms; rounded fires {made}")


if __name__ == "__main__":
    main()
