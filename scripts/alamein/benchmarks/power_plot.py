"""Matched P03 panels from the simulated motor and battery fixtures."""

import math

from p02 import BLUE, INK, MUTED, TEAL, plt

MODES = ("before", "after")
PANELS = (
    ("rpm", "Rotor speed", "rpm", 25),
    ("thrust_n", "Rotor thrust", "N", 25),
    ("current_a", "Signed supply current", "A", 5),
    ("terminal_v", "Loaded voltage", "V", 10000),
    ("thrust_n", "Total thrust", "N", 10000),
    ("charge_c", "Charge drawn", "C", 10000),
)


def paired(rows, key, ticks, fields):
    data = {(r[key], r["tick"]): r for r in rows}
    if len(data) != len(rows) or set(data) != {(m, t) for m in MODES for t in ticks}:
        raise ValueError(f"Expected one {key} sample at each P03 time")
    if any(not math.isfinite(r[f]) for f in fields for r in rows):
        raise ValueError("Nonfinite P03 series")
    return {m: [data[m, t] for t in ticks] for m in MODES}


def plot(tables, out):
    """Draw on common scales. No interpolation for the reported point values."""
    rotor = paired([r for r in tables["ESC"] if r["voltage_v"] == 10], "mode",
                   range(0, 401, 5), ("rpm", "thrust_n", "current_a"))
    pack = paired(tables["ENERGY"], "case", range(100, 10001, 100),
                  ("terminal_v", "thrust_n", "charge_c"))
    for rows in rotor.values():
        if any(r["command"] != (0.85 if 1 <= r["tick"] <= 200 else 0.2) for r in rows):
            raise ValueError("Unexpected motor command in P03 comparison")
    for mode, color, title in (("before", BLUE, "Direct command  /  Fixed open-circuit voltage"),
                               ("after", TEAL, "Delayed ESC  /  Charge-dependent voltage")):
        fig = plt.figure(figsize=(14.4, 9), facecolor="white")

        def label(x, y, message, size=10, tint=MUTED, weight="normal", align="left"):
            fig.text(x, y, message, fontsize=size, color=tint, weight=weight, ha=align, va="center")

        label(.05, .95, "BLAZE     /     NEW ALAMEIN      •      P03     /     T03.2 + T03.4", 10, TEAL, "bold")
        label(.95, .95, mode.upper(), 13, color, "bold", "right")
        label(.05, .884, title, 22, INK, "bold")
        if mode == "after":
            label(.95, .882, "Dashed line and % change use the before run", 10, MUTED, "normal", "right")
        label(.05, .807, "01    One rotor   ·   10 V supply   ·   Command 20% → 85% at 1 ms, back to 20% at 201 ms", 12, INK, "bold")
        label(.05, .445, "02    Four rotors   ·   Full command   ·   Synthetic 400 C pack   ·   Both runs include internal resistance", 12, INK, "bold")
        for i, (field, name, unit, tick) in enumerate(PANELS):
            single = i < 3
            data = rotor if single else pack
            left, bottom = .078 + .31 * (i % 3), .566 if single else .204
            width, height = .25, .148
            ax = fig.add_axes((left, bottom, width, height))
            ax.spines[:].set_visible(False)
            ax.tick_params(length=0, pad=5, labelsize=9, colors=MUTED)
            ax.grid(axis="y", color="#dce6ec", lw=.8)
            ax.set_xlim(0, 400 if single else 10)
            ax.set_xticks(range(0, 401, 100) if single else range(0, 11, 2))
            ax.set_xlabel("Time (ms)" if single else "Time (s)", color=MUTED, size=9, labelpad=5)
            scale = 1 if single else 1000
            values = {m: [r[field] for r in data[m]] for m in MODES}
            times = [r["tick"] / scale for r in data[mode]]
            low, high = min(values["before"] + values["after"]), max(values["before"] + values["after"])
            pad = max(1e-6, .09 * (high - low))
            ax.set_ylim(low - pad if field == "terminal_v" or low < 0 else 0, high + pad)
            if low < 0:
                ax.axhline(0, lw=.9, color=MUTED)
            if single:
                ax.axvline(201, color="#a5b6c2", lw=.9, linestyle=":")
            if mode == "after":
                ax.plot(times, values["before"], color=BLUE, lw=1.4, linestyle="--", alpha=.75)
            ax.plot(times, values[mode], color=color, lw=2.2)
            point = times.index(tick / scale)
            v, base = values[mode][point], values["before"][point]
            ax.plot(times[point], v, "o", color=color, ms=6, clip_on=False)
            label(left, bottom + height + .052, f"{name}  ({unit})", 11, INK, "bold")
            change = f"    {v / base - 1:+.1%}" if mode == "after" and base else ""
            when = f"{tick} ms" if single else "10 s"
            label(left, bottom + height + .024, f"At {when}     {v:,.2f} {unit}{change}", 10, color, "bold")
        label(.05, .073, "Simulated electrical model   •   1 ms physics step   •   Motor samples every 5 ms   •   Pack samples every 100 ms")
        label(.05, .041, "Negative current indicates braking in the model. Motor coefficients and battery response are assumed for these fixtures.")
        fig.savefig(out / f"P03-{mode}.png", dpi=144)
        plt.close(fig)
