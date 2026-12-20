"""P02 comparison of measured pad-order drift and friction limits."""

from itertools import permutations
import math
from statistics import median

from p02 import BLUE, TEAL, INK, MUTED, plt

VARIANTS = {
    "stock": ("Stock", "Rapier 0.36.1", BLUE, "o"),
    "coupled": ("Before", "32 passes, full-step budget", "#a15014", "s"),
    "substep": ("After", "32 passes, substep budget", TEAL, "D"),
}
CASES = {"box": "Flat box", "skid": "Skid", "pads": "Four pads", "slide": "Slide", "tilt": "Tilt"}
GRID = "#dae5eb"


def plot(orders, budgets, path):
    """Display one point per permutation and one pair of counts per landing."""
    ids = ["".join(p) for p in permutations("0123")]
    drifts = {(r["variant"], r["order"]): 1000 * r["drift_m"] for r in orders}
    limits = {(r["variant"], r["case"]): r for r in budgets}
    if (len(orders) != len(drifts) or set(drifts) != {(v, i) for v in VARIANTS for i in ids}
            or len(budgets) != len(limits) or set(limits) != {(v, c) for v in VARIANTS for c in CASES}
            or not all(math.isfinite(d) and d >= 0 for d in drifts.values())):
        raise ValueError("Invalid or incomplete contact comparison")

    fig = plt.figure(figsize=(14, 9.4), facecolor="white")

    def label(x, y, text, size=11, color=INK, bold=False, align="left"):
        fig.text(x, y, text, fontsize=size, color=color, weight="bold" if bold else "normal",
                 ha=align, va="center")

    label(.048, .956, "BLAZE    /    NEW ALAMEIN      •      P02    /    CONTACT SOLVER", 10, TEAL, True)
    label(.048, .9, "How much does pad order change the landing?", 22, INK, True)
    label(.048, .85, "480 mm drop   •   Identical mass, inertia and four-pad footprint   •   "
          "24 orders of the collision shapes per solver", 11, MUTED)
    use_log = min(drifts.values()) > 0 and max(drifts.values()) > 20 * min(drifts.values())
    scale = "log scale" if use_log else "linear scale"
    label(.048, .724, f"Horizontal drift from impact to 2.5 s  (mm, {scale})", 12, INK, True)

    ax = fig.add_axes([.095, .513, .855, .178])
    ax.spines[:].set_visible(False)
    ax.grid(axis="y", color=GRID, linewidth=.8)
    ax.tick_params(which="both", length=0, pad=6, labelsize=9, colors=MUTED)
    ax.set_xticks(range(len(ids)), ids, rotation=45, ha="right", rotation_mode="anchor")
    ax.set_xlim(-.7, len(ids) - .3)
    if use_log:
        ax.set_yscale("log")
        first = math.floor(math.log10(min(drifts.values())))
        last = math.ceil(math.log10(max(drifts.values())))
        ticks = [10.0 ** p for p in range(first, last + 1)]
        ax.set_yticks(ticks, [f"{t:g}" for t in ticks])
        ax.set_ylim(ticks[0] / 1.25, ticks[-1] * 1.25)
    else:
        ax.set_ylim(0, max(drifts.values()) * 1.1 or 1)

    label(.048, .395, "Friction impulses over the limit", 13, INK, True)
    fields = ("checks", "cache_violations", "net_violations")
    for j, (variant, (name, detail, color, marker)) in enumerate(VARIANTS.items()):
        values = [drifts[variant, i] for i in ids]
        ax.scatter([k + (j - 1) * .19 for k in range(len(ids))], values,
                   marker=marker, s=29, color=color, zorder=3, clip_on=False)
        x = .058 + .302 * j
        fig.add_artist(plt.Line2D([x], [.801], color=color, marker=marker, markersize=6))
        label(x + .015, .801, f"{name}   /   {detail}", 10.5, color, True)
        label(x + .015, .769, f"Median {median(values):.2f} mm     Max {max(values):.2f} mm",
              10, MUTED)

        centre = .307 + .253 * j
        label(centre, .343, name, 12, color, True, "center")
        rows = [limits[variant, case] for case in CASES]
        for k, (title, field) in enumerate(zip(("Checks", "Cache", "Net"), fields)):
            right = centre + .079 * (k - 1) + .023
            label(right, .306, title, 10, MUTED, align="right")
            counts = [int(r[field]) for r in rows]
            for i, count in enumerate([*counts, sum(counts)]):
                label(right, .266 - i * .034, f"{count:,}", 10.5, color if k and count else INK,
                      i == len(rows) or bool(k and count), "right")

    for i, case in enumerate([*CASES.values(), "Total"]):
        label(.048, .266 - i * .034, case, 10.5, INK, i == len(CASES))
    for y in (.287, .116):
        fig.add_artist(plt.Line2D([.048, .95], [y, y], lw=1, color=GRID))
    label(.048, .043, "Cache counts last-substep violations. Net counts full-step violations. "
          "Both 32-pass variants are isolated experiments.", 10, MUTED)
    fig.savefig(path, dpi=145)
    plt.close(fig)
