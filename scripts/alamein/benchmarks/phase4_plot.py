"""Paired plots of measured P04 loads. Use identical axes in both panels."""

from p02 import BLUE, INK, MUTED, TEAL, plt


def plot(tables, mode, path):
    after = mode == "after"
    color = TEAL if after else BLUE
    fig, axes = plt.subplots(2, 2, figsize=(13, 8))
    fig.subplots_adjust(top=.79, bottom=.15, left=.09, right=.96, hspace=.64, wspace=.23)
    fig.text(.06, .938, "BLAZE    /    NEW ALAMEIN      •      P04     /     AERODYNAMICS", color=MUTED, size=10, weight="bold")
    fig.text(.96, .938, "AFTER    /    LOCAL AIRFLOW" if after else "BEFORE    /    REFERENCE",
             ha="right", color=color, size=11, weight="bold")
    fig.text(.06, .874, "Wind through the Engineering entrance and lift above the floor",
             color=INK, fontsize=20, fontweight="bold")
    rows = [r for r in tables["PASS"] if r["mode"] == mode]
    gain = [r for r in tables["GAIN"] if r["mode"] == mode]
    configs = [
        (rows, "distance_m", "wind_mps", "Local wind speed (m/s)", "Distance from door (m)", (-8, 8), (0, 7)),
        (rows, "distance_m", "along_drag_n", "Drag along the path (N)", "Distance from door (m)", (-8, 8), (-.07, .04)),
        (gain, "hub_z_m", "added_thrust_n", "Added thrust across four rotors (N)", "Hub elevation (m)", (.9, 1.9), (0, .55)),
        (tables["DRAG"], "relative_mps", "fx_n", "Body drag on the x axis (N)", "Relative speed on x (m/s)", (-10, 10), (-.7, .7)),
    ]
    for i, (data, x, y, title, unit, xlim, ylim) in enumerate(configs):
        ax = axes.flat[i]
        ax.set(xlim=xlim, ylim=ylim)
        ax.set_title(title, loc="left", size=12, color=INK, weight="bold", pad=10)
        ax.set_xlabel(unit, color=MUTED, size=10)
        ax.set_axisbelow(True)
        ax.grid(axis="y", color="#dde6ec")
        ax.tick_params(colors=MUTED, labelsize=9, length=0, pad=6)
        ax.spines[:].set_visible(False)
        if i < 2:
            ax.axvspan(0, 8, color="#f2f6f9", zorder=-1)
            ax.axvline(0, color=MUTED, linestyle=":", lw=1)
            ax.text(.96, .69 if i == 0 else .92, "Indoors", color=MUTED, ha="right", va="top", transform=ax.transAxes, size=9)
        if i in (1, 3):
            ax.axhline(0, color=MUTED, lw=.9)
        ax.plot([r[x] for r in data], [r[y] for r in data], color=color, lw=2.6)
        if i == 0:
            ax.text(.045, .48, f'{rows[0][y]:.2f} → {rows[-1][y]:.2f} m/s', transform=ax.transAxes,
                    size=12, color=color, weight="bold")
        if i == 2:
            ax.scatter([1], [gain[4][y]], color=color, s=38, clip_on=False, zorder=4)
            ax.annotate(f'At 1 m elevation\n{gain[4][y]:.4f} N added', xy=(1, gain[4][y]),
                        xytext=(1.27, .32), color=color, size=11, weight="bold",
                        arrowprops=dict(arrowstyle="-", color=color))
    label = "Layers, shelter and gust seed 42" if after else "Uniform wind and ground plane"
    fig.text(.06, .055, f"{label}    •    Prescribed path at 4 m/s    •    Separate still-air lift sweep at 350 rad/s",
             color=MUTED, size=10)
    fig.text(.06, .024, "Engine measurements at 1 kHz. The shelter and thrust response await independent flight data.",
             color=MUTED, size=10)
    fig.savefig(path, dpi=130)
    plt.close(fig)
