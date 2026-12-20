"""Measure contact order, mixed SIMD batches and friction writeback offline."""

import argparse
import csv
from itertools import permutations
import math
import os
from pathlib import Path
import subprocess
import tempfile

from contact_plot import plot
from landing_study import CASES, CRATE, ENGINE, ROOT, copy_sources, edit, parse, prepare, validate_controls

# These probes are inserted only in a disposable copy of the pinned solver.
# Exclude padding and inactive points. A supported lane is counted only when it
# has a positive normal impulse. Record which lanes would receive a correction
# without the per-lane restitution gate.
LANES = """
        let mut normal_load = zero;
        for point in &constraint.normal_part[..num] {
            normal_load += point.total_impulse();
        }
        let mut bounce = 0u32;
        let mut supported = 0u32;
        let mut change = 0u32;
        for lane in 0..SIMD_WIDTH {
            if constraint.manifold_id[lane].is_padding() || normal_load.extract(lane) <= 0.0 {
                continue;
            }
            if active.extract(lane) {
                bounce |= 1 << lane;
            } else {
                supported |= 1 << lane;
                if (patch.impulse - old).extract(lane).norm() > 1.0e-12 {
                    change |= 1 << lane;
                }
            }
        }
        if bounce != 0 && supported != 0 {
            std::println!("P02_LANES,{bounce},{supported},{change}");
        }
"""

# Verify the cache against the last substep and the net impulse against the
# full-step budget. Write one record per manifold, never one per corner.
BUDGET = """
        let mut last = SimdReal::zero();
        let mut full = SimdReal::zero();
        for point in &self.normal_part[..self.num_contacts as usize] {
            last += point.impulse;
            full += point.total_impulse();
        }
        let last_limit = self.limit * last;
        let full_limit = self.limit * full;
"""
PROBE = """
        let check_only = std::env::var_os("BLAZE_ASSERT_LIMITS").is_some();
        if check_only || std::env::var_os("BLAZE_AUDIT_CACHE").is_some() {
            let net = self.tangent_part.impulse + self.tangent_part.impulse_accumulator;
            for lane in 0..SIMD_WIDTH {
                if !self.manifold_id[lane].is_padding() {
                    let stored = warmstart_tangent_impulses.extract(lane).norm();
                    let applied = net.extract(lane).norm();
                    let last = last_limit.extract(lane);
                    let full = full_limit.extract(lane);
                    if check_only {
                        assert!(stored <= last + 1.0e-12 && applied <= full + 1.0e-12);
                    } else {
                        std::println!("P02_BUDGET,{stored},{last},{applied},{full}");
                    }
                }
            }
        }
"""


def instrument(temp, variant, passes=32):
    if variant == "stock":
        workspace = copy_sources(temp)
    else:
        workspace = prepare(temp, passes, substep=variant == "substep")
    source = temp / CRATE / "src/dynamics/solver/contact_constraint/contact_with_twist_friction.rs"
    gate = "            let delta = (patch.impulse[i] - old[i]).select(active, zero);"
    site = "        for i in 0..2 {\n" + gate
    if variant != "stock":
        edit(source, site, LANES + site)
    site = "        let warmstart_tangent_impulses = utils::canonicalize_zero(self.tangent_part.impulse);"
    edit(source, site, BUDGET + site + PROBE)
    return workspace


VARIANTS = ("stock", "coupled", "substep")
TOLERANCE = 1e-12  # N s


def build(workspace):
    return ["cargo", "test", "--offline", "--locked", "--release", "--manifest-path",
            str(workspace / "Cargo.toml"), "--target-dir", str(ENGINE / "target/contact-audit"),
            "-p", "engine-core", "--test", "alamein_contacts"]


def environment():
    return dict(os.environ, CARGO_PROFILE_RELEASE_LTO="off",
                CARGO_PROFILE_RELEASE_CODEGEN_UNITS="16")


def measure(workspace, variant, *, drops):
    env = environment()
    env.pop("BLAZE_ASSERT_LIMITS", None)
    filters = ["mixed::mixed_batches", "pad_order::all_orders"]
    if drops:
        env.update(BLAZE_AUDIT_CACHE="1", BLAZE_CONTACT_TRACE="1")
        filters = ["continuous::", "rebound_energy_and_landing"]
    else:
        env.pop("BLAZE_AUDIT_CACHE", None)
        if variant == "substep":
            env["BLAZE_ASSERT_LIMITS"] = "1"
    cmd = build(workspace) + ["--", "--include-ignored", "--nocapture", "--test-threads=1", *filters]
    result = subprocess.run(cmd, env=env, cwd=ROOT, stdout=subprocess.PIPE, text=True)
    if result.returncode:
        print(result.stdout[-1500:])
        result.check_returncode()
    return result.stdout


def budgets(log, variant):
    summaries = []
    pending = []
    for line in log.splitlines():
        if "P02_BUDGET," in line:
            stored, last, applied, full = map(float, line.partition("P02_BUDGET,")[2].split(","))
            if not all(math.isfinite(x) and x >= 0 for x in (stored, last, applied, full)):
                raise ValueError("Invalid impulse measurement")
            pending.append((stored - last, applied - full))
        if "P02_LAND," in line:
            name = line.partition("P02_LAND,")[2].split(",")[0]
            if not pending:
                raise ValueError(f"Missing friction samples for {name}")
            cache, net = zip(*pending)
            summaries.append(dict(variant=variant, case=name, checks=len(cache),
                                  cache_violations=sum(x > TOLERANCE for x in cache),
                                  net_violations=sum(x > TOLERANCE for x in net),
                                  peak_cache_excess_ns=max(0., max(cache)),
                                  peak_net_excess_ns=max(0., max(net))))
            pending.clear()
            if len(summaries) == len(CASES):
                break  # Ignore the separate inelastic control and ordinary K4 test.
    if [r["case"] for r in summaries] != CASES:
        raise ValueError("Missing or reordered landing budgets")
    return summaries


def mixed(log, variant, passes=32):
    records = []
    masks = []
    for line in log.splitlines():
        if "P02_LANES," in line:
            active, other, change = map(int, line.partition("P02_LANES,")[2].split(","))
            if (active not in (1, 2, 4, 8) or other != (15 ^ active) or change & ~other):
                raise ValueError("Expected one bouncing and three supported lanes")
            masks.append((active, change))
        if "P02_MIXED," in line:
            scenario, slot, count, *numbers = line.partition("P02_MIXED,")[2].split(",")
            dx, dv, spin, vz0, vz1 = map(float, numbers)
            if int(count) != 60 or (dx, dv, spin) != (0., 0., 0.) or not abs(vz0) < .1 or not .5 < vz1 < 2:
                raise ValueError("Mixed-contact controls failed")
            lane = ""
            if variant != "stock":
                if len(masks) != passes or len({m[0] for m in masks}) != 1:
                    raise ValueError("Missing mixed-batch evidence")
                lane = masks[0][0].bit_length() - 1
            records.append(dict(variant=variant, scenario=scenario, slot=int(slot), lane=lane,
                                witnessed_passes=len(masks), comparisons=int(count),
                                masked_passes=sum(bool(change) for _, change in masks),
                                max_position_error_m=dx, max_velocity_error_mps=dv,
                                max_spin_error_rad_s=spin, control_vz_mps=vz0, bounce_vz_mps=vz1))
            masks.clear()
    expected = [(s, k) for s in ("settled", "fresh") for k in range(4)]
    if masks or [(r["scenario"], r["slot"]) for r in records] != expected:
        raise ValueError("Incomplete mixed-contact test")
    if variant != "stock" and {r["lane"] for r in records if r["scenario"] == "fresh"} != set(range(4)):
        raise ValueError("Fresh impacts did not exercise all four lanes")
    return records


ORDER = ("order impact_tick apex_m peak_energy_ratio penetration_m peak_tilt_deg final_tilt_deg "
         "landed_tick rest_tick moving_landed_ticks airborne_landed_ticks dx_m dy_m drift_m "
         "incoming_hash tail_fail_ticks").split()


def orders(log, variant):
    records = []
    for line in log.splitlines():
        if "P02_ORDER," not in line:
            continue
        fields = line.partition("P02_ORDER,")[2].split(",")
        row = dict(variant=variant)
        for key, value in zip(ORDER, fields, strict=True):
            if key == "order":
                row[key] = value
            elif key.endswith(("_ticks", "_tick", "_hash")):
                row[key] = int(value)
            else:
                row[key] = float(value)
                if not math.isfinite(row[key]):
                    raise ValueError(f"Non-finite value for {key}")
        if row["impact_tick"] != 313 or not math.isclose(row["drift_m"], math.hypot(row["dx_m"], row["dy_m"])):
            raise ValueError("Invalid impact timing or displacement")
        failures = []
        if abs(row["apex_m"] / .12 - 1) > .02:
            failures.append("apex")
        if row["peak_energy_ratio"] > .25 + math.sqrt(2 * 9.80665 * .48) * .001 / .48:
            failures.append("energy")
        if row["peak_tilt_deg"] >= 90:
            failures.append("tilt")
        if row["moving_landed_ticks"] or row["airborne_landed_ticks"]:
            failures.append("detector")
        if not row["landed_tick"] or row["tail_fail_ticks"] or row["rest_tick"] > 2001:
            failures.append("settling")
        records.append(dict(row, failures="|".join(failures)))
    if [r["order"] for r in records] != ["".join(p) for p in permutations("0123")]:
        raise ValueError("Expected all 24 orders once each")
    return records


def export(out, logs):
    results = {"orders": [], "mixed": [], "friction": [], "drops": []}
    stock = None
    for variant in VARIANTS:
        drop_log, order_log = logs(variant)
        drops = parse(drop_log)
        if variant == "stock":
            stock = drops
        else:
            validate_controls(stock, drops)
        limits = budgets(drop_log, variant)
        trials = orders(order_log, variant)
        groups = mixed(order_log, variant)
        if variant == "coupled" and not any(r["masked_passes"] for r in groups):
            raise ValueError("Mixed test did not exercise a nonzero masked correction")
        pads = next(r for r in drops[1] if r["case"] == "pads")
        if any(pads[k] != trials[0][k] for k in ("drift_m", "apex_m", "peak_tilt_deg", "landed_tick")):
            raise ValueError("Identity permutation disagrees with ordinary four-pad drop")
        results["orders"].extend(trials)
        results["mixed"].extend(groups)
        results["friction"].extend(limits)
        results["drops"].extend(dict(variant=variant, **r) for r in drops[1])
        failed = sum(bool(r["failures"]) for r in trials)
        cache = sum(r["cache_violations"] for r in limits)
        net = sum(r["net_violations"] for r in limits)
        print(f"{variant} | {failed}/24 orders outside limits | {cache} cache and {net} net violations")
        if variant == "substep" and (failed or cache or net or drops[3]):
            raise ValueError(f"Revised solver failed the audit. Drop findings {drops[3]}")
    if len({r["incoming_hash"] for r in results["orders"]}) != 1:
        raise ValueError("Incoming state changed across orders or solver builds")
    out.mkdir(parents=True, exist_ok=True)
    for name, records in results.items():
        with (out / f"P02-{name}.csv").open("w", newline="", encoding="utf8") as file:
            writer = csv.DictWriter(file, fieldnames=records[0], lineterminator="\n")
            writer.writeheader()
            writer.writerows(records)
    plot(results["orders"], results["friction"], out / "P02-contact-audit.png")


def collect(variant):
    with tempfile.TemporaryDirectory(prefix="blaze-contacts-") as directory:
        workspace = instrument(Path(directory), variant)
        return measure(workspace, variant, drops=True), measure(workspace, variant, drops=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    export(parser.parse_args().out, collect)
