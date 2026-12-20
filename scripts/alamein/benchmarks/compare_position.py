"""Compare Offboard PID, sliding mode and super-twisting on fresh PX4 runs."""
import argparse
import json
from pathlib import Path

from p02 import BLUE, TEAL, MUTED, INK, plt
from phase5 import require
from px4_square import run
from px4_score import score


def compare(root, out, px4=None):
    out.mkdir(exist_ok=True, parents=True)
    cases = [("pid", "PID", BLUE), ("smc", "SMC", TEAL), ("stsmc", "ST-SMC", "#b84b29")]
    metrics = {}
    fig, axes = plt.subplots(3, 1, figsize=(11, 7.8), sharex=True, sharey=True)
    fig.patch.set_facecolor("#f6f9fb")
    fig.subplots_adjust(left=.09, bottom=.125, right=.965, top=.84, hspace=.18)
    fig.text(.09, .945, "BLAZE    /    P06     +     PX4 SITL 1.16.0", color=TEAL, weight="bold")
    fig.text(.09, .884, "3D tracking error on the same 10 m square", color=INK, fontsize=21, weight="bold")
    expected = None
    for ax, (key, label, color) in zip(axes, cases, strict=True):
        folder = root / key
        if px4:
            run(px4, folder, "reference", False, key)
        require(json.loads((folder / "run.json").read_text())["law"] == key, "Controller mismatch")
        model = json.loads((folder / "model.json").read_text())
        if expected is None:
            expected = model
        require(model == expected, "Plant, environment or sensors differ")
        destination = out / key
        destination.mkdir(exist_ok=True)
        result, (t, _, _, _, error) = score(folder, destination, False)
        metrics[key] = result
        ix = (t >= 0) & (t < 96)
        ax.plot(t[ix], error[ix], color=color, lw=1.5)
        for a, b in [(8,28), (40,45), (57,62), (74,79), (91,96)]:
            ax.axvspan(a, b, color="#e6eef3", zorder=-1)
        ax.set_xlim(0, 96)
        ax.set_ylim(0, .55)
        ax.set_ylabel("Error (m)", color=MUTED)
        ax.grid(axis="y", color="#d5dfe7", lw=.65)
        ax.spines[:].set_visible(False)
        ax.tick_params(colors=MUTED, labelsize=9, length=0, pad=6)
        ax.text(.98, .81, f"{label}     RMSE  {result['routeRmseM']:.3f} m", transform=ax.transAxes,
                ha="right", color=color, weight="bold", fontsize=12)
    axes[-1].set_xlabel("Route time (s)")
    fig.text(.09, .026, "One run per law   /   Shading indicates holds   /   EKF2 feedback   /   Common PX4 velocity, attitude and rate loops",
             color=MUTED, fontsize=10)
    fig.savefig(out / "comparison.png", dpi=140)
    plt.close(fig)
    (out / "metrics.json").write_text(json.dumps(metrics, indent=2) + "\n")
    print({name: r["routeRmseM"] for name, r in metrics.items()})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--px4", type=Path, help="Supply the PX4 build to run fresh trials, omit to rescore")
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    compare(args.runs, args.out, args.px4)
