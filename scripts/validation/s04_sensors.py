"""Build and run the S04 open-loop sensor and estimator evidence."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import math
import os
from pathlib import Path
from statistics import median
import subprocess
import sys

from s04_output import chart
from s04_px4_logs import publish as publish_px4

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "documentation/validation/S04"
ENGINE = ROOT / "simulation-engine"
BINARY = ENGINE / ("target/release/examples/s04_sensors" + (".exe" if os.name == "nt" else ""))
sys.path.insert(0, str(ROOT / "scripts/alamein/benchmarks"))
from px4_receiver import s04_runs
from s03_output import csv_rows, dump

CHANNELS = ("GNSS position", "GNSS velocity", "Barometer height", "Magnetometer heading")
INNOVATION_FIELDS = ("gnss_pos", "gnss_vel", "baro_z", "mag_yaw")
TRANSPORT = {"clockSkew", "stale", "dropout", "legacyOutage"}
KINDS = dict(correlatedNoise="Correlated noise", clockSkew="Clock skew", stale="Held packets",
             dropout="Dropped packets", imuClipping="IMU clipping", vibration="Vibration",
             magInterference="Magnetic interference", pressureDisturbance="Pressure disturbance",
             multipath="Multipath", legacyOutage="P05 GNSS outage")
TITLES = dict(receiver="Ordinary GPS", rtk="Fixed RTK")


def percentile(values, p):
    ordered = sorted(values)
    return ordered[math.ceil(p*len(ordered))-1] if ordered else None


def poisson_interval(count, hours):
    """Invert the Poisson CDF for equal-tailed 95% rate limits."""
    def solve(k, target):
        lo, hi = 0., 2.*(k+10)
        for _ in range(60):
            mu = (lo+hi)/2
            probability = sum(math.exp(i*math.log(mu) - mu - math.lgamma(i+1)) for i in range(k+1))
            if probability > target:
                lo = mu
            else:
                hi = mu
        return (lo+hi)/(2*hours)
    return [solve(count-1, .975) if count else 0., solve(count, .025)]


def score_actions(row, case, control):
    alarms = {"rejected", "coasted"}
    baseline = {(n["sensor"], n["receipt_ms"]) for n in control if n["action"] in alarms}
    start, end = case["startMs"], case["endMs"]
    row["latency_ms"] = None
    row["matched_alarms"] = 0
    row["resets"] = 0
    row["faulty_resets"] = 0
    row["gnss_resets"] = 0
    for n in row["notices"]:
        t = n["receipt_ms"]
        n["faulty_input"] = None
        if n["action"] == "reset":
            row["resets"] += 1
            sample = t - 80  # A reset occurs at fusion on the delayed horizon.
            lo, hi = start, end
            if "gnssOutageMs" in case:
                lo, _, restore = case["gnssOutageMs"]
                hi = restore + 3000
            n["faulty_input"] = int(n["sensor"] == case["sensor"] and lo <= sample < hi)
            row["faulty_resets"] += n["faulty_input"]
            row["gnss_resets"] += int(n["sensor"] == "gnss")
        if n["sensor"] == case["sensor"] and n["action"] in alarms and start <= t <= end+300:
            if (n["sensor"], t) in baseline:
                row["matched_alarms"] += 1
            elif row["latency_ms"] is None:
                row["latency_ms"] = t-start


def errors(row):
    return {f"{prefix}_{name}": row[key][i] for prefix, key in
            (("peak", "peaks"), ("post_peak", "post"), ("final", "final_error"))
            for i, name in enumerate(("position_m", "velocity_mps", "yaw_deg"))}


def aggregate(rows, protocol, hours, false_alarms):
    latencies = [r["latency_ms"] for r in rows if r["latency_ms"] is not None]
    recoveries = [r["recovery_ms"] for r in rows if r["recovery_ms"] is not None]
    count = len(rows)
    alarms = false_alarms / hours
    case = next(c for c in protocol["cases"] if (c["kind"], c["severity"]) ==
                (rows[0]["kind"], rows[0]["severity"]))
    incident = [[n for n in r["notices"] if n["sensor"] == case["sensor"]
                 and case["startMs"] <= n["receipt_ms"] <= case["endMs"] + protocol["recoveryLimitMs"]]
                for r in rows]
    p95 = percentile(latencies, .95)
    maxima = {key: max(errors(r)[key] for r in rows) for key in errors(rows[0])}
    return dict(mode=rows[0]["mode"], kind=rows[0]["kind"], severity=rows[0]["severity"],
                runs=count, detected=len(latencies), undetected=count-len(latencies),
                detection_rate=len(latencies)/count, latency_median_ms=median(latencies) if latencies else None,
                latency_p95_ms=p95, latency_worst_ms=max(latencies, default=None),
                false_alarms_per_hour=round(alarms, 3),
                **maxima, diverged=sum(r["diverged"] for r in rows),
                matched_alarms=sum(r["matched_alarms"] for r in rows),
                resets=sum(r["resets"] for r in rows), gnss_resets=sum(r["gnss_resets"] for r in rows),
                faulty_resets=sum(r["faulty_resets"] for r in rows),
                recovered=len(recoveries), recovery_median_ms=median(recoveries) if recoveries else None,
                recovery_p95_ms=percentile(recoveries, .95), recovery_worst_ms=max(recoveries, default=None),
                recovered_within_limit=sum(v <= protocol["recoveryLimitMs"] for v in recoveries),
                rejected_runs=sum(any(n["action"] == "rejected" for n in notices) for notices in incident),
                reset_runs=sum(any(n["action"] == "reset" for n in notices) for notices in incident),
                coasted_runs=sum(any(n["action"] == "coasted" for n in notices) for notices in incident),
                passed=len(latencies)/count >= protocol["detectionRateMin"] and p95 is not None
                and p95 <= protocol["p95DetectionLimitMs"] and alarms <= protocol["falseAlarmLimitPerHour"]
                and len(recoveries) == count and max(recoveries) <= protocol["recoveryLimitMs"])


def consistency(rows, p):
    by_mode = {}
    for mode in p["faultFreeModes"]:
        group = [r for r in rows if r["mode"] == mode]
        metrics = {}
        for label, dof, moments in [("kinematic NEES", 9, [r["nees"] for r in group]),
                                      *((label, dof, [r["nis"][i] for r in group])
                                        for i, (label, dof) in enumerate(zip(CHANNELS, (3, 3, 1, 1))))]:
            n = sum(m["n"] for m in moments)
            mean = sum(m["sum"] for m in moments) / (n*dof)
            coverage = sum(m["inside"] for m in moments) / n
            expected = p["consistency"]
            passed = expected["meanPerDof"][0] <= mean <= expected["meanPerDof"][1] and (
                expected["coverage"][0] <= coverage <= expected["coverage"][1])
            metrics[label] = dict(dof=dof, count=n, meanPerDof=round(mean, 5),
                                  coverage95=round(coverage, 5), passed=passed)
        hours = math.fsum(r["exposure_h"] for r in group)
        count = sum(r["alarm_episodes"] for r in group)
        reasons = Counter(n["reason"] for r in group for n in r["notices"] if n["action"] in ("rejected", "coasted"))
        by_mode[mode] = dict(seeds=[r["seed"] for r in group], metrics=metrics,
                             falseAlarmEpisodes=count, hours=hours, reasons=dict(reasons),
                             perHour=count/hours, poisson95PerHour=poisson_interval(count, hours),
                             falseAlarmPassed=count/hours <= p["falseAlarmLimitPerHour"])
    return by_mode


def names(row):
    return dict(mode=row["mode"], kind=row["kind"], severity=row["severity"], seed=row["seed"])


def rounded(row):
    return {k: round(v, 6) if isinstance(v, float) else v for k, v in row.items()}


def outputs(out, report, nominal, p):
    rows = report.pop("rows")
    cases = {(c["kind"], c["severity"]): c for c in p["cases"]}
    controls = {(r["mode"], r["seed"]): r for r in rows if r["kind"] == "nominal"}
    for r in rows:
        control = controls[r["mode"], r["seed"]]["notices"]
        case = cases.get((r["kind"], r["severity"]), dict(sensor=None, startMs=0, endMs=0))
        score_actions(r, case, control)
        r["diverged"] = int(r["post"][0] > p["divergenceM"])
    evaluation = [r for r in rows if r["kind"] != "nominal" and r["seed"] in p["evaluationSeeds"]]
    nominal_named = [r for r in controls.values() if r["seed"] in p["namedSeeds"]]
    groups = defaultdict(list)
    for row in evaluation:
        groups[row["mode"], row["kind"], row["severity"]].append(row)
    for mode in p["faultModes"]:
        results = [rounded(aggregate(group, p, nominal[mode]["hours"], nominal[mode]["falseAlarmEpisodes"]))
                   for (m, _, _), group in groups.items() if m == mode]
        csv_rows(out / f"{mode}-faults.csv", results)
        report[mode] = dict(passed=sum(r["passed"] for r in results), groups=len(results), faults=results,
                            faultFreeAlarmEpisodes=nominal[mode]["falseAlarmEpisodes"],
                            faultFreeHours=nominal[mode]["hours"],
                            poisson95PerHour=nominal[mode]["poisson95PerHour"],
                            named=[rounded(dict(seed=r["seed"], peak_wander_m=r["horizontal_wander_m"],
                                                peak_position_m=r["peaks"][0], peak_velocity_mps=r["peaks"][1],
                                                peak_yaw_deg=r["peaks"][2],
                                                passed=r["horizontal_wander_m"] < p[f"{mode}LimitM"]))
                                   for r in nominal_named if r["mode"] == mode])
    dump(out / "summary.json", report | dict(status="open", filter="S04 reference error-state filter",
                                             design="Open-loop estimator evaluation with a truth-driven controller",
                                             estimatorScope="Separate from PX4 EKF2 and ArduPilot EKF3"))
    csv_rows(out / "runs.csv", [
        rounded(names(r) | dict(latency_ms=r["latency_ms"], recovery_ms=r["recovery_ms"],
                               **errors(r), diverged=r["diverged"], matched_alarms=r["matched_alarms"],
                               resets=r["resets"], gnss_resets=r["gnss_resets"], faulty_resets=r["faulty_resets"],
                               alarm_episodes=r["alarm_episodes"])) for r in rows])
    csv_rows(out / "actions.csv", [names(r) | n for r in rows for n in r["notices"]])
    traces = [r for r in rows if r["errors"]]
    compact = lambda v: format(v, ".5g")
    csv_rows(out / "innovations.csv", [
        names(r) | dict(sample_ms=n["sample_ms"], receipt_ms=n["receipt_ms"], fusion_ms=n["fusion_ms"],
                        sensor=INNOVATION_FIELDS[n["channel"]], residual_0=compact(n["residual"][0]),
                        residual_1=compact(n["residual"][1]) if n["channel"] < 2 else None,
                        residual_2=compact(n["residual"][2]) if n["channel"] < 2 else None,
                        nis=compact(n["nis"]), gate=compact(n["gate"]),
                        window_per_dof=compact(n["window_per_dof"]), fused=int(n["fused"]))
        for r in traces for n in r["innovations"]
        if n["channel"] == {"imu": 1, "gnss": 0, "baro": 2, "mag": 3}[
            cases[r["kind"], r["severity"]]["sensor"]] or n["sample_ms"] % 1000 == 0])
    csv_rows(out / "errors.csv", [rounded(names(r) | e) for r in traces for e in r["errors"]])
    csv_rows(out / "gnss-slots.csv", [
        rounded(names(r) | {k: v for k, v in n.items() if k != "position_enu_m"}
                | dict(zip(("east_m", "north_m", "up_m"), n["position_enu_m"] or (None,)*3)))
        for r in traces if r["kind"] in TRANSPORT for n in r["gps"]])
    for mode in p["faultModes"]:
        plots(out, mode, traces, report[mode], p)


def plots(out, mode, traces, summary, p):
    title = TITLES[mode]
    case_map = {(c["kind"], c["severity"]): c for c in p["cases"]}
    panels = []
    metrics = [("position", "Position error", "m", "position_m"),
               ("velocity", "Velocity error", "m/s", "velocity_mps"),
               ("yaw", "Yaw error", "deg", "yaw_deg")]
    errors = {metric: [] for metric, *_ in metrics}
    for row in traces:
        kind, severity = row["kind"], row["severity"]
        if row["mode"] != mode or kind == "nominal" or severity == "low":
            continue
        c = case_map[kind, severity]
        start = c["startMs"]
        duration = (c["endMs"] - start)/1000
        span = (0, duration)
        label = KINDS[kind] + (f" ({severity})" if kind == "multipath" else "")
        channel = {"imu": 1, "gnss": 0, "baro": 2, "mag": 3}[c["sensor"]]
        scale = 100 if channel < 2 else 200
        nis = {n["sample_ms"]: n["nis"]/n["gate"] for n in row["innovations"] if n["channel"] == channel}
        timeline = range((start-4000)//scale*scale, (c["endMs"]+12000)//scale*scale+1, scale)
        key = {0: "GNSS position", 1: "GNSS velocity", 2: "Barometer", 3: "Magnetometer"}[channel]
        # Use the shared solid stroke for the innovation line.
        panels.append((f"{label}  /  {key}", {"Innovation ratio": [((t-start)/1000, nis.get(t)) for t in timeline],
                       "Gate": [(-4, 1), (duration+12, 1)]}, span))
        for i, (metric, description, _, field) in enumerate(metrics):
            limit = p["recoveryLimits"][mode][i]
            last = row["errors"][-1]["sample_ms"] / 1000
            errors[metric].append((label, {description: [(e["sample_ms"]/1000, e[field]) for e in row["errors"]],
                                           "Recovery limit": [(start/1000-4, limit), (last, limit)]},
                                   (start/1000, c["endMs"]/1000)))
    seed = p["representativeSeed"]
    chart(out / f"{mode}-innovations.svg", f"{title} innovations during sensor faults, seed {seed}",
          "Time from fault onset (s)", "NIS / gate", panels, (-4, 32), log=True)
    for metric, description, units, _ in metrics:
        chart(out / f"{mode}-{metric}-error.svg", f"{title} {description.lower()} during and after faults, seed {seed}",
              "Flight time (s)", f"{description} ({units})", errors[metric], (20, 112))
    series = summary["faults"]
    latency = []
    for kind in KINDS:
        group = [r for r in series if r["kind"] == kind]
        traces = {label: [(i + shift, None if r[field] is None else r[field]/1000)
                          for i, r in enumerate(group, 1)]
                  for label, field, shift in (("Median", "latency_median_ms", -0.12),
                                             ("95th percentile", "latency_p95_ms", 0.),
                                             ("Worst", "latency_worst_ms", 0.12))}
        detail = "  /  ".join(f'{r["severity"]}: {r["undetected"]}/{r["runs"]} undetected' for r in group)
        latency.append((f"{KINDS[kind]}  ({detail})", traces, None))
    chart(out / f"{mode}-latency.svg", f"{title} detection latency by fault and severity",
          "Severity in protocol order", "Detection latency (s)", latency, (0.5, 3.5),
          category={1: "First", 2: "Second", 3: "Third"}, dots=True)


def engine(stage, protocol, jobs, choice=None):
    command = [str(BINARY), stage, str(jobs)]
    if choice is not None:
        command.append(str(choice))
    result = subprocess.run(command, input=protocol, stdout=subprocess.PIPE, check=True, cwd=ROOT)
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--threads", type=int, choices=range(1, 7), default=4)
    args = parser.parse_args()
    raw = (OUT / "protocol.json").read_bytes()
    p = json.loads(raw)
    assert len(set(p["evaluationSeeds"])) >= 20
    assert len(set(p["tuningSeeds"])) >= 60 and len(set(p["falseAlarmSeeds"])) >= 100
    fresh = p["tuningSeeds"] + p["evaluationSeeds"] + p["falseAlarmSeeds"]
    assert len(fresh) == len(set(fresh)) and min(fresh) >= 3000 and not set(fresh).intersection(p["namedSeeds"])
    digest = sha256(raw.replace(b"\r\n", b"\n")).hexdigest()
    frozen = OUT / "tuning.json"
    previous = OUT / "revision-1/tuning.json"
    locked = frozen.exists() and json.loads(frozen.read_text()) != json.loads(previous.read_text())
    if locked and json.loads(frozen.read_text(encoding="utf-8"))["protocolSha256"] != digest:
        raise ValueError("protocol.json differs from the protocol locked by tuning.json")
    subprocess.run(["cargo", "build", "--release", "--locked", "--offline", "-j", "4",
                    "--manifest-path", str(ENGINE / "Cargo.toml"), "-p", "engine-core", "--example", "s04_sensors"],
                   cwd=ROOT, check=True)
    if not locked:
        runs = engine("tune", raw, args.threads)
        choices = []
        for i in range(len(p["candidates"])):
            selected = [r["result"] for r in runs if r["candidate"] == i]
            checks = consistency(selected, p)
            failed = sum(not r["passed"] for r in checks["reference"]["metrics"].values())
            alarms = sum(checks[m]["falseAlarmEpisodes"] for m in p["faultModes"])
            over = sum(not checks[m]["falseAlarmPassed"] for m in p["faultModes"])
            choices.append(dict(candidate=i, referenceFailures=failed, operationalAlarms=alarms,
                                overAlarmLimit=over, consistency=checks))
        choice = min(choices, key=lambda row: (row["overAlarmLimit"], row["referenceFailures"], row["operationalAlarms"], row["candidate"]))["candidate"]
        dump(frozen, dict(protocolSha256=digest, candidate=choice, thresholds=p["candidates"][choice],
                          tuningRuns=choices))
    choice = json.loads(frozen.read_text(encoding="utf-8"))["candidate"]
    print(f"Frozen threshold candidate {choice}. Checking fault-free estimator consistency.", flush=True)
    nominal = consistency(engine("validate", raw, args.threads, choice), p)
    dump(OUT / "consistency.json", nominal)
    for mode, report in nominal.items():
        passed = sum(r["passed"] for r in report["metrics"].values())
        print(f"{mode} consistency {passed}/{len(report['metrics'])} checks passed", flush=True)
    print("Scoring held-out sensor faults and receiver wander.", flush=True)
    report = engine("score", raw, args.threads, choice)
    outputs(OUT, report, nominal, p)
    publish_px4(OUT)
    status = "blocked: needs Linux with PX4 v1.16.0"
    dump(OUT / "px4-status.json", dict(status=status, runs=[r | dict(status=status) for r in s04_runs(p)]))
    size = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file())
    print(f"S04 evidence: {size:,} bytes", flush=True)
    if size >= 6_000_000:
        raise ValueError("S04 evidence exceeded 6 MB")


if __name__ == "__main__":
    main()
