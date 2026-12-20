"""Matched stock and experimental Rapier landings from the P02 Rust trace."""

import math

from p02 import BLUE, INK, MUTED, TEAL, plt

CASES = {"box": "Flat box", "skid": "Single skid", "pads": "Four pads"}
VARIANTS = {"stock": ("Before", BLUE, "--"), "candidate": ("After", TEAL, "-")}
GRID = "#dae5eb"
IDEAL = "#aa5515"
START, END = 250, 1000  # Each recorded simulation tick spans 1 ms.


def plot(frames, cases, path, passes):
    """Compare the vertical drops on common scales, with full-run detector data."""
    summaries = {(r["case"], r["variant"]): r for r in cases}
    traces = {(case, variant): [] for case in CASES for variant in VARIANTS}
    for row in frames:
        key = row["case"], row["variant"]
        if key in traces and START <= row["tick"] <= END:
            traces[key].append(row)
    for key, rows in traces.items():
        rows.sort(key=lambda r: r["tick"])
        if key not in summaries or [r["tick"] for r in rows] != list(range(START, END + 1)):
            raise ValueError(f"Missing or duplicate landing measurements for {key}")

    fig = plt.figure(figsize=(14, 9.4), facecolor="white")

    def label(x, y, text, size=11, *, color=INK, weight="normal", align="left"):
        fig.text(x, y, text, fontsize=size, color=color, weight=weight, ha=align, va="center")

    label(.048, .948, "BLAZE    /    NEW ALAMEIN      •      P02    /    REPEATED CONTACT",
          10, color=TEAL, weight="bold")
    label(.048, .888, "Rebound and landing across three support geometries", 22, weight="bold")
    label(.048, .837, "480 mm vertical drop   •   Restitution 0.5   •   Friction 0.5   •   Time after release in ms",
          11, color=MUTED)
    for x, (name, color, style), detail in [
        (.048, VARIANTS["stock"], "Rapier 0.36.1"),
        (.33, VARIANTS["candidate"], f"Isolated solver, {passes} passes"),
        (.71, ("Ideal", IDEAL, ":"), "120 mm first rebound"),
    ]:
        fig.add_artist(plt.Line2D([x, x + .033], [.788, .788], color=color, lw=2.4, ls=style))
        label(x + .043, .788, f"{name}   /   {detail}", 10.5, color=color, weight="bold")

    heights = [1000 * r["height_m"] for rows in traces.values() for r in rows]
    upper = max(200, 50 * math.ceil(max(heights) / 50))
    lower = min(0, 50 * math.floor((min(heights) + 1) / 50))
    height_ticks = ([lower] if lower else []) + [0, upper / 2, upper]
    metrics = [
        ("First apex (mm)", "apex_m", 1000, ".2f"),
        ("Peak tilt (°)", "peak_tilt_deg", 1, ".2f"),
        ("First landed (ms)", "landed_tick", 1, ".0f"),
        ("Rest onset (ms)", "rest_tick", 1, ".0f"),
        ("Moving while\nlanded (ms)", "moving_landed_ticks", 1, ".0f"),
    ]
    for i, (name, *_) in enumerate(metrics):
        label(.048, .284 - i * .043, name, 10.5, color=MUTED)
    for j, (case, title) in enumerate(CASES.items()):
        left, width = .188 + .269 * j, .225
        label(left + width / 2, .721, title, 14, weight="bold", align="center")
        for top, field, scale, ticks, axis in [
            (.68, "height_m", 1000, height_ticks, "CoM height\n(mm)"),
            (.542, "tilt_deg", 1, [0, 90, 180], "Tilt (°)"),
        ]:
            ax = fig.add_axes([left, top - .105, width, .105])
            ax.spines[:].set_visible(False)
            ax.grid(axis="y", color=GRID, linewidth=.8)
            ax.tick_params(length=0, pad=6, labelsize=9, colors=MUTED)
            ax.set_xticks([250, 500, 750, 1000])
            ax.set_xlim(START, END)
            ax.set_yticks(ticks)
            ax.set_ylim(ticks[0] - .06 * ticks[-1], 1.06 * ticks[-1])
            if j == 0:
                label(.048, top - .0525, axis, 11, weight="bold")
            if field == "height_m":
                ax.tick_params(labelbottom=False)
                ax.axhline(120, color=IDEAL, lw=1.6, linestyle=":")
            # Draw the dashed control last so shared segments show both colors.
            for variant in reversed(VARIANTS):
                _, color, style = VARIANTS[variant]
                rows = traces[case, variant]
                ax.plot([r["tick"] for r in rows], [scale * r[field] for r in rows],
                        color=color, linestyle=style, linewidth=2.0)
        for k, (variant, (name, color, _)) in enumerate(VARIANTS.items()):
            x = left + width * (.24 + k * .52)
            label(x, .345, name, color=color, weight="bold", align="center")
            for i, (_, field, factor, fmt) in enumerate(metrics):
                value = summaries[case, variant][field]
                display = format(factor * value, fmt)
                label(x, .284 - i * .043, display, 11, color=color, weight="bold", align="center")

    fig.add_artist(plt.Line2D([.048, .95], [.317, .317], lw=1, color=GRID))
    label(.048, .042, "Centre-of-mass height is relative to upright rest. Traces show 250–1,000 ms. "
          "Statistics cover the full 2.5 s drop. Motion while landed is cumulative.", 10, color=MUTED)
    fig.savefig(path, dpi=145)
    plt.close(fig)
