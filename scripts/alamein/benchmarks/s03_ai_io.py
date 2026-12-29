"""Score the fixed S03 AI-IO split from the local release, without exporting recordings."""

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path

import numpy as np
from scipy.signal import butter, sosfiltfilt
from scipy.spatial.transform import Rotation

from ai_io_mcap import INDOOR, read_bag, verified_inputs, verify_archive
import neurobem as nb
import neurobem_force as p08
from s03_output import BINARY, S03, chart, csv_rows, dump, engine

OUT = S03 / "ai-io"
CHECK_FLIGHT = "manual/high/seq_1"
CHECK_FILES = [
    f"{INDOOR}/{CHECK_FLIGHT}/processed_data/{split}/stamped_groundtruth_imu.txt"
    for split in ("train", "val", "test")
]
MODELS = ("quadratic", "p08_reduced_history", "engine_plain", "speed_regression")
OMIT = {"roll_lateral", "slow_roll_rate", "slow_pitch", "pitch_lateral",
        "roll_square_mix", "roll_mean", "fast_roll"}
FEATURES = np.asarray([name not in OMIT for name in p08.TERMS + p08.HISTORY])
RANGE_NAMES = ("shaft_rad_s", "vx_m_s", "vy_m_s", "vz_m_s", "p_rad_s", "q_rad_s", "r_rad_s",
               "mean_shaft_slew_krad_s2", "speed_m_s")
RPM_TO_RAD_S = 2 * np.pi / 60


def runs(mask, minimum=1):
    edges = np.flatnonzero(np.diff(np.r_[False, mask, False]))
    return [slice(a, b) for a, b in edges.reshape(-1, 2) if b - a >= minimum]


def interpolate(stamps, values, query, max_gap, quat=None):
    """Return NaNs outside support and inside long gaps; preserve exact measurements."""
    right = np.searchsorted(stamps, query)
    last = len(stamps) - 1
    upper = np.minimum(right, last)
    exact = (right <= last) & (query == stamps[upper])
    lower = np.maximum(right - 1, 0)
    width = stamps[upper] - stamps[lower]
    between = ~exact & (right > 0) & (right <= last) & (width <= max_gap)
    output = np.full((len(query), values.shape[1]), np.nan)
    output[exact] = values[upper[exact]]
    if np.any(between):
        left, right = lower[between], upper[between]
        fraction = (query[between] - stamps[left]) / width[between]
        output[between] = values[left] + fraction[:, None] * (values[right] - values[left])
        if quat is not None:
            # Vectorized pairwise SLERP through the principal relative rotation.
            a = Rotation.from_quat(values[left, quat])
            b = Rotation.from_quat(values[right, quat])
            output[between, quat] = (a * Rotation.from_rotvec(
                (a.inv() * b).as_rotvec() * fraction[:, None])).as_quat()
    return output, exact | between


def rms(values):
    return float(np.sqrt(np.mean(np.square(values))))


def fit_quadratic(x, y):
    result = float(x @ y / (x @ x))
    if not np.isfinite(result) or result <= 0:
        raise ValueError("Invalid quadratic fit")
    return result


def smooth(values, sos, pad):
    return sosfiltfilt(sos, values, padtype="odd", padlen=pad)


def filtered_runs(values, segments, sos, pad):
    result = np.full(len(values), np.nan)
    for segment in segments:
        result[segment] = smooth(values[segment], sos, pad)
    return result


def nearest_ms(a, b):
    b = np.sort(b)
    left = np.clip(np.searchsorted(b, a) - 1, 0, len(b) - 1)
    right = np.minimum(left + 1, len(b) - 1)
    diff = np.minimum(np.abs(a - b[left]), np.abs(a - b[right])) / 1e6
    return np.quantile(diff, [0.5, 0.95, 0.99, 1]).tolist()


def audit_topics(topics, day, compression):
    result = {"chunk_compression": compression, "topics": {}, "time_pair_quantiles": [0.5, 0.95, 0.99, 1]}
    for kind, topic in topics.items():
        delta = np.diff(topic.stamp)
        dates = [datetime.fromtimestamp(int(t)//10**9, timezone.utc).date().isoformat()
                 for t in topic.stamp[[0, -1]]]
        if min(delta) <= 0 or dates != [day, day]:
            raise ValueError(f"{kind}: unexpected order or UTC dates {dates}, expected {day}")
        result["topics"][kind] = dict(messages=len(topic.stamp), frames=topic.frames, utc=dates[0],
                                      median_hz=float(1e9 / np.median(delta)),
                                      max_header_gap_s=float(max(delta) / 1e9),
                                      log_minus_header_median_ms=float(np.median(topic.log - topic.stamp) / 1e6))
    for a, b in (("imu", "esc"), ("imu", "pose"), ("pose", "imu")):
        for clock in ("stamp", "log"):
            result[f"{a}_to_{b}_{clock}_nearest_ms"] = nearest_ms(
                getattr(topics[a], clock), getattr(topics[b], clock))
    esc = topics["esc"].values
    result.update(esc_rpm_min_max=[int(esc[:, :4].min()), int(esc[:, :4].max())],
                  esc_voltage_min_max=[float(esc[:, 4:8].min()), float(esc[:, 4:8].max())],
                  esc_current_min_max=[float(esc[:, 8:12].min()), float(esc[:, 8:12].max())],
                  esc_outer_header_zero=int(np.count_nonzero(esc[:, 12])),
                  esc_other_items_p99_offset_ms=float(np.quantile(np.abs(esc[:, 13:]), .99) / 1e6))
    return result


def audit_frames(topics, gap):
    pose, imu, esc = (topics[k] for k in ("pose", "imu", "esc"))
    dt = np.diff(pose.stamp) / 1e9
    pos, quat, vel = pose.values[:, :3], pose.values[:, 3:7], pose.values[:, 7:10]
    rotation = Rotation.from_quat(quat)
    good = (dt[:-1] <= gap / 1e9) & (dt[1:] <= gap / 1e9)
    sampled, support = interpolate(imu.stamp, imu.values, pose.stamp[1:-1], gap)
    # A central derivative at the middle timestamp even with uneven native intervals.
    width = (dt[:-1] + dt[1:])[:, None]
    velocity = (pos[2:] - pos[:-2]) / width
    body_rates = (rotation[:-2].inv() * rotation[2:]).as_rotvec() / width
    reverse_rates = (rotation[:-2] * rotation[2:].inv()).as_rotvec() / width
    gravity = np.array([0, 0, nb.G0])
    world_force = (vel[2:] - vel[:-2]) / width + gravity
    flu_force = rotation[1:-1].inv().apply(world_force)
    reverse_force = rotation[1:-1].apply(world_force)
    moving = good & (np.linalg.norm(velocity, axis=1) > 0.5)
    shared = good & support & moving
    # Also compare orientation to the independent attitude field in the IMU message.
    imu_orientation = Rotation.from_quat(sampled[shared, :4])
    shaft, has_shaft = interpolate(esc.stamp, esc.values[:, :4], imu.stamp, gap)
    parked = has_shaft & (shaft == 0).all(axis=1) & (np.linalg.norm(imu.values[:, 4:7], axis=1) < .1)
    measured = sampled[shared, 7:10]
    return dict(
        moving_pose_pairs=int(moving.sum()), matched_kinematics=int(shared.sum()),
        pose_quaternion_max_unit_error=float(np.max(np.abs(np.linalg.norm(quat, axis=1) - 1))),
        world_twist_vs_position_derivative_rmse_m_s=rms((vel[1:-1] - velocity)[moving]),
        body_twist_hypothesis_rmse_m_s=rms((rotation[1:-1].apply(vel[1:-1]) - velocity)[moving]),
        attitude_vs_imu_median_deg=float(np.degrees(np.median(
            (rotation[1:-1][shared].inv() * imu_orientation).magnitude()))),
        gyro_rmse_rad_s=rms(body_rates[shared] - sampled[shared, 4:7]),
        inverse_quaternion_gyro_rmse_rad_s=rms(reverse_rates[shared] - sampled[shared, 4:7]),
        flu_force_rmse_m_s2=rms(flu_force[shared] - measured),
        inverse_quaternion_force_rmse_m_s2=rms(reverse_force[shared] - measured),
        negative_force_rmse_m_s2=rms(flu_force[shared] + measured),
        force_axis_correlations=[float(np.corrcoef(a, b)[0, 1])
                                 for a, b in zip(flu_force[shared].T, measured.T, strict=True)],
        parked_imu_rows=int(parked.sum()),
        parked_accel_median_m_s2=np.median(imu.values[parked, 7:10], axis=0).tolist() if parked.any() else None,
    )


def check_processed(root, pose, gap):
    """Check resampled pose/velocity text, which carries no RPM or measured acceleration."""
    comparisons = {}
    origin = int(pose.stamp[0] // 10**9)
    for name in CHECK_FILES:
        path = root / name
        with path.open(encoding="ascii") as stream:
            if stream.readline().split() != "# ts x y z qx qy qz qw vx vy vz".split():
                raise ValueError("Unexpected processed ground-truth fields")
            table = np.loadtxt(stream)
        query = np.rint((table[:, 0] - origin) * 1e9).astype(np.int64) + origin * 10**9
        sampled, valid = interpolate(pose.stamp, pose.values, query, gap, slice(3, 7))
        a, b = sampled[valid], table[valid, 1:]
        angle = (Rotation.from_quat(a[:, 3:7]).inv() * Rotation.from_quat(b[:, 3:7])).magnitude()
        comparisons[path.parent.name] = dict(
            rows=len(table), matched_rows=int(valid.sum()), median_rate_hz=float(1 / np.median(np.diff(table[:, 0]))),
            position_rmse_m=rms(a[:, :3] - b[:, :3]), velocity_rmse_m_s=rms(a[:, 7:10] - b[:, 7:10]),
            attitude_rmse_deg=rms(np.degrees(angle)),
        )
    return comparisons


@dataclass
class Grid:
    time: np.ndarray
    acc: np.ndarray
    body: np.ndarray
    valid: np.ndarray
    altitude: np.ndarray
    esc_stamp: np.ndarray
    shafts: np.ndarray
    ticks: np.ndarray
    gap: int

    def esc(self, offset):
        return interpolate(self.esc_stamp, self.shafts, self.ticks + offset, self.gap)


def make_grid(topics, rate, gap):
    imu, pose, esc = (topics[k] for k in ("imu", "pose", "esc"))
    ticks = np.arange(imu.stamp[0], imu.stamp[-1] + 1, 10**9 // rate, dtype=np.int64)
    imu_grid, has_imu = interpolate(imu.stamp, imu.values, ticks, gap)
    pose_grid, has_pose = interpolate(pose.stamp, pose.values, ticks, gap, slice(3, 7))
    vel = np.full((len(ticks), 3), np.nan)
    vel[has_pose] = Rotation.from_quat(pose_grid[has_pose, 3:7]).inv().apply(pose_grid[has_pose, 7:10])
    return Grid((ticks - ticks[0]) / 1e9, imu_grid[:, 9],
                np.column_stack((vel, imu_grid[:, 4:7])), has_imu & has_pose,
                pose_grid[:, 2], esc.stamp, esc.values[:, :4] * RPM_TO_RAD_S, ticks, gap)


def choose_offset(grids, offsets, sos, pad, minimum, floor):
    xx, xy, yy = np.zeros(len(offsets)), np.zeros(len(offsets)), 0.
    count = 0
    for grid in grids:
        candidates = [grid.esc(offset) for offset in offsets]
        shared = grid.valid & (grid.altitude >= floor + .30)
        for shaft, support in candidates:
            shared &= support & (shaft > 0).all(axis=1)
        segments = runs(shared, minimum)
        for s in segments:
            y = smooth(grid.acc[s], sos, pad)
            yy += y @ y
            count += len(y)
            for index, (shaft, _) in enumerate(candidates):
                x = smooth(np.square(shaft[s]).sum(axis=1), sos, pad)
                xx[index] += x @ x
                xy[index] += x @ y
    if count == 0 or np.any(xx <= 0) or np.any(xy <= 0):
        raise ValueError("No usable calibration rows for ESC alignment")
    residual = np.sqrt(np.maximum(0., yy - xy**2/xx) / count) / nb.G0
    best = min(zip(residual, offsets), key=lambda pair: (pair[0], abs(pair[1]), pair[1]))[1]
    return int(best), dict(shared_rows=count, rmse_g_by_esc_query_offset_ms={
        str(offset / 1e6): float(error) for offset, error in zip(offsets, residual, strict=True)})


def prepare(grid, offset, minimum, floor):
    shaft, has_esc = grid.esc(offset)
    support = grid.valid & has_esc
    airborne = support & (grid.altitude >= floor + .30) & (shaft > 0).all(axis=1)
    segments = runs(airborne, minimum)
    if not segments:
        raise ValueError("No usable airborne runs")
    trace = np.column_stack((grid.time, shaft, grid.body))
    features = np.concatenate([p08.basis(trace[s], history=True)[:, FEATURES] for s in segments])
    imu = np.concatenate([grid.acc[s] for s in segments])
    used = np.concatenate([trace[s] for s in segments])
    speed = np.linalg.norm(used[:, 5:8], axis=1)
    quad = np.square(used[:, 1:5]).sum(axis=1)
    # Use the unchanged P08 backward-slew column, which resets at each run.
    coverage = np.column_stack((used[:, 1:], features[:, len(p08.TERMS) - 1], speed))
    count = dict(grid_rows=len(trace), samples_used=len(used), samples_masked=len(trace) - len(used),
                 unsupported_rows=int((~support).sum()), non_airborne_rows=int((support & ~airborne).sum()),
                 short_run_rows=int(airborne.sum()) - len(used), runs=len(segments))
    return used, imu, quad, features, speed, coverage, count, segments


def engine_plain(binary, kt, inputs):
    result = []
    for start in range(0, len(inputs), 100_000):
        payload = json.dumps({"kt_over_mass": kt}).encode() + b"\n"
        payload += np.asarray(inputs[start:start + 100_000], dtype="<f8").tobytes()
        output = engine(binary, "replay", payload=payload)
        values = np.frombuffer(output.stdout, dtype="<f8").reshape(-1, 2)
        if len(values) != len(inputs[start:start + 100_000]) or np.any(values[:, 1]):
            raise ValueError("Unexpected engine plain replay rows or range flags")
        result.append(values[:, 0])
    predicted = np.concatenate(result)
    difference = float(np.max(np.abs(predicted - kt * np.square(inputs[:, :4]).sum(axis=1))))
    if not np.isfinite(difference) or difference > 1e-10:
        raise ValueError("Engine plain and quadratic disagree")
    return predicted, difference


def fit(calibration):
    trace, y, quad, features, speed, coverage = [
        np.concatenate([data[i] for data in calibration]) for i in range(6)]
    history = np.asarray([float(f"{x:.11g}") for x in p08.solve(features.T @ features, features.T @ y)])
    simple = np.column_stack((quad, speed**2, trace[:, 7]))
    speed_coefficients, _, rank, _ = np.linalg.lstsq(simple, y, rcond=None)
    if rank != simple.shape[1]:
        raise ValueError("Unexcited speed regression")
    lower = np.r_[coverage[:, :4].min(), coverage[:, 4:].min(axis=0)]
    upper = np.r_[coverage[:, :4].max(), coverage[:, 4:].max(axis=0)]
    return fit_quadratic(quad, y), history, speed_coefficients, lower, upper


def excursions(coverage, lower, upper):
    low = np.maximum(0., lower[np.r_[0, 0, 0, 0, np.arange(1, len(lower))]] - coverage)
    high = np.maximum(0., coverage - upper[np.r_[0, 0, 0, 0, np.arange(1, len(upper))]])
    stats = {}
    for i, key in enumerate(RANGE_NAMES):
        cols = slice(0, 4) if i == 0 else slice(i + 3, i + 4)
        stats[key] = dict(below_rows=int((low[:, cols] > 0).any(axis=1).sum()),
                          above_rows=int((high[:, cols] > 0).any(axis=1).sum()),
                          worst_below=float(low[:, cols].max()), worst_above=float(high[:, cols].max()))
    return int(((low > 0) | (high > 0)).any(axis=1).sum()), stats


def metrics(error):
    return dict(rmse_g=rms(error), bias_g=float(error.mean()))


def meets(score):
    return score["rmse_g"] <= nb.RMS_LIMIT and abs(score["bias_g"]) <= nb.BIAS_LIMIT


def report_flight(key, group, grid, data, fitted, binary, sos, pad, bins, out, plot):
    trace, y, quad, features, speed, coverage, count, segments = data
    kt, history, speed_coefficients, lower, upper = fitted
    physical, equality = engine_plain(binary, kt, trace[:, 1:])
    predicted = dict(zip(MODELS, (kt * quad, features @ history, physical,
                                  np.column_stack((quad, speed**2, trace[:, 7])) @ speed_coefficients), strict=True))
    # Compact prediction arrays retain run boundaries from the full grid.
    compact = np.cumsum([0, *(s.stop - s.start for s in segments)])
    parts = [slice(a, b) for a, b in zip(compact[:-1], compact[1:], strict=True)]
    measured = filtered_runs(y, parts, sos, pad)
    vibration = rms((y - measured) / nb.G0)
    outside, departures = excursions(coverage, lower, upper)
    rows, detail, plot_values = [], {}, {}
    speed_group = np.searchsorted(bins, speed, side="right") - 1
    for model, raw in predicted.items():
        filt = filtered_runs(raw, parts, sos, pad)
        raw_error, error = (raw - y) / nb.G0, (filt - measured) / nb.G0
        primary, unfiltered = metrics(error), metrics(raw_error)
        row = dict(flight=key, group=group, model=model, **count, outside_envelope_rows=outside,
                   vibration_g=vibration, speed_p95_m_s=float(np.quantile(speed, .95)),
                   filtered_rmse_g=primary["rmse_g"], filtered_bias_g=primary["bias_g"],
                   unfiltered_rmse_g=unfiltered["rmse_g"], unfiltered_bias_g=unfiltered["bias_g"],
                   filtered_decision=("pass" if meets(primary) else "fail") if model != "speed_regression" else "informational",
                   unfiltered_decision=("pass" if meets(unfiltered) else "fail") if model != "speed_regression" else "informational")
        rows.append(row)
        detail[model] = dict(**row, speed_bins=[
            dict(low_m_s=low, high_m_s=bins[i+1] if i+1 < len(bins) else None,
                 count=int(m.sum()), filtered=metrics(error[m]) if m.any() else None,
                 unfiltered=metrics(raw_error[m]) if m.any() else None)
            for i, low in enumerate(bins) for m in [speed_group == i]
        ])
        plot_values[model] = error
    if key == plot:
        i = int(np.argmax(np.diff(compact)))
        selected = slice(compact[i], min(compact[i+1], compact[i] + 2400), 20)
        t = trace[selected, 0].tolist()
        def thin(values):
            return list(zip(t, values[selected].tolist(), strict=True))
        chart(out / "holdout-example.svg", key + " · first six seconds of longest valid run",
              "Seconds from first IMU sample",
              [("Body-z specific force (g)", {"Unfiltered IMU": thin(y / nb.G0), "10 Hz IMU": thin(measured / nb.G0)}),
               ("Filtered signed error (g)", {"Quadratic / engine": thin(plot_values["quadratic"]),
                                               "P08 reduced history": thin(plot_values["p08_reduced_history"]),
                                               "Speed regression": thin(plot_values["speed_regression"])}),
               ("Speed estimate (m/s)", {"Odometry speed": thin(speed)})])
    return rows, dict(group=group, **count, speed_max_m_s=float(speed.max()),
                      calibration_excursions=departures, outside_envelope_rows=outside,
                      engine_max_abs_delta_m_s2=equality, models=detail)


def summaries(rows):
    result = {}
    for group in ("calibration", "holdout", "extras_eight", "extras_automatic"):
        result[group] = {}
        for name in MODELS:
            selected = [row for row in rows if row["group"] == group and row["model"] == name]
            summary = dict(flights=len(selected), samples_used=sum(r["samples_used"] for r in selected),
                           samples_masked=sum(r["samples_masked"] for r in selected))
            for kind in ("filtered", "unfiltered"):
                decision = f"{kind}_decision"
                stats = {metric: [r[f"{kind}_{metric}"] for r in selected] for metric in ("rmse_g", "bias_g")}
                summary[kind] = (dict(passed=sum(r[decision] == "pass" for r in selected),
                                      failed=sum(r[decision] == "fail" for r in selected))
                                 if name != "speed_regression" else {})
                summary[kind].update({metric: nb.bootstrap(values) if group == "holdout"
                                      else {"mean": float(np.mean(values))} for metric, values in stats.items()})
            result[group][name] = summary
    return result


def run(archive, root, binary, out):
    path = out / "protocol.json"
    protocol = json.loads(path.read_text(encoding="utf-8"))
    spec = protocol["source"]
    if protocol["limits"] != dict(g0_m_s2=nb.G0, rmse_g=nb.RMS_LIMIT, absolute_bias_g=nb.BIAS_LIMIT):
        raise ValueError("Unexpected diagnostic limits")
    split = protocol["split"]
    members = {key: f"{INDOOR}/{key}/ros2bag.mcap" for group in split.values() for key in group["flights"]}
    actual = {p.relative_to(root).as_posix() for p in (root / INDOOR).rglob("ros2bag.mcap")}
    if len(members) != sum(len(group["flights"]) for group in split.values()) or set(members.values()) != actual:
        raise ValueError("Unpacked bags differ from protocol inventory")
    verify_archive(archive, spec["bytes"], spec["sha256"])
    hashes = verified_inputs(archive, root, [*members.values(), *CHECK_FILES])
    filt = protocol["filter"]
    rate = protocol["grid"]["rate_hz"]
    pad, minimum = filt["pad_samples"], filt["min_run_samples"]
    gap = protocol["grid"]["max_gap_ms"] * 10**6
    sos = butter(filt["order"], filt["cutoff_hz"], fs=rate, output="sos")
    start, end = protocol["alignment"]["esc_offset_candidates_ms"]
    step = int(protocol["alignment"]["step_ms"] * 10**6)
    offsets = np.arange(start * 10**6, end * 10**6 + 1, step)
    audits = {}
    processed = {}
    ground = {}

    def read(key, day):
        topics, compression = read_bag(root / members[key])
        audits[key] = audit_topics(topics, day, compression)
        audits[key]["frame_checks"] = audit_frames(topics, gap)
        if key in split["calibration"]["flights"]:
            pose = topics["pose"]
            ground[key] = float(np.median(pose.values[pose.stamp < pose.stamp[0] + 2*10**9, 2]))
        if key == CHECK_FLIGHT:
            processed.update(check_processed(root, topics["pose"], gap))
        return make_grid(topics, rate, gap)

    calibration = split["calibration"]
    grids = {key: read(key, calibration["utc"]) for key in calibration["flights"]}
    floor = float(np.median(list(ground.values())))
    offset, alignment = choose_offset(grids.values(), offsets, sos, pad, minimum, floor)
    training = {key: prepare(grid, offset, minimum, floor) for key, grid in grids.items()}
    fitted = fit(training.values())
    kt, history, speed_coefficients, lower, upper = fitted
    rows, flights = [], {}
    for label, group in split.items():
        for key in group["flights"]:
            grid = grids[key] if label == "calibration" else read(key, group["utc"])
            data = training[key] if label == "calibration" else prepare(grid, offset, minimum, floor)
            results, flight = report_flight(key, label, grid, data, fitted, binary, sos, pad,
                                            protocol["speed_bins_m_s"], out, protocol["plot"].split()[0])
            rows.extend(results)
            flights[key] = dict(**flight, audit=audits[key])
    result = dict(
        source=spec, protocol_sha256=hashlib.sha256(path.read_bytes()).hexdigest(), inputs_sha256=hashes,
        binary_sha256=hashlib.sha256(binary.read_bytes()).hexdigest(), processed_pose_check=processed,
        calibration=dict(**alignment, esc_query_offset_ms=offset / 1e6, kt_over_mass=kt, p08_ridge=p08.RIDGE,
                         ground_pose_medians_m=ground, ground_z_m=floor,
                         p08_reduced_coefficients=dict(zip(np.asarray(p08.TERMS + p08.HISTORY)[FEATURES],
                                                          history.tolist(), strict=True)),
                         speed_coefficients=speed_coefficients.tolist(),
                         envelope={key: [float(a), float(b)]
                                   for key, a, b in zip(RANGE_NAMES, lower, upper, strict=True)}),
        summaries=summaries(rows), flights=flights,
    )
    dump(out / "scores.json", result)
    csv_rows(out / "scores.csv", rows)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True, help="unpacked root containing datasets/")
    parser.add_argument("--binary", type=Path, default=BINARY)
    args = parser.parse_args()
    result = run(args.archive, args.data, args.binary, OUT)
    for group, summary in result["summaries"].items():
        counts = summary["quadratic"]
        print(group, counts["flights"], "flights,", counts["samples_used"], "used,", counts["samples_masked"], "masked")


if __name__ == "__main__":
    main()
