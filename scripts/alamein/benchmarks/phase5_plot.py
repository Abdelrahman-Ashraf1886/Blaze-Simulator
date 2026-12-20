"""P05 paired signal plots and log-scale noise checks."""
from p02 import BLUE, INK, MUTED, TEAL, plt


def canvas(label, title, color):
    fig, axs = plt.subplots(2, 2, figsize=(13, 8))
    fig.subplots_adjust(top=.78, bottom=.15, left=.085, right=.955, hspace=.67, wspace=.21)
    fig.text(.055, .935, "BLAZE    /    NEW ALAMEIN      •      P05     /     SENSORS",
             color=MUTED, size=10, weight="bold")
    fig.text(.955, .935, label, ha="right", color=color, size=11, weight="bold")
    fig.text(.055, .864, title, color=INK, size=21, weight="bold")
    for ax in axs.flat:
        ax.grid(axis="y", color="#dce6ee")
        ax.tick_params(colors=MUTED, labelsize=9, length=0, pad=6)
        ax.spines[:].set_visible(False)
        ax.set_axisbelow(True)
    return fig, list(axs.flat)


def style(ax, title, xlabel):
    ax.set_title(title, loc="left", color=INK, size=12, pad=11, weight="bold")
    ax.set_xlabel(xlabel, color=MUTED, size=10)


def save(fig, footer, path):
    fig.text(.055, .036, footer, color=MUTED, size=10)
    fig.savefig(path, dpi=145, facecolor="white")
    plt.close(fig)


def plot(tables, out):
    def rows(tag, mode):
        return [r for r in tables[tag] if r["mode"] == mode]

    for mode, label, color, filename in [
        ("Ideal", "BEFORE    /    IDEAL", BLUE, "P05-before.png"),
        ("Faulted", "AFTER    /    FAULTED", TEAL, "P05-after.png"),
    ]:
        fig, axes = canvas(label, "From the courtyard to the hall and back", color)
        gps = rows("GNSS", mode)
        t = [r["sample_ms"] / 1000 for r in gps]
        for ax, key, title, ylim in [
            (axes[0], "error_m", "Horizontal position error (m)", (-1, 30)),
            (axes[1], "sats", "Visible satellites", (-.5, 15)),
        ]:
            style(ax, title, "GNSS acquisition time (s)")
            ax.set(xlim=(0, 15), ylim=ylim, xticks=[0, 3, 6, 9, 12, 15])
            if key == "sats":
                ax.set_yticks([0, 3, 6, 9, 12, 15])
            ax.axvspan(3, 6, color="#faf1df", zorder=-2)
            ax.axvspan(6, 9, color="#edeff5", zorder=-2)
            for x, name in [(1.5, "Sky"), (4.5, "Door"), (7.5, "Hall"), (12, "Exit")]:
                ax.text(x, .93, name, transform=ax.get_xaxis_transform(), color=MUTED,
                        size=9, ha="center", va="top")
            ax.plot(t, [r[key] for r in gps], color=color, linewidth=1.7)
        if mode == "Faulted":
            axes[0].text(7.5, 12, "No fix", color=INK, weight="bold", ha="center")
        response = rows("RESPONSE", mode)
        t = [r["sample_ms"] / 1000 for r in response]
        style(axes[2], "Barometric altitude (m)", "Pressure step test (s)")
        axes[2].plot(t, [r["input_m"] for r in response], color=MUTED, lw=2, ls="--")
        axes[2].plot(t, [r["altitude_m"] for r in response], color=color, lw=2.3)
        axes[2].set(xlim=(0, 4), ylim=(-2, 23), xticks=range(5))
        axes[2].text(.08, 18.8, "20 m step", color=MUTED, size=9)
        style(axes[3], "Magnetic yaw error (degrees)", "Interference test (s)")
        axes[3].set(xlim=(0, 4), ylim=(-10, 16), xticks=range(5))
        axes[3].axvspan(1, 2, color="#faf1df", zorder=-2)
        axes[3].axvspan(2, 3, color="#edeff5", zorder=-2)
        axes[3].plot(t, [r["heading_deg"] - r["yaw_deg"] for r in response], color=color, lw=2)
        for i, text in enumerate(("Idle", "20 A", "Facade", "90° yaw")):
            axes[3].text(i + .5, 13, text, color=MUTED, size=9, ha="center")
        save(fig, "Seed 42   •   Stationary GNSS probes at three locations with a return to the courtyard. Pressure and compass use separate controlled inputs.", out / filename)

    fig, axes = canvas("CALIBRATED    /    FAULT INJECTION", "Stationary IMU noise and range delivery", TEAL)
    for ax, field, scale, title in [
        (axes[0], "accel_x_mps2", 1000, "Acceleration on x (mm/s²)"),
        (axes[1], "gyro_x_radps", 1000, "Angular rate on x (mrad/s)"),
    ]:
        data = rows("NOISE", "Calibrated")
        style(ax, title, "Acquisition time (ms)")
        ax.set_xlim(0, 1000)
        ax.plot([r["sample_ms"] for r in data], [r[field] * scale for r in data], color=TEAL, lw=1.3)
    data = rows("ALLAN", "Calibrated")
    style(axes[2], "Allan deviation on x", "Averaging interval (s)")
    for field, label, color in [("accel_x_mps2", "Accel (m/s²)", TEAL), ("gyro_x_radps", "Gyro (rad/s)", BLUE)]:
        axes[2].loglog([r["tau_ms"]/1000 for r in data], [r[field] for r in data],
                       color=color, lw=2, marker="o", ms=3, label=label)
    axes[2].legend(frameon=False, fontsize=9, loc="upper right")
    style(axes[3], "Range latency (ms)   ·   900 of 1,000 delivered", "Acquisition time (ms)")
    data = rows("TIMING", "Faulted")
    for field, name, color in [("receipt_ms", "Received", BLUE), ("delivery_ms", "Scheduled", TEAL)]:
        axes[3].scatter([r["sample_ms"] for r in data], [r[field]-r["sample_ms"] for r in data],
                        color=color, label=name, s=16)
    axes[3].scatter([400, 800, 1200, 1600], [.04]*4, transform=axes[3].get_xaxis_transform(), color="#b54824", marker="x", label="Dropped", s=32)
    axes[3].set(xlim=(0, 1640), ylim=(33, 61), yticks=(40, 45, 50, 55))
    axes[3].legend(frameon=False, fontsize=9, ncol=3, loc="upper left")
    save(fig, "120 s synthetic IMU record at 250 Hz   •   Range at 25 Hz with a 40 ms delay. The receiver drains its queue every 13 ms.", out / "P05-noise.png")
