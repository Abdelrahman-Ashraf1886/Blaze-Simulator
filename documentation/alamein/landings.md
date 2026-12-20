# P02 · Repeated impacts and landing detection

The [first-impact replay](k4-sweep.md) stopped at the first apex. This experiment runs the Rust simulator for 2.5 seconds without resetting velocity, orientation or contact history. The **before** traces use the locked Rapier 0.36.1. The **after** traces use a disposable solver build. The shipped simulator still uses the before configuration.

![Before and after comparison of measured height, tilt and landing timing](evidence/P02-landings.png)

## Reproduce the measurements

Use Rust, Python 3.12+ and Matplotlib. From the repository root, cache the dependencies once, then run the comparison offline.

```sh
cargo fetch --locked --manifest-path simulation-engine/Cargo.toml
python3 -B scripts/alamein/benchmarks/landing_study.py --out ../landings --strict
```

Open `../landings/P02-landings.png`. The [summary CSV](evidence/P02-landings.csv) includes all five cases in each build. The local `motion.csv` holds 25,000 tick records. Filter by `case` and `variant` to inspect an individual run. Each tick is 1 ms after release. Negative height means the centre of mass is below the upright rest reference. Use `penetration_m` for actual overlap with the floor.

The command prints open findings for both builds. With `--strict`, a candidate finding returns exit code 1 after export. Cargo test failures, mismatched controls and malformed measurements always stop the comparison. The [original stock audit](../../scripts/alamein/benchmarks/queue_rebound.py) still fails its strict checks.

## What changes in the experiment

The [driver](../../scripts/alamein/benchmarks/landing_study.py) checks the cached crate against its pinned checksum, copies the workspace and fixtures to a temporary directory, and uses a local path override there. Both runs use `--offline --locked`. The registry cache and repository lockfile stay unchanged. Experimental build products go to `simulation-engine/target/alamein-landing`.

For bouncy contacts in the 3D twist-friction solver, the experiment makes 32 passes across the island. This lets separate foot contacts interact. Each pass repeats the normal projection, then solves tangential friction at the patch centre with a bound of friction times the summed normal impulse over the step. Only lanes with an active bouncing point receive the tangential impulse change. That change goes into the last substep for writeback. The twist impulse still comes from the regular solver. These choices need more validation before use in the app.

## Reading the tests

The [Rust fixtures](../../simulation-engine/engine-core/tests/alamein_contacts/continuous.rs) use a rigid floor, 480 mm initial upright clearance, friction 0.5 and restitution 0.5. The initial states match between builds through the tick before the first normal impulse. A separate inelastic box drop must reproduce all 1,000 stock state hashes.

- **Box, single skid and four pads** fall vertically. All three reach 119.24–119.26 mm in the experiment. The existing K4 audit requires 120 mm ±2% and peak post-impact energy at most 25% of incident energy plus one step of travel (about 0.64 percentage points). Energy includes rotation and gravity relative to upright rest. The driver compares the traced results with ordinary, uninstrumented simulation steps and also runs the original centred-point control.
- **Slide and tilt** use four pads. Loads end at 100 ms, leaving either 3 m/s lateral speed or 5° pitch with zero spin. The tilted body hits on two feet first. Its energy ratio includes the interval while the centre of mass is still descending. Neither stress case uses the vertical rebound target. Horizontal drift is measured from first contact to the final pose.
- **Landing** requires ground contact and at most 0.1 mm air gap. Motion means speed ≥1 mm/s or spin ≥0.001 rad/s. Rest starts after the last unsupported or moving sample. The simulator must remain supported, still and flagged landed throughout the final 500 ms. The strict comparison requires zero moving landed ticks and flags any tilt reaching 90°. A rebound counts only after the lowest corner clears the floor by more than 1 mm with no normal impulse.
- **Penetration** uses the lowest vertex of every oriented part. All ten runs stayed below 0.107 mm. Each step also checks normal impulse against the change in vertical momentum after accounting for gravity.

The experiment removed the 194 moving landed ticks on the skid without changing the detector. It also delayed the box landing flag from 1,361 to 1,627 ms. These unpowered fixtures do not establish performance for a loaded airframe or sloping terrain.

## Does doubling the pass count resolve drift?

Re-run with a separate output directory to reproduce the [64-pass summary](evidence/P02-landings-64.csv).

```sh
python3 -B scripts/alamein/benchmarks/landing_study.py --out ../landings-64 --passes 64 --strict
```

| Measurement | Stock | 32 passes | 64 passes |
| --- | ---: | ---: | ---: |
| Four-pad vertical drop, horizontal drift (mm) | 164.86 | 3.11 | 2.80 |
| Four-pad vertical drop, peak tilt (°) | 15.28 | 0.70 | 0.67 |
| Four-pad vertical drop, first apex (mm) | 119.97 | 119.24 | 119.24 |
| Slide, start of sustained rest (ms) | 880 | 850 | 905 |

The extra passes reduce drift by 0.31 mm and delay rest in the slide by 55 ms. Both experimental runs meet the current gates. Keep 32 as the comparison default while checking contact order, mixed resting and bouncing constraints in one SIMD batch, friction warm starts, timestep sensitivity and CPU cost.
