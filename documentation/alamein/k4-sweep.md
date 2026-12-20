# P02 · K4 first rebound

A level 1 kg box dropped from 480 mm should rebound 120 mm at restitution 0.5 in the ideal vertical model. The released solver reaches 65.69 mm. A test-only replay reaches 119.26 mm and stays nearly level through the first apex. The experiment changes velocities once. The flight engine still uses the original solver.

![Matched K4 drops before and after the experimental first-impact replay](evidence/P02-sweep.png)

## Run it locally

With Rust, Python 3.10+ and Matplotlib installed, run these commands from the repository root. The first command caches the locked dependencies. Later runs can use the second command offline.

```sh
cargo fetch --locked --manifest-path simulation-engine/Cargo.toml
python3 -B scripts/alamein/benchmarks/k4_sweep.py --out ../k4
```

Open `../k4/P02-sweep.png` and [P02-sweep.csv](evidence/P02-sweep.csv). Select the seven rows with clearance 0.48 m and e = 0.5. The `OPEN normal` messages identify energy violations in the intermediate experiment. The Rust test also checks the coupled result. The export rejects missing, duplicated, non-finite or mismatched rows.

| Reference drop | Rapier | 32 normal passes | 32 coupled passes |
| --- | ---: | ---: | ---: |
| First apex above upright rest (mm) | 65.69 | 119.26 | 119.26 |
| Tilt at that apex (°) | 79.603 | 0.144 | 0.144 |
| Largest corner velocity error (m/s) | 1.1462 | < 1e−12 | < 1e−12 |
| Horizontal speed after impact (m/s) | 0.27045 | 0.27045 | < 1e−12 |
| Peak mechanical energy through apex / incident | 15.984% | 25.684% | 24.906% |

## How to interpret the comparison

The [isolated Rust study](../../simulation-engine/engine-core/src/environment/spin_study/k4/iterative.rs) uses the existing [K4 fixture](../validation/k4-rebound.md) with a 100 × 100 × 40 mm box, friction 0.5 and 1 ms steps. Three clearances (120, 480, 1,920 mm) and three restitution values (0.2, 0.5, 0.8) give nine paired drops.

1. **Rapier** runs unmodified. A second drop at zero restitution provides the state immediately before the restitution pass. The test matches incoming state, impact tick, height, contact order and lateral velocity. One reconstructed pass must reproduce the actual corner impulse increments, vertical speed and spin to within 1e−9 in their respective SI units.
2. **Normal** repeats projected Gauss–Seidel updates 2, 4, 8, 16 or 32 times. Each point keeps its original target normal speed. Each update projects the last substep's accumulated impulse onto nonnegative values and applies its change to linear and angular velocity. At eight passes the largest corner velocity error across the nine drops was below 4e−7 m/s. Even at 32, lateral motion persisted and five cases exceeded the early energy bound.
3. **Coupled** also corrects tangential slip at the patch centre on each of 32 passes. The arm runs vertically from the centre of mass to the average contact midpoint. Equal X and Y inertia gives the scalar inverse effective mass `1/m + arm_z²/Ix`. Horizontal momentum change gives the net tangential impulse in this fixture. Project the updated impulse onto a disk of radius `μ × total normal impulse`, then apply its change and moment. The test also checks sticking and saturation algebraically. These are aggregate patch constraints. They do not validate local sliding at individual feet.

For both replays, the experiment replaces the outgoing velocity and spin in a fresh copy of the drop at the first impact. Rapier integrates the ascent. The pose and contact cache retain their original values, which leaves a small initial tilt. The experiment stops at the first change from rising to descending. The chart uses the highest sampled centre of mass and its corresponding tilt. Spin, lateral speed and corner errors refer to the end of the impact step.

**Energy** includes translation and rotation. The CSV's kinetic ratio divides the immediate outgoing kinetic energy by the incoming kinetic energy. The mechanical ratio adds gravitational potential relative to upright rest to both energies and uses the largest outgoing value through the first turning step. The upper bound is `e² + sqrt(2gh) × dt / h`, allowing one impact step. All nine coupled results met the early bound, with worst apex error 1.074%. A full landing can reach a larger peak later.

## Timing and next checks

On Linux, run the following with other workloads idle. Each `P02_COST` row reports the coupled flag, pass count and median nanoseconds per replay over seven batches of 5,000 iterations. It times the four-row calculation only. Solver integration and frame time require separate benchmarks.

```sh
BLAZE_K4_BENCH=1 cargo test --release --locked --offline --manifest-path simulation-engine/Cargo.toml -p engine-core --lib k4_iterative_matrix -- --nocapture --test-threads=1
```

On the checkpoint 05 Linux x86-64 release build the isolated calculation took 45 ns for one normal pass, 500 ns for eight, 2,095 ns for 32 and 3,158 ns for 32 coupled passes on the 480 mm, e = 0.5 fixture. Timings vary with the machine and load. The CSV excludes them so independent reruns can compare numerical data byte for byte.

Before considering a runtime change, test repeated impacts with consistent contact histories, off-centre and oblique loads, a skid and four feet. Recheck the [full landing criteria](PROGRESS.md#p02--rebound-remains-open), including penetration and detector timing. This study leaves those criteria open.
