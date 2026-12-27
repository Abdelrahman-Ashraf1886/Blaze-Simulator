"""S01. Repeat the 250/500/1000/2000 Hz sweeps on the stock and desktop solvers.

Each build runs three times on identical inputs. The script compares trace hashes,
writes one CSV per sweep, a JSON record and two figures. It records findings and
fails only when a run is incomplete or a repeat differs.

    python -B scripts/validation/s01_rates.py --out documentation/validation/S01/<platform>

Needs Python 3.12+, Matplotlib and a populated Cargo cache (cargo fetch --locked).
"""

import argparse
import csv
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "scripts/alamein" / p) for p in ("benchmarks", "baseline")]

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.ticker import FuncFormatter, LogLocator, NullLocator

from baseline import environment as host_environment, identity
from landing_study import CRATE, ENGINE, copy_sources, prepare
from p02 import BLUE, INK, MUTED, TEAL
from phase2 import HZ, RATE, findings, read
from research_engine import PASSES, cargo, environment

REPEATS = 3
SWEEP = "case hz metric unit value trace"
CASES = {"propulsion": ("rotor_speed_error", "charge_error"),
         "attitude": ("position_error", "tilt_error", "final_setpoint_error"),
         "position": ("position_error", "tilt_error", "final_setpoint_error")}
INPUTS = ("simulation-engine/Cargo.lock", "scripts/release/fixtures/self-check.json",
          "simulation-engine/engine-core/tests/alamein_rates.rs",
          "simulation-engine/engine-core/tests/alamein_contacts/rate.rs",
          "scripts/validation/s01_rates.py")
WORLD = "src/domain/alamein-colliders.json"


def command(workspace, *args):
    return cargo(workspace, "test", "-p", "engine-core", "--test", "alamein_rates",
                 "--test", "alamein_contacts", *args)


def rows(log):
    """Only the measured rows, without test names and timings."""
    found = [line[line.index(tag):] for line in log.splitlines()
             for tag in ("S01_RATE,", "S01_REFUSED,", "P02_RATE,") if tag in line]
    return [line for line in found if not line.startswith("P02_RATE,case,")]


def measure(workspace):
    env = environment()
    for name in ("BLAZE_AUDIT_CACHE", "BLAZE_ASSERT_LIMITS"):
        env.pop(name, None)
    subprocess.run(command(workspace, "--no-run"), cwd=ROOT, env=env, check=True)
    logs = []
    for _ in range(REPEATS):
        run = subprocess.run(command(workspace, "--", "--include-ignored", "--nocapture",
                                     "--test-threads=1", "sweep", "refuses"),
                             cwd=ROOT, env=env, text=True, stdout=subprocess.PIPE)
        if run.returncode:
            print(run.stdout[-3000:])
            run.check_returncode()
        logs.append(rows(run.stdout))
    return logs


def parse(lines):
    data = [dict(zip(SWEEP.split(), line.split(",")[1:], strict=True))
            for line in lines if line.startswith("S01_RATE,")]
    for r in data:
        r.update(hz=int(r["hz"]), value=float(r["value"]))
    refused = [line.split(",", 3)[1:] for line in lines if line.startswith("S01_REFUSED,")]
    skipped = {(case, int(hz)) for case, hz, _ in refused}
    expected = {(c, h, m) for c, metrics in CASES.items() for h in HZ for m in metrics
                if (c, h) not in skipped}
    if len(data) != len(expected) or {(r["case"], r["hz"], r["metric"]) for r in data} != expected:
        raise ValueError("Missing or repeated sweep rows")
    drops = read("\n".join(lines), "RATE", RATE, 16)
    for r in drops:
        r["failures"] = findings(r)
    return data, refused, drops


def order(data, case, metric):
    """Error ratio for each doubling of the rate. About 0.5 is first order."""
    values = [r["value"] for r in data if (r["case"], r["metric"]) == (case, metric)]
    return [b / a if a else None for a, b in zip(values, values[1:])]


def save(path, records):
    with path.open("w", newline="", encoding="utf8") as file:
        writer = csv.DictWriter(file, fieldnames=records[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(records)


def style(ax, title, unit):
    ax.set_title(title, color=INK, size=11, weight="bold", loc="left", pad=10)
    ax.set_ylabel(unit, color=MUTED, size=10)
    ax.set_xlabel("Simulation rate (Hz)", color=MUTED, size=10)
    ax.set_xscale("log", base=2)
    ax.set_xticks(HZ, [f"{h:,}" for h in HZ])
    ax.set_xlim(215, 2330)
    ax.minorticks_off()
    ax.grid(axis="y", color="#dae5eb", linewidth=.8)
    ax.set_axisbelow(True)
    ax.spines[:].set_visible(False)
    ax.tick_params(length=0, colors=MUTED, labelsize=9)


def convergence_plot(data, refused, path):
    panels = [("propulsion", "rotor_speed_error", "Rotor speed", "Worst error (rad/s)"),
              ("propulsion", "charge_error", "Battery charge", "Worst error (C)"),
              ("attitude", "position_error", "Attitude loop, position", "Worst error (mm)"),
              ("attitude", "tilt_error", "Attitude loop, tilt", "Worst error (deg)"),
              ("position", "position_error", "Position loop, position", "Worst error (mm)"),
              ("position", "tilt_error", "Position loop, tilt", "Worst error (deg)")]
    fig, axes = plt.subplots(2, 3, figsize=(13.5, 7.6), facecolor="white")
    for ax, (case, metric, title, unit) in zip(axes.T.flat, panels):
        scale = 1000 if metric == "position_error" else 1
        points = [(r["hz"], r["value"] * scale) for r in data if (r["case"], r["metric"]) == (case, metric)]
        ax.plot(*zip(*points), color=BLUE, marker="o", lw=2, ms=8)
        style(ax, title, unit)
        ax.set_yscale("log")
        ax.yaxis.set_minor_locator(NullLocator())
        if case != "propulsion":
            ax.yaxis.set_major_locator(LogLocator(subs=(1, 2, 5)))
            ax.yaxis.set_major_formatter(FuncFormatter(lambda y, _: f"{y:g}"))
        if any(c == case for c, _, _ in refused):
            ax.text(.02, .05, "250 Hz refused by the engine", transform=ax.transAxes,
                    color=MUTED, size=9)
    fig.suptitle("Error against a finer time step of the same model", x=.04, ha="left",
                 color=INK, size=16, weight="bold")
    fig.text(.04, .012, "References: propulsion 32 kHz, loops 16 kHz. Log scales. Stock solver, no contacts. "
             "Time-step error only, not accuracy against an aircraft.", color=MUTED, size=9)
    fig.tight_layout(rect=(.02, .035, 1, .95), h_pad=2.5, w_pad=2.5)
    fig.savefig(path, dpi=130)
    plt.close(fig)


def rebound_plot(drops, path):
    fig, axes = plt.subplots(1, 3, figsize=(13.5, 4.6), facecolor="white", sharey=True)
    names = {"box": "Flat box", "skid": "Single skid", "pads": "Four pads"}
    builds = (("stock", "Stock", BLUE, "o"), ("desktop", "Desktop", TEAL, "s"))
    for ax, (case, title) in zip(axes, names.items()):
        ax.axhspan(117.6, 122.4, color="#e3eaee", lw=0)
        for build, label, color, marker in builds:
            points = [(r["hz"], r["apex_m"] * 1000) for r in drops[build] if r["case"] == case]
            ax.plot(*zip(*points), color=color, marker=marker, lw=2, ms=8, label=label)
        style(ax, title, "First rebound (mm)" if case == "box" else "")
        ax.set_ylim(0, 150)
    axes[0].legend(frameon=False, loc="lower right", labelcolor=INK)
    fig.suptitle("First rebound from a 480 mm drop", x=.04, ha="left", color=INK, size=16, weight="bold")
    fig.text(.04, .02, "Restitution 0.5, so the expected rebound is 120 mm. The grey band is ±2%.",
             color=MUTED, size=9)
    fig.tight_layout(rect=(.02, .05, 1, .95), w_pad=2.5)
    fig.savefig(path, dpi=130)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, required=True)
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    host = host_environment(ROOT, {})
    builds, sweeps, drops, refusals = {}, {}, {}, {}
    for name in ("stock", "desktop"):
        with tempfile.TemporaryDirectory(prefix="blaze-s01-") as folder:
            folder = Path(folder)
            # Both builds use the same unpacked Rapier. Only desktop is edited.
            workspace = copy_sources(folder) if name == "stock" else prepare(folder, PASSES, substep=True)
            solver = hashlib.sha256()
            for source in sorted((folder / CRATE / "src").rglob("*.rs")):
                solver.update(source.relative_to(folder).as_posix().encode() + source.read_bytes())
            logs = measure(workspace)
        hashes = [hashlib.sha256("\n".join(log).encode()).hexdigest() for log in logs]
        sweeps[name], refusals[name], drops[name] = parse(logs[0])
        (out / f"{name}-rows.txt").write_text("\n".join(logs[0]) + "\n", encoding="utf8", newline="\n")
        builds[name] = {"solverSourceSha256": solver.hexdigest(), "restitutionPasses": 1 if name == "stock" else PASSES,
                        "runSha256": hashes, "repeatsEqual": len(set(hashes)) == 1}
        print(name, builds[name], flush=True)
    save(out / "sweep.csv", [dict(build=b, **r) for b, data in sweeps.items() for r in data])
    save(out / "contact.csv", [dict(build=b, **r) for b, data in drops.items() for r in data])
    convergence_plot(sweeps["stock"], refusals["stock"], out / "convergence.png")
    rebound_plot(drops, out / "rebound.png")
    record = {
        "item": "S01", "kind": "rate sweep", "environment": host,
        "profile": "release, LTO off, 16 codegen units", "features": [],
        "seed": "none, the sweeps use no random input",
        "inputs": {p: identity(ROOT / p)["sha256"] for p in INPUTS},
        "worldSha256": {WORLD: identity(ROOT / WORLD)["sha256"]}, "worldNote": "Recorded only. The sweeps do not load it.",
        "builds": builds,
        "contactFreeTracesEqualAcrossBuilds": sweeps["stock"] == sweeps["desktop"],
        "errorRatioPerDoubling": {f"{c}.{m}": order(sweeps["stock"], c, m) for c, ms in CASES.items()
                                  for m in ms if m != "final_setpoint_error"},
        "refused": {b: [dict(zip(("case", "hz", "message"), r)) for r in rs] for b, rs in refusals.items()},
        "contactFindings": {b: {f'{r["case"]}@{r["hz"]}': r["failures"] for r in rs if r["failures"]}
                            for b, rs in drops.items()},
    }
    (out / "rates.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf8", newline="\n")
    print(json.dumps({k: record[k] for k in ("contactFreeTracesEqualAcrossBuilds", "errorRatioPerDoubling",
                                            "refused", "contactFindings")}, indent=2))
    if not all(b["repeatsEqual"] for b in builds.values()):
        raise SystemExit("Repeated runs differ")


if __name__ == "__main__":
    main()
