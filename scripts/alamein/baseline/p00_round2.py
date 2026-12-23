#!/usr/bin/env python3
"""P00 hover pair pictures. Each input is a capture_pair.py output folder, one
made with the engine built at tag before-p00-p08 and one with this revision.
Requires Matplotlib."""
import argparse
import csv
import json
from pathlib import Path

EVIDENCE = Path(__file__).resolve().parents[3] / "documentation/alamein/evidence"


def load(folder):
    runs = [json.loads((folder / f"run{i}.json").read_text())["result"] for i in (1, 2)]
    samples = runs[0]["samples"]
    names = runs[0]["channels"]
    index = names.index("state.com.z")
    return dict(steps=samples["steps"], rows=samples["rows"], z=[row[index] for row in samples["rows"]],
                channels=names, hashes=[r["report"]["finalStateHash"] for r in runs])


def plot(path, run, title, note):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots(figsize=(16, 9), dpi=100, facecolor="#fcfcfb")
    ax.set_facecolor("#fcfcfb")
    ax.plot([s / 1000 for s in run["steps"]], run["z"], color="#2a78d6", linewidth=2)
    ax.set_xlim(0, 20)
    ax.set_xlabel("Simulated time (s)", fontsize=15)
    ax.set_ylabel("Height of the centre of mass, world z (m)", fontsize=15)
    ax.tick_params(labelsize=13, colors="#52514e")
    ax.grid(color="#e4e3df", linewidth=0.8)
    ax.spines[["top", "right"]].set_visible(False)
    ax.set_title(title, fontsize=19, loc="left", pad=16)
    ax.text(0.65, 0.5, note, transform=ax.transAxes, ha="center", fontsize=15,
            bbox=dict(facecolor="#fcfcfb", edgecolor="#c9c8c4", pad=10))
    return fig, ax, plt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--out", type=Path, default=EVIDENCE)
    args = parser.parse_args()
    before, after = load(args.before), load(args.after)
    same = (before["channels"], before["steps"], before["rows"]) == (after["channels"], after["steps"], after["rows"])
    cells = f"{len(after['rows']):,} samples x {len(after['channels'])} channels"
    notes = {
        "before": f"Tag before-p00-p08. {cells}.\nFinal state hash of two runs: {', '.join(before['hashes'])}.",
        "after": f"This revision. {cells}.\nFinal state hash of two runs: {', '.join(after['hashes'])}.\n"
                 + ("Every sample equals the tag build." if same else "SAMPLES DIFFER FROM THE TAG BUILD."),
    }
    titles = {
        "before": "Before: the reference balanced_hover run repeats exactly at tag before-p00-p08",
        "after": "After: the balanced_hover trace is unchanged, sample for sample" if same
                 else "After: the hover trace changed",
    }
    low = min(before["z"] + after["z"])
    high = max(before["z"] + after["z"])
    pad = 0.05 * (high - low)
    for name, run in (("before", before), ("after", after)):
        fig, ax, plt = plot(args.out / f"P00-round2-{name}.png", run, titles[name], notes[name])
        ax.set_ylim(low - pad, high + pad)
        fig.tight_layout()
        fig.savefig(args.out / f"P00-round2-{name}.png")
        plt.close(fig)
    with (args.out / "P00-round2-hover.csv").open("w", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(("step", "com_z_m_tag", "com_z_m_revision"))
        writer.writerows(zip(after["steps"], before["z"], after["z"], strict=True))
    print(json.dumps(dict(samplesEqual=same, before=before["hashes"], after=after["hashes"])))


if __name__ == "__main__":
    main()
