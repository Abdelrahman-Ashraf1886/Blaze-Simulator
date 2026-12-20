# P02 · Pad order and contact friction

A four-foot landing can change when only the order of the collision shapes changes. The stock solver exceeded 90° tilt in **18 of 24** orders. Two drops never registered landed by 2.5 s. Both isolated 32-pass experiments kept all 24 upright, but the [previous experiment](landings.md) sometimes saved too much friction for the next step.

![Stock, previous and revised solver drift and measured friction violations](evidence/P02-contact-audit.png)

## Reproduce

Use Rust, Python 3.12+ and Matplotlib. From the repository root, cache the pinned dependencies once. The remaining commands use offline Cargo builds. The last command is optional and uses Unix process accounting.

```sh
cargo fetch --locked --manifest-path simulation-engine/Cargo.toml
python3 -B scripts/alamein/benchmarks/contact_audit.py --out ../contacts
python3 -B scripts/alamein/benchmarks/contact_cost.py --out ../contacts
```

Open `../contacts/P02-contact-audit.png`. Read the drift axis in powers of ten. Each tick label is a permutation of four pad IDs. Preserve leading zeros when importing the CSVs. To run only the fast neighbour test on the installed solver, use the command below.

```sh
cargo test --offline --locked --manifest-path simulation-engine/Cargo.toml -p engine-core --test alamein_contacts mixed::mixed_batches -- --exact --nocapture
```

The [audit](../../scripts/alamein/benchmarks/contact_audit.py) builds the three configurations in disposable workspaces against the same verified crate archive. It adds measurement probes to each build. The simulator still ships stock Rapier 0.36.1. The revised solver must pass the [earlier landing checks](landings.md), the order sweep, both friction bounds and the mixed-batch tests. All builds must agree on pre-impact states and the separate zero-restitution control.

## What changed

During a physics tick, Rapier divides the work into substeps. At the end of the tick it saves the last substep’s impulse as a starting estimate for the next tick. For each contact patch, the experiment checks the friction constraint `||J_t|| ≤ μ Σ J_n` twice, once for the stored last substep and once for the net impulse over all substeps. The allowed numerical residual is 1e−12 N·s.

- **Stock** runs Rapier’s original restitution pass.
- **Before · coupled** runs 32 passes over the island. It projects the total tangential impulse against the whole tick’s friction limit, then assigns the correction to the last substep. That correction can exceed the last substep’s own allowance.
- **After · substep** runs 32 passes, recording which contacts are eligible before updating their normal impulses. A contact that loses its load during projection can release its friction. Each update changes only the last substep’s tangent impulse within its own new limit. Earlier impulses remain fixed.

The [friction measurements](evidence/P02-friction.csv) count non-padding manifold writebacks across the five [continuous drops](evidence/P02-drops.csv). The previous experiment exceeded the cache bound 99 times and the net bound seven times. The revision exceeded neither in 26,225 checks. The counts can overlap. The revised build also checks both bounds throughout the separate order and mixed tests. Its peak tilt in the 5° pitched drop **increased from 5.72° to 9.06°**, even as final horizontal drift fell from 88.06 to 59.40 mm. There is no measured physical reference for that transient yet.

## Controls and limits

- [All 72 landings](evidence/P02-orders.csv) use 480 mm clearance, friction 0.5, restitution 0.5 and a 1 ms step. The [order test](../../simulation-engine/engine-core/tests/alamein_contacts/pad_order.rs) permutes the four collision shapes across fixed mass slots on one rigid assembly. This avoids rounding changes in inertia summation. The test checks mass properties and the incoming state. Order describes the input geometry sequence. Rapier may schedule contacts differently. All revised first apices lay between 119.16 and 119.25 mm. Stock missed the height limit in 20 orders and the energy limit in all 24. A zero landing tick records no declaration.
- [Mixed contacts](evidence/P02-mixed.csv) compare restitution 0 and 0.5 on one box while observing three neighbours. One scenario starts with established support. The other brings all four boxes into contact together at different slip speeds. The [Rust test](../../simulation-engine/engine-core/tests/alamein_contacts/mixed.rs) requires equal pose, velocity and spin for each neighbour over 20 ticks, giving 480 comparisons per build. The experimental probes verify one bouncing and three loaded non-bouncing lanes per pass. Fresh impacts exercised each of the four SIMD lanes. The stock lane field is blank because its internal mask was not probed. The masked-pass count records a proposed change above 1e−12 N·s on an inactive lane that was discarded.
- [CPU results](evidence/P02-cost.csv) use Linux x86-64, Rust 1.100.1, release with LTO off and 16 codegen units. One warm-up and six timed runs per build rotate execution order. The [timer](../../scripts/alamein/benchmarks/contact_cost.py) measures child user plus system time for 60,000 simulated steps, including process startup, the detector and test assertions. Compilation and internal probes are excluded. Each timed run must match the instrumented order rows. Medians were 1.240 s stock, 2.654 s coupled and 2.383 s substep. The revision took about 1.92× stock CPU in this workload. Changing contact histories also changes the work performed. These timings depend on the machine and do not establish application frame rate.

Keep the experiments separate from production. Next, measure lower pass counts and timestep sensitivity against these same checks. Investigate tilted impacts and the remaining 4.50 mm worst-case drift before considering integration.
