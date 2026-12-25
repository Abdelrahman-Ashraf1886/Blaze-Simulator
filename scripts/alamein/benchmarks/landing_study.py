"""Run full P02 landings with stock Rapier and an isolated source experiment."""

import argparse
import csv
import hashlib
import math
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[3]
ENGINE = ROOT / "simulation-engine"
CRATE = "rapier3d-f64-0.36.1"
CHECKSUM = "f4588855e9c5451702147b5c6ddff4d93887f1e59c9504b6ac3571818f6ec3d2"

# Apply the full-step friction budget at the patch centre. Rapier stores
# the last substep separately from all preceding substeps. Keep that split
# for writeback. Select per SIMD lane, including mixed bouncy/resting batches.
FULL_STEP = """
        let zero = SimdReal::zero();
        let mut active = zero.simd_lt(zero);
        let mut total = zero;
        for (info, point) in self.infos[..num].iter().zip(&constraint.normal_part[..num]) {
            active = active | (info.restitution_seed.simd_lt(zero)
                & point.total_impulse().simd_gt(zero));
            total += point.total_impulse();
        }
        let limit = constraint.limit * total;
"""

# In the revised experiment only the last substep is adjustable. Earlier
# impulses have already moved the bodies and must keep their own budgets.
LAST_STEP = """
        let mut last = zero;
        for point in &constraint.normal_part[..num] {
            last += point.impulse;
        }
        let limit = constraint.limit * last;
"""

FRICTION = """
        let axes = [&constraint.tangent1, &constraint.dir1.gcross(constraint.tangent1)];
        let mut patch = constraint.tangent_part;
        patch.rhs = patch.rhs_wo_bias;
        @accumulate
        let old = patch.impulse;
        patch.solve(axes, &constraint.im1, &constraint.im2, limit,
                    &mut solver_vel1.clone(), &mut solver_vel2.clone());
        for i in 0..2 {
            let delta = (patch.impulse[i] - old[i]).select(active, zero);
            constraint.tangent_part.impulse[i] += delta;
            patch.impulse[i] = delta;
        }
        patch.warmstart(axes, &constraint.im1, &constraint.im2,
                        &mut solver_vel1, &mut solver_vel2);
"""


def edit(path, old, new):
    text = path.read_text(encoding="utf8")
    if text.count(old) != 1:
        raise ValueError(f"Expected one patch site in {path}")
    path.write_text(text.replace(old, new), encoding="utf8")


def copy_sources(temp):
    """Copy sources and redirect only the verified pinned dependency."""
    home = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo"))
    cache = home / "registry/cache"
    archive = next((p for p in cache.glob(f"*/{CRATE}.crate")
                    if hashlib.sha256(p.read_bytes()).hexdigest() == CHECKSUM), None)
    if archive is None:
        raise RuntimeError(f"Missing pinned {CRATE}. Run cargo fetch --locked first.")
    workspace = temp / "simulation-engine"
    shutil.copytree(ENGINE, workspace, ignore=shutil.ignore_patterns("target", ".git"))
    for fixture in ("src/domain/alamein-colliders.json", "src/domain/alamein-registration.json", "database/reference/physics.v1.json",
                    "scripts/release/fixtures/self-check.json", "tests/fixtures/aero-cases.json",
                    "tests/fixtures/propulsion-cases.json", "documentation/alamein/quad_x.yaml",
                    "documentation/alamein/wind-field.yaml", "documentation/alamein/wind-field-campus.yaml",
                    "scripts/alamein/world/register.json"):
        (temp / fixture).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / fixture, temp / fixture)
    lock = workspace / "Cargo.lock"
    entry, = (p for p in tomllib.loads(lock.read_text())["package"]
              if p["name"] == "rapier3d-f64")
    if entry["checksum"] != CHECKSUM or f'{entry["name"]}-{entry["version"]}' != CRATE:
        raise ValueError("Rapier pin changed. Review solver experiment before reuse.")
    # A local dependency has no registry source or checksum. Keep --locked.
    edit(lock, f'source = "{entry["source"]}"\nchecksum = "{CHECKSUM}"\n', "")
    with tarfile.open(archive, "r:gz") as source:
        source.extractall(temp, filter="data")
    with (workspace / "Cargo.toml").open("a", encoding="utf8") as file:
        file.write(f'\n[patch.crates-io]\nrapier3d-f64 = {{ path = "../{CRATE}" }}\n')
    return workspace


def prepare(temp, passes, *, substep=False):
    if passes not in (4, 8, 12, 16, 24, 32, 64):
        raise ValueError("Unsupported sweep count")
    workspace = copy_sources(temp)
    solver = temp / CRATE / "src/dynamics/solver"
    # Sweep across the whole island, including different pad manifolds.
    edit(solver / "staged_island_solver/worker.rs", "        if has_bouncy {",
         "        for _ in 0..(if !has_bouncy { 0 } else if ctx.use_twist { "
         + str(passes) + " } else { 1 }) {")
    site = "        bodies.scatter_vels(constraint.solver_vel1, solver_vel1);"
    source = solver / "contact_constraint/contact_with_twist_friction.rs"
    if substep:
        # Freeze eligibility before projection, so even a point that loses
        # its load during this pass can release its old friction impulse.
        start = "        let num = constraint.num_contacts as usize;\n        for (info, normal_part)"
        edit(source, start, """        let num = constraint.num_contacts as usize;
        let zero = SimdReal::zero();
        let mut active = zero.simd_lt(zero);
        for (info, normal_part)""")
        line = "            normal_part.solve_restitution("
        edit(source, line, """            active = active | (info.restitution_seed.simd_lt(zero)
                & normal_part.total_impulse().simd_gt(zero));
""" + line)
    accumulate = "" if substep else "patch.impulse += patch.impulse_accumulator;"
    friction = (LAST_STEP if substep else FULL_STEP) + FRICTION.replace("@accumulate", accumulate)
    edit(source, site, friction + site)
    return workspace


def run(workspace):
    cmd = ["cargo", "test", "--offline", "--locked", "--manifest-path",
           str(workspace / "Cargo.toml"), "-p", "engine-core", "--test", "alamein_contacts"]
    if workspace != ENGINE:
        cmd += ["--target-dir", str(ENGINE / "target/alamein-landing")]
    cmd += ["--", "--nocapture", "--test-threads=1", "continuous::", "rebound_energy_and_landing"]
    result = subprocess.run(cmd, cwd=ROOT, env={**os.environ, "BLAZE_CONTACT_TRACE": "1"},
                            text=True, stdout=subprocess.PIPE)
    if result.returncode:
        print(result.stdout[-1500:])
        result.check_returncode()
    return result.stdout


VERTICAL = ["box", "skid", "pads"]
CASES = [*VERTICAL, "slide", "tilt"]
FRAME = ("case tick height_m vz_mps lateral_mps spin_rad_s tilt_deg normal_impulse_ns "
         "landed supported state_hash").split()
SUMMARY = ("case impact_tick apex_m peak_energy_ratio penetration_m peak_tilt_deg "
           "final_tilt_deg landed_tick rest_tick moving_landed_ticks airborne_landed_ticks "
           "rebounds drift_m").split()


def rows(log, tag, columns):
    for line in log.splitlines():
        _, match, data = line.partition(tag + ",")
        if match:
            row = {}
            for key, raw in zip(columns, data.split(","), strict=True):
                if key in ("case", "support"):
                    row[key] = raw
                elif key.endswith(("_tick", "_ticks")) or key in (
                        "tick", "landed", "supported", "rebounds", "state_hash"):
                    row[key] = int(raw)
                else:
                    row[key] = float(raw)
                    if not math.isfinite(row[key]):
                        raise ValueError(f"Non-finite {tag} value for {key}")
            yield row


def parse(log):
    from queue_rebound import IMPACT, audit

    frames = list(rows(log, "P02_MOTION", FRAME))
    cases = list(rows(log, "P02_LAND", SUMMARY))
    control = list(rows(log, "P02_ZERO", ["tick", "state_hash"]))
    drops = list(rows(log, "P02_BOUNCE", IMPACT))
    if ([r["case"] for r in cases] != CASES
            or [r["support"] for r in drops] != ["point", *VERTICAL]
            or [r["tick"] for r in control] != list(range(1, 1001))
            or len(frames) != 2500 * len(CASES)):
        raise ValueError("Missing, reordered or duplicate landing records")
    failures = list(audit(drops))
    for i, case in enumerate(cases):
        name = case["case"]
        trace = frames[2500 * i:2500 * (i + 1)]
        if any(r["case"] != name or r["tick"] != t or r["normal_impulse_ns"] < 0
               or r["landed"] not in (0, 1) or r["supported"] not in (0, 1)
               for t, r in enumerate(trace, 1)):
            raise ValueError(f"Invalid landing trace for {name}")
        landed = [r for r in trace if r["landed"]]
        hit = next(r["tick"] for r in trace if r["normal_impulse_ns"] > 0)
        moving = sum(math.hypot(r["lateral_mps"], r["vz_mps"]) >= .001 or r["spin_rad_s"] >= .001
                     for r in landed)
        if (hit != case["impact_tick"] or not landed or landed[0]["tick"] != case["landed_tick"]
                or moving != case["moving_landed_ticks"] or any(not r["supported"] for r in landed)
                or case["airborne_landed_ticks"] != 0):
            raise ValueError(f"Detector or impact mismatch for {name}")
        if name in VERTICAL:
            # Compare observed contact trajectories with the ordinary (untraced)
            # engine API that supplies the existing K4 accuracy gates.
            drop = drops[i + 1]
            if (abs(drop["apex_m"] - case["apex_m"]) > 1e-8
                    or abs(drop["peak_returned_J"] / drop["incident_J"] - case["peak_energy_ratio"]) > 1e-8
                    or abs(drop["penetration_m"] - case["penetration_m"]) > 1e-8
                    or drop["moving_landed_ticks"] != moving
                    or round(drop["first_landed_s"] * 1000) != case["landed_tick"]):
                raise ValueError(f"Traced and untraced drop disagree for {name}")
        elif moving:
            failures.append(f"{name}: motion during {moving} landed ticks")
        if case["peak_tilt_deg"] >= 90:
            failures.append(f"{name}: tilt reached or exceeded 90 degrees")
    return frames, cases, control, failures


def validate_controls(stock, candidate):
    if stock[2] != candidate[2]:
        raise ValueError("Zero-restitution control changed")
    for i, (before, after) in enumerate(zip(stock[1], candidate[1], strict=True)):
        start = i * 2500
        stop = start + before["impact_tick"] - 1
        if (before["impact_tick"] != after["impact_tick"]
                or stock[0][start:stop] != candidate[0][start:stop]):
            raise ValueError(f"Inputs or impact timing changed for {before['case']}")


def compare(stock, candidate):
    validate_controls(stock, candidate)
    frames, cases = [], []
    for variant, (trace, summary, _, failures) in (("stock", stock), ("candidate", candidate)):
        frames.extend(dict(variant=variant, **r) for r in trace)
        cases.extend(dict(variant=variant, **r) for r in summary)
        for failure in failures:
            print(f"OPEN {variant} {failure}")
    return frames, cases


def save(out, frames, cases, passes):
    from landing_plot import plot

    out.mkdir(parents=True, exist_ok=True)
    summary = [dict(r, passes=passes if r["variant"] == "candidate" else 1) for r in cases]
    for name, measurements in (("motion.csv", frames), ("P02-landings.csv", summary)):
        with (out / name).open("w", newline="", encoding="utf8") as file:
            writer = csv.DictWriter(file, fieldnames=measurements[0], lineterminator="\n")
            writer.writeheader()
            writer.writerows(measurements)
    plot(frames, cases, out / "P02-landings.png", passes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--strict", action="store_true",
                        help="Exit 1 for open candidate checks. Stock findings are always reported.")
    parser.add_argument("--passes", type=int, choices=(32, 64), default=32,
                        help="Restitution passes in the isolated candidate (default 32)")
    args = parser.parse_args()
    stock = parse(run(ENGINE))
    with tempfile.TemporaryDirectory(prefix="blaze-landings-") as temp:
        candidate = parse(run(prepare(Path(temp), args.passes)))
    frames, cases = compare(stock, candidate)
    save(args.out, frames, cases, args.passes)
    print(f"{len(frames)} motion samples, {len(cases)} landings. "
          f"1,000 inelastic state hashes matched. Candidate findings: {len(candidate[3])}")
    if args.strict and candidate[3]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
