"""Build, measure and check the P02 1 kHz simulation profile offline."""

import argparse
import csv
import math
from pathlib import Path
import subprocess
import tempfile

import contact_audit as audit
from landing_study import ENGINE, ROOT, parse, prepare, validate_controls
from phase_plot import plot
from research_engine import PASSES, build, cargo, environment

HZ = (250, 500, 1000, 2000)
SWEEP = (1, 4, 8, 12, 16, 24, 32)
RATE = ("case hz impact_tick apex_m peak_energy_ratio penetration_m peak_tilt_deg "
        "final_tilt_deg landed_tick rest_tick moving_landed_ticks airborne_landed_ticks "
        "rebounds drift_m tail_fail_ticks incoming_hash")
TEXT = {"case", "surface", "part", "object", "kind", "preset", "metric"}


def read(log, tag, schema, count=None):
    fields = schema.split()
    result = []
    for line in log.splitlines():
        _, marker, values = line.partition("P02_" + tag + ",")
        if not marker or values == ",".join(fields):
            continue
        row = {}
        for k, s in zip(fields, values.split(","), strict=True):
            if k in TEXT:
                row[k] = s
            else:
                row[k] = int(s) if s.lstrip("-").isdigit() else float(s)
                if not math.isfinite(row[k]):
                    raise ValueError(f"Nonfinite {tag}.{k}")
        result.append(row)
    if not result or (count is not None and len(result) != count):
        raise ValueError(f"{tag} expected {count} rows, got {len(result)}")
    return result


def save(out, name, records):
    with (out / (name + ".csv")).open("w", newline="", encoding="utf8") as f:
        writer = csv.DictWriter(f, fieldnames=records[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(records)


def tests(workspace, targets, *filters, limits=False):
    args = [item for target in targets for item in ("--test", "alamein_" + target)]
    cmd = cargo(workspace, "test", "-p", "engine-core", *args, "--", "--include-ignored",
                "--test-threads=1", "--nocapture", *filters)
    env = environment()
    env.pop("BLAZE_AUDIT_CACHE", None)
    env.pop("BLAZE_ASSERT_LIMITS", None)
    if limits:
        env["BLAZE_ASSERT_LIMITS"] = "1"
    result = subprocess.run(cmd, text=True, stdout=subprocess.PIPE, cwd=ROOT, env=env)
    if result.returncode:
        print(result.stdout[-2000:])
        result.check_returncode()
    return result.stdout


def findings(row):
    errors = []
    travel = math.sqrt(2 * 9.80665 * .48) / row["hz"]
    upright = row["case"] != "tilt"
    if upright and abs(row["apex_m"] / .12 - 1) > .02:
        errors.append("apex")
    if row["peak_energy_ratio"] > (.25 if upright else 1.) + travel / .48:
        errors.append("energy")
    if row["penetration_m"] > travel + .0001:
        errors.append("penetration")
    if row["peak_tilt_deg"] >= 90:
        errors.append("tip")
    if row["moving_landed_ticks"] or row["airborne_landed_ticks"]:
        errors.append("detector")
    if not row["landed_tick"] or row["tail_fail_ticks"]:
        errors.append("settling")
    return "|".join(errors)


def sweep(out):
    rates, summaries = [], []
    incoming = {}
    initial_hashes = set()
    for passes in SWEEP:
        variant = "stock" if passes == 1 else "substep"
        with tempfile.TemporaryDirectory(prefix="blaze-sweep-") as folder:
            workspace = audit.instrument(Path(folder), variant, passes)
            log = tests(workspace, ["contacts"], "mixed::", "rate::", "pad_order::",
                        limits=passes == PASSES)
        cases = read(log, "RATE", RATE, 16)
        if [(r["hz"], r["case"]) for r in cases] != [
                (h, c) for h in HZ for c in ("box", "skid", "pads", "tilt")]:
            raise ValueError("Missing or reordered timestep measurements")
        for r in cases:
            key = r["hz"], r["case"]
            if incoming.setdefault(key, r["incoming_hash"]) != r["incoming_hash"]:
                raise ValueError(f"Unmatched release for {key}")
            rates.append(dict(passes=passes, **r, failures=findings(r)))
        orders = audit.orders(log, variant)
        initial_hashes.update(r["incoming_hash"] for r in orders)
        mixed = audit.mixed(log, variant, passes)
        failed = sum(bool(r["failures"]) for r in orders)
        reference = [r for r in cases if r["hz"] == 1000]
        failed_ref = sum(bool(findings(r)) for r in reference)
        summaries.append(dict(passes=passes, failed_orders=failed,
                              worst_drift_m=max(r["drift_m"] for r in orders),
                              worst_tilt_deg=max(r["peak_tilt_deg"] for r in orders),
                              failed_1khz_cases=failed_ref,
                              failed_all_rates=sum(bool(findings(r)) for r in cases),
                              neighbour_comparisons=sum(r["comparisons"] for r in mixed)))
        if passes == PASSES and (failed or failed_ref):
            raise ValueError("Research configuration failed the reference envelope")
        print(summaries[-1], flush=True)
    if initial_hashes != {incoming[1000, "pads"]}:
        raise ValueError("Inconsistent initial state in the order sweep")
    save(out, "P02-rates", rates)
    save(out, "P02-passes", summaries)
    return rates


def qualify(out):
    # No probes or test-only logging in the shipped executable. Run release
    # tests against this same source tree and build the sidecar last.
    with tempfile.TemporaryDirectory(prefix="blaze-qualification-") as folder:
        workspace = prepare(Path(folder), PASSES, substep=True)
        log = tests(workspace, ["rigid_body", "rotor"])
        log += tests(workspace, ["contacts"], "loaded::", "landing_on_", "thin_barrier_and_doorway",
                     "mixed::", "pad_order::", "engineering_door_and_hall_ranges")
        drops = parse(audit.measure(workspace, "substep", drops=True))
        stock = parse(audit.measure(ENGINE, "stock", drops=True))
        validate_controls(stock, drops)
        if drops[3] or any(r["failures"] for r in audit.orders(log, "substep")):
            raise ValueError("Uninstrumented research build failed contact gates")
        save(out, "P02-research-drops", drops[1])
        result = build(workspace)
    log += tests(ENGINE, ["inertia"])
    return log, result


def report(out, rates, log, smoke):
    linear = read(log, "CSV", "case hz position_error_m velocity_error_mps elapsed_us", 8)
    spin = read(log, "SPIN", "case hz metric relative_error", 4)
    offset, = read(log, "OFFSET", "dv_mps dw_radps coast_dv_mps coast_dw_radps", 1)
    inertia = read(log, "INERTIA", "preset parts mass_kg com_x_m com_y_m com_z_m "
                   "ixx iyy izz ixy ixz iyz rapier_relative_error", 3)
    loaded = read(log, "LOADED", "surface mass_kg com_x_m com_y_m com_z_m impact_tick "
                  "landed_tick rest_tick max_penetration_m peak_tilt_deg final_tilt_deg "
                  "max_energy_rise_j moving_landed_ticks airborne_landed_ticks loaded_pads "
                  "peak_step_normal_ns tail_normal_weight_ratio", 4)
    gear = read(log, "GEAR", "surface part object tick x_m y_m z_m nx ny nz separation_m impulse_ns", 16)
    rotor = read(log, "ROTOR", "case speed_mps first_tick events impulses peak_penetration_m "
                 "final_x_m final_z_m", 16)
    hits = read(log, "HIT", "case speed_mps tick kind part object x_m y_m z_m nx ny nz "
                "impulse_ns separation_m penetration_m")
    ccd = read(log, "CCD", "substeps z_after_one_m vz_after_two_mps", 2)
    surfaces = read(log, "SURFACE", "surface landed_s penetration_m peak_tilt_deg "
                    "final_tilt_deg moving_landed_ticks", 4)
    trials = audit.orders(log, "substep")
    required = {"tile", "turf", "ramp", "stair"}
    if {r["surface"] for r in loaded} != required or {r["surface"] for r in surfaces} != required:
        raise ValueError("Incomplete floor tests")
    if {(r["surface"], r["part"]) for r in gear} != {
            (s, f"pad{i}") for s in required for i in range(4)}:
        raise ValueError("Incomplete loaded contact records")
    if {(r["case"], r["speed_mps"]) for r in rotor} != {
            (c, speed) for c in ("body", "gear", "rotor", "clear", "wall")
            for speed in (1, 5, 10)} | {("sweep", 10)}:
        raise ValueError("Incomplete sweep cases")
    if [r["substeps"] for r in ccd] != [0, 1]:
        raise ValueError("Missing CCD control")
    for r in rotor:
        matching = [c for c in hits if (r["case"], r["speed_mps"]) == (c["case"], c["speed_mps"])]
        if len(matching) != r["impulses"] or bool(matching) != (r["case"] != "clear"):
            raise ValueError("Contact summary disagrees with per-point records")
    # The plots use the probed solver. Require the same trajectories in
    # the clean build used by the sidecar before publishing its results.
    with (out / "P02-research-drops.csv").open(newline="") as f:
        clean = {r["case"]: r for r in csv.DictReader(f)}
    reference = [r for r in rates if r["passes"] == PASSES and r["hz"] == 1000]
    if (set(clean) != {"box", "skid", "pads", "tilt", "slide"}
            or [r["case"] for r in reference] != ["box", "skid", "pads", "tilt"]):
        raise ValueError("Missing reference drops")
    for r in reference:
        for k, value in clean[r["case"]].items():
            if k != "case" and not math.isclose(float(value), r[k], rel_tol=1e-10, abs_tol=1e-12):
                raise ValueError(f"Instrumented and clean builds disagree on {r['case']} {k}")
    metrics = []

    def record(test, case, hz, metric, value, unit, condition, passed):
        metrics.append(dict(test=test, case=case, hz=hz, metric=metric, value=value,
                            unit=unit, criterion=condition, result="PASS" if passed else "FAIL"))

    for r in inertia:
        error = r["rapier_relative_error"]
        record("A02.1", r["preset"], "", "relative_inertia_error", error, "ratio",
               "at most 1e-9", error <= 1e-9)
    for key, value in offset.items():
        record("A02.2", "offset_force", 1000, key, value, "rad/s" if "dw" in key else "m/s",
               "below 1e-12", value < 1e-12)
    for r in linear:
        if r["hz"] == 1000:
            for k, unit in (("position_error_m", "m"), ("velocity_error_mps", "m/s")):
                record("T02.1", r["case"], 1000, k, r[k], unit, "below 0.01", r[k] < .01)
    for r in spin:
        record("T02.2", r["case"], r["hz"], r["metric"], r["relative_error"], "ratio",
               "below 0.01", r["relative_error"] < .01)
    for case in ("free_fall", "force_xyz"):
        errors = [r["position_error_m"] for r in linear if r["case"] == case]
        ratios = [b / a for a, b in zip(errors, errors[1:])]
        record("T02.3", case, "", "worst_error_ratio_after_doubling_hz", max(ratios),
               "ratio", "below 1", len(ratios) == 3 and max(ratios) < 1)
    for r in rates:
        if r["passes"] != PASSES:
            continue
        failures = findings(r)
        # Each off-design result remains visible even when it fails.
        if r["hz"] != 1000:
            metrics.append(dict(test="sensitivity", case=r["case"], hz=r["hz"],
                                metric="failed_checks", value=failures or "none", unit="",
                                criterion="outside 1 kHz profile", result="EXCLUDED"))
        else:
            record("T02.4", r["case"], 1000, "failed_checks", failures or "none", "",
                   "none", not failures)
            travel = math.sqrt(2 * 9.80665 * .48) / 1000
            if r["case"] != "tilt":
                record("T02.4", r["case"], 1000, "first_rebound", r["apex_m"], "m",
                       "0.120 +/- 2%", abs(r["apex_m"] / .12 - 1) <= .02)
            cap = (.25 if r["case"] != "tilt" else 1.) + travel / .48
            record("T02.4", r["case"], 1000, "peak_energy_ratio", r["peak_energy_ratio"],
                   "ratio", f"at most {cap:.9f}", r["peak_energy_ratio"] <= cap)
            record("T02.4", r["case"], 1000, "peak_penetration", r["penetration_m"],
                   "m", f"at most {travel + .0001:.9f}", r["penetration_m"] <= travel + .0001)
    record("T02.4", "pad_orders", 1000, "passed", sum(not t["failures"] for t in trials),
           "orders", "24/24", all(not t["failures"] for t in trials))
    for r in surfaces + loaded:
        count = r["moving_landed_ticks"] + r.get("airborne_landed_ticks", 0)
        label = ("loaded_" if "mass_kg" in r else "unloaded_") + r["surface"]
        record("T02.4", label, 1000, "invalid_landed_ticks", count, "ticks", "zero", count == 0)
    height = smoke["height_at_469ms_m"]
    record("T02.4", "sidecar", 1000, "height_at_469ms", height, "m",
           "0.120 +/- 2% and repeat equal", abs(height / .12 - 1) <= .02 and smoke["repeat_equal"])
    for r in rotor:
        clear = r["case"] == "clear"
        record("T02.5", f'{r["case"]}_{r["speed_mps"]}mps', 1000, "events", r["events"],
               "events", "zero" if clear else "positive", (r["events"] == 0) == clear)
    record("A02.4", "thin_ledge", 250, "ccd_stop_z", ccd[1]["z_after_one_m"], "m",
           "0.7665 +/- 1e-6", abs(ccd[1]["z_after_one_m"] - .7665) < 1e-6)
    if any(r["result"] == "FAIL" for r in metrics):
        raise ValueError([r for r in metrics if r["result"] == "FAIL"])
    for name, rows in (("linear", linear), ("inertia", inertia), ("loaded", loaded),
                       ("gear", gear), ("rotor", rotor), ("hits", hits), ("ccd", ccd),
                       ("floors", surfaces), ("sidecar", [smoke])):
        save(out, "P02-" + name, rows)
    plot(rates, linear, out, PASSES)
    save(out, "rigid-body", metrics)
    print("P02 research profile at 1 kHz passed.", out / "rigid-body.csv")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ENGINE / "target/p02/results")
    out = parser.parse_args().out
    out.mkdir(exist_ok=True, parents=True)
    rates = sweep(out)
    report(out, rates, *qualify(out))


if __name__ == "__main__":
    main()
