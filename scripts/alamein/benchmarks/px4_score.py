"""Compare PX4 ULog and independent 1 kHz plant time. Rebuild the evidence bundle."""
import argparse
import csv
import hashlib
import json
import lzma
from pathlib import Path

import numpy as np
from pyulog import ULog

from p02 import BLUE, TEAL, INK, MUTED, plt
from phase5 import require
from px4_square import reference


def score(folder, out, loss):
    name = "outage" if loss else "square"
    log_bytes = (folder / "flight.ulg").read_bytes()
    log = ULog(str(folder / "flight.ulg"))
    require(not log.dropouts and not log.file_corruption, "ULog incomplete")
    config = json.loads((folder / "run.json").read_text())
    require(config["loss"] == loss and config["mode"] == "reference", "Wrong receiver or scenario")
    rows = [json.loads(line) for line in (folder / "truth.ndjson").read_text().splitlines()]
    epoch = config["epoch"]
    sec = np.array([r["ms"] for r in rows]) * .001
    dt = sec - epoch
    require(sec[0] == .004 and np.allclose(np.diff(sec), .004), "Bad sensor cadence")
    actuated = [r for r in rows if r["actuator_us"] is not None]
    require(all(a["actuator_us"] < b["actuator_us"] for a, b in zip(actuated, actuated[1:])), "Repeated input")
    span = np.diff([r["host_us"] for r in actuated]) * .001
    require(all(max(r["motors"]) == 0. for r in rows[:20] + rows[-20:]), "Outputs not idle")
    require(max(max(r["motors"]) for r in rows) > .1, "No virtual flight")
    pos = np.array([r["ned"] for r in rows])
    pos -= pos[np.searchsorted(sec, 2.)].copy()
    gps = [r["gps"] for r in rows if r["gps"] is not None]
    require(all(g["valid"] == (not loss or not 25000 <= g["ms"] < 43000) for g in gps), "GNSS scenario mismatch")
    get = lambda topic: log.get_dataset(topic).data
    clock = lambda d: d["timestamp"].astype(float) / 1.e6
    local = get("vehicle_local_position")
    flags = get("estimator_status_flags")
    status = get("vehicle_status")
    valid = get("vehicle_gps_position")
    landed = get("vehicle_land_detected")
    innovations = get("estimator_innovations")
    est = np.array([np.interp(sec, clock(local), local[k], left=np.nan, right=np.nan) for k in "xyz"]).T
    est -= est[np.searchsorted(sec, epoch)].copy()
    air = clock(landed)[landed["landed"] == 0]
    require(len(air) > 0 and landed["landed"][-1] and status["arming_state"][-1] == 1,
            "Expected takeoff, landing and disarming")
    in_air = clock(landed) > air[-1]
    touch = float(clock(landed)[in_air][0])
    reset = {}
    for key in ("xy", "z", "heading"):
        times = clock(local)[1:][np.diff(local[key + "_reset_counter"]) != 0]
        reset[key] = times[(times >= epoch) & (times < touch)].round(4).tolist()
    failsafe = clock(status)[status["failsafe"] != 0]
    require(bool(len(failsafe)) == loss, "Unexpected failsafe status")
    # Before initialization and after loss the receiver carries zero coordinates.
    # Score only innovations between route start and the last valid fix in flight.
    good = (clock(innovations) >= epoch) & (clock(innovations) < (25. if loss else touch))
    residual = np.hypot(innovations["gps_hpos[0]"], innovations["gps_hpos[1]"])[good]
    require(len(residual) > 0 and np.isfinite(residual).all(), "Missing GNSS innovations")
    report = dict(epochS=epoch, ulogSha256=hashlib.sha256(log_bytes).hexdigest(), plantSamples=len(rows),
                  acceptedActuators=len(actuated), stepMs=4, intervalHostMsP50P95P99Max=np.percentile(
                      span, [50, 95, 99, 100]).round(4).tolist(),
                  landedS=round(touch, 3), resetTimesS=reset, ulogDropouts=len(log.dropouts),
                  validFlightHorizontalInnovationRmsM=round(float(np.sqrt(np.mean(residual ** 2))), 4))
    ref = np.array([reference(t)[0] for t in dt])
    error = np.linalg.norm(pos - ref, axis=1)
    if loss:
        no_fix = clock(valid)[valid["fix_type"] < 3]
        require(len(no_fix) and no_fix[0] < failsafe[0] < touch and sec[-1] > 46, "Loss response missing")
        require(b"Failsafe: blind land" in (folder / "px4.log").read_bytes(), "Expected blind landing")
        report.update(firstNoFixS=round(float(no_fix[0]), 3), failsafeS=round(float(failsafe[0]), 3),
                      firstRestoredPlantSampleS=next(g["ms"] for g in gps if g["valid"] and g["ms"] >= 43000)/1000,
                      touchdownOffsetM=round(float(np.linalg.norm(pos[np.searchsorted(sec, touch), :2])), 4))
    else:
        flight = (dt >= 0) & (dt < 96)
        require(touch > epoch + 96 and np.min(-pos[(dt >= 9) & (dt < 96), 2]) > 2.4, "Premature descent")
        require(not reset["xy"] and not reset["z"], "Unexpected navigation reset")
        alignment = clock(flags)[flags["cs_mag_aligned_in_flight"] != 0]
        require(len(reset["heading"]) <= 1 and all(len(alignment) and abs(alignment[0]-t) < .2
                for t in reset["heading"]), "Unexpected heading reset")
        require(not np.any(get("estimator_status")["filter_fault_flags"]), "EKF fault")
        windows = [(10, 28), (42, 45), (59, 62), (76, 79), (93, 96)]
        rmse = lambda e: round(float(np.sqrt(np.mean(e ** 2))), 5)
        holds = [rmse(error[(dt >= a) & (dt < b)]) for a, b in windows]
        require(max(holds) < .5, "Stable segment RMSE exceeded")
        report.update(hoverAndCornerRmseM=holds, routeRmseM=rmse(error[flight]),
                      estimatorRelativeRmseM=rmse(np.linalg.norm((pos - est)[flight], axis=1)))
    (out / (name + ".ulg.xz")).write_bytes(lzma.compress(log_bytes))
    with (out / (name + ".csv")).open("w", newline="") as fp:
        table = csv.writer(fp, lineterminator="\n")
        table.writerow(["sim_s", "north_m", "east_m", "down_m", "ekf_n", "ekf_e", "ekf_d",
                        "ref_n", "ref_e", "ref_d", "last_actuator_us"])
        for i in range(0, len(rows), 25):
            row = [sec[i], *pos[i], *est[i], *(ref[i] if dt[i] < 96 else [np.nan]*3)]
            table.writerow([round(float(x), 5) if np.isfinite(x) else "" for x in row] + [rows[i]["actuator_us"]])
    return report, (dt, pos, est, ref, error)


def plot(nominal, outage, metrics, dest):
    fig = plt.figure(figsize=(12, 7.6), facecolor="#f5f8fb")
    grid = fig.add_gridspec(2, 2, width_ratios=[.9, 1.15], left=.07, right=.975, top=.80, bottom=.115, wspace=.24, hspace=.56)
    plan, err, fail = fig.add_subplot(grid[:, 0]), fig.add_subplot(grid[0, 1]), fig.add_subplot(grid[1, 1])
    for ax in (plan, err, fail):
        ax.grid(color="#dee6ec", linewidth=.7)
        ax.set_axisbelow(True)
        ax.tick_params(colors=MUTED, labelsize=9)
        ax.spines[:].set_visible(False)
    fig.text(.07, .934, "BLAZE    /    P06                                        PX4 v1.16.0     ·     EKF2     ·     QUAD X", color=TEAL, weight="bold")
    fig.text(.07, .869, "10 m square and GNSS loss", color=INK, weight="bold", fontsize=24)
    fig.text(.975, .877, f"Route RMSE    {metrics['square']['routeRmseM']:.3f} m", ha="right", color=BLUE, fontsize=15, weight="bold")
    t, pos, est, ref, error = nominal
    use = (t >= 0) & (t <= 96)
    for values, style, label, color, width in [(pos, "-", "Blaze", BLUE, 2.8), (est, "-", "EKF2", TEAL, 1.1), (ref, "--", "Target", INK, 1.2)]:
        plan.plot(values[use, 1], values[use, 0], style, color=color, lw=width, label=label)
    plan.set_aspect("equal")
    plan.set(xlabel="East (m)", ylabel="North (m)", xlim=(-1, 11), ylim=(-1, 11))
    plan.set_title("Ground track", loc="left", weight="bold", color=INK, pad=10)
    plan.legend(loc="center", frameon=False)
    err.plot(t[use], error[use], color=BLUE, lw=1.5)
    err.axhline(.5, color=MUTED, ls="--", lw=1)
    err.set(xlim=(0, 96), xlabel="Route time (s)", ylabel="Distance (m)", ylim=(0, max(.56, error[use].max()*1.1)))
    err.set_title("3D tracking error", loc="left", weight="bold", color=INK, pad=10)
    t, pos, *_ = outage
    t += metrics["outage"]["epochS"]
    fail.axvspan(22, 25, color="#ffe6a7")
    fail.axvspan(25, 43, color="#ffddd3", label="No fix")
    fail.axvline(metrics["outage"]["failsafeS"], color="#b74927", lw=1.5, ls="--", label="Failsafe")
    fail.plot(t, -pos[:, 2], color=TEAL, lw=2)
    fail.set(xlim=(12, 48), xlabel="Simulation time (s)", ylabel="Height (m)")
    fail.set_title("Separate run with GNSS loss", loc="left", weight="bold", color=INK, pad=10)
    fail.legend(loc="upper right", frameon=False, fontsize=9)
    fig.text(.07, .028, "Software only   /   Synthetic precision GNSS   /   Calm air   /   Position relative to start   /   4 ms updates", color=MUTED, fontsize=10)
    fig.savefig(dest, dpi=145)
    plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("square", "outage", "out"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    for folder in (args.square, args.outage):
        # Older stock runs predate the optional Offboard law selector.
        if json.loads((folder / "run.json").read_text()).get("law", "stock") != "stock":
            parser.error("Expected stock PX4 runs. Use compare_position.py for external controllers.")
    args.out.mkdir(exist_ok=True, parents=True)
    nominal, data = score(args.square, args.out, False)
    outage, loss = score(args.outage, args.out, True)
    stats = dict(square=nominal, outage=outage)
    (args.out / "metrics.json").write_text(json.dumps(stats, indent=2) + "\n")
    plot(data, loss, stats, args.out / "flight.png")
    print(stats)
