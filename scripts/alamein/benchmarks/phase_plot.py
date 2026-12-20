"""P02 measured landing comparisons and the one-second integration sweep."""

import math

from p02 import BLUE, INK, MUTED, TEAL, plt

HZ = (250, 500, 1000, 2000)
DROPS = {"box": "Flat box", "skid": "Single skid", "pads": "Four pads", "tilt": "Pads at 5°"}
LOADS = {"free_fall": ("Free fall", BLUE, "o"), "force_xyz": ("Constant force", TEAL, "s")}
GRID = "#dae5eb"
AMBER = "#99440d"


def label(fig, x, y, text, size=11, color=INK, bold=False, align="left"):
    fig.text(x, y, text, size=size, color=color, weight="bold" if bold else "normal",
             ha=align, va="center")


def index(rows, cases, fields):
    data = {(r["case"], r["hz"]): r for r in rows}
    if len(rows) != len(data) or set(data) != {(c, h) for c in cases for h in HZ}:
        raise ValueError("Expected one measurement per case and rate")
    if any(not math.isfinite(r[k]) or r[k] < 0 for r in rows for k in fields):
        raise ValueError("Invalid P02 measurement")
    return data


def landing(data, passes, path):
    fig = plt.figure(figsize=(14, 8), facecolor="white")
    tag, build, accent = (("Before", "Stock Rapier  ·  1 pass", BLUE) if passes == 1 else
                          ("After", f"Research build  ·  {passes} passes", TEAL))
    label(fig, .046, .94, "BLAZE    /    NEW ALAMEIN      •      P02    /    T02.4", 10, TEAL, True)
    label(fig, .95, .94, f"{tag.upper()}   /   {build}", 12, accent, True, "right")
    label(fig, .046, .858, "Landing response across four simulation rates", 22, INK, True)
    label(fig, .046, .793, "480 mm release   •   Restitution 0.5   •   Friction 0.5   •   "
          "2.5 s per run   •   Outlined columns show the 1 kHz reference", color=MUTED)

    panels = ("Peak tilt  (°)", "First rebound  (mm)", "Motion while landed  (ms)")
    label(fig, .046, .623, "Rate (Hz)", 10, MUTED, True)
    for j, title in enumerate(panels):
        start, width = .162 + j * .27, .062
        label(fig, start + 2 * width, .692, title, 12, INK, True, "center")
        for i, hz in enumerate(HZ):
            x = start + i * width
            label(fig, x + width / 2, .623, f"{hz:,}", 10, TEAL if hz == 1000 else MUTED,
                  hz == 1000, "center")
            for k, (case, name) in enumerate(DROPS.items()):
                y = .556 - k * .071
                if not i and not j:
                    label(fig, .046, y, name, 11, INK, True)
                r = data[case, hz]
                tilt, apex = r["peak_tilt_deg"], r["apex_m"] * 1000
                moving = r["moving_landed_ticks"] * 1000 / hz
                values = (f"{tilt:.2f}", f"{apex:.2f}", f"{moving:g}")
                flagged = (tilt >= 90, case != "tilt" and abs(apex / 120 - 1) > .02, moving > 0)[j]
                fill = "#ffead7" if flagged else "#eff4f7"
                fig.add_artist(plt.Rectangle((x + .001, y - .033), width - .002, .066,
                                             facecolor=fill, edgecolor="none"))
                label(fig, x + width / 2, y, values[j], 10.8, AMBER if flagged else INK,
                      flagged or hz == 1000, "center")
            if hz == 1000:
                fig.add_artist(plt.Rectangle((x, .309), width, .281, fill=False,
                                             edgecolor=TEAL, lw=1.6, zorder=3))

    label(fig, .046, .258, "Amber marks tilt ≥90°, an upright rebound outside 120 mm ±2%, "
          "or any motion while flagged landed.", 10, AMBER)
    label(fig, .046, .202, "Horizontal drift at 1 kHz", 12, INK, True)
    for i, (case, name) in enumerate(DROPS.items()):
        x = .046 + .23 * i
        label(fig, x, .132, name, 10, MUTED)
        label(fig, x + .205, .132, f"{data[case, 1000]['drift_m'] * 1000:.2f} mm",
              13, accent, True, "right")
    tail = sum(r["tail_fail_ticks"] > 0 for r in data.values())
    label(fig, .046, .055, f"Runs missing continuous support, rest or a landed flag during "
          f"the final 500 ms across all rates   •   {tail} of 16", 10, MUTED)
    fig.savefig(path, dpi=145)
    plt.close(fig)


def convergence(data, path):
    fig = plt.figure(figsize=(13.6, 7), facecolor="white")
    label(fig, .05, .932, "BLAZE    /    NEW ALAMEIN      •      P02    /    T02.1 + T02.3", 10, TEAL, True)
    label(fig, .05, .84, "Integration error and elapsed time", 22, INK, True)
    label(fig, .05, .765, "One simulated second from rest   •   2 kg block   •   No contacts   •   "
          "Constant force [4, −6, 2] N with gravity disabled", color=MUTED)
    for i, (name, color, marker) in enumerate(LOADS.values()):
        x = .05 + i * .14
        fig.add_artist(plt.Line2D([x, x + .023], [.68, .68], marker=marker, markersize=5, color=color))
        label(fig, x + .036, .68, name, 10.5, color, True)

    for start, title, key, scale in (
            (.09, "Position error at 1 s  (mm)", "position_error_m", 1000),
            (.57, "Wall time for the simulation loop  (ms)", "elapsed_us", .001)):
        ax = fig.add_axes([start, .206, .38, .365])
        ax.set_title(title, color=INK, size=12, weight="bold", pad=12)
        ax.grid(axis="y", color=GRID, linewidth=.8)
        ax.spines[:].set_visible(False)
        ax.tick_params(length=0, pad=6, labelsize=10, colors=MUTED)
        ax.set_xlabel("Simulation rate (Hz)", color=MUTED, size=10, labelpad=8)
        ax.set_xscale("log", base=2)
        ax.set_xticks(HZ, [f"{h:,}" for h in HZ])
        ax.set_xlim(220, 2260)
        for case, (_, color, marker) in LOADS.items():
            ax.plot(HZ, [data[case, h][key] * scale for h in HZ], color=color, marker=marker,
                    lw=2, ms=7, markerfacecolor="white", markeredgewidth=2)
        ax.set_ylim(bottom=0)
    max_v = max(r["velocity_error_mps"] for r in data.values())
    label(fig, .05, .051, f"Maximum velocity error   {max_v:.2e} m/s     •     Wall time depends "
          "on the host and build. Each rate doubles the number of steps.", 10, MUTED)
    fig.savefig(path, dpi=145)
    plt.close(fig)


def plot(rates, linear, out, selected):
    """Render a matched before/after pair and a contact-free convergence plot."""
    if selected <= 1:
        raise ValueError("A research pass count is required")
    fields = ("peak_tilt_deg", "apex_m", "moving_landed_ticks", "drift_m", "tail_fail_ticks")
    builds = {n: index([r for r in rates if r["passes"] == n], DROPS, fields) for n in (1, selected)}
    free = index(linear, LOADS, ("position_error_m", "velocity_error_mps", "elapsed_us"))
    out.mkdir(parents=True, exist_ok=True)
    landing(builds[1], 1, out / "P02-before.png")
    landing(builds[selected], selected, out / "P02-after.png")
    convergence(free, out / "P02-convergence.png")
