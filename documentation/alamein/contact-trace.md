# P02 · Inspect a landing in the Rust simulator

## Replay the study

From the repository root with Rust, Python 3.10+ and Matplotlib installed, cache the locked crates once. Run the study offline after that. The output directory can be outside the checkout.

```sh
cargo fetch --locked --manifest-path simulation-engine/Cargo.toml
python3 -B scripts/alamein/benchmarks/contact_trace.py --out ../contact-study
```

Start with [the plot](evidence/P02-contact-trace.png). Compare the four corners in [P02-impact.csv](evidence/P02-impact.csv) by matching their world X and Y coordinates across restitution values. Point order is local to the solver. It can change between steps.

- `frames.csv` contains the complete 2.5 s motion at 1 kHz for each drop. The key is `(e, tick)`. Heights refer to the centre of mass in metres above the plane. Tilt is the angle between body up and world up, so 180° is upside down.
- `points.csv` contains all positive normal impulses for the box against the ground. Group by the same key and sum the last column to recover the frame's total. Empty frames have zero impulse. The export checks this match.
- [P02-surfaces.csv](evidence/P02-surfaces.csv) reports a separate landing test with the simulated land detector active.

## Record your own contact points

For a configured `Simulation`, replace the ordinary step call inside your Rust experiment. Advance once per tick.

```rust
let mut rows = Vec::new();
for _ in 0..2500 {
    sim.step_with_contact_impulses(&BodyInput::default(), &mut rows);
    let end_tick = sim.state().steps;
    for row in &rows {
        println!("{end_tick} {} {} {:?} {} N·s",
                 row.part_id, row.with, row.point_m, row.impulse_ns);
    }
}
```

The [step method](../../simulation-engine/engine-core/src/sim.rs) clears the buffer on every call. Copy any rows you want to retain. The [record](../../simulation-engine/engine-core/src/environment.rs) gives the interval start in seconds, solver midpoint in metres, world normal toward the vehicle, signed separation in metres and positive normal impulse in N·s. The export uses the end tick. Point rows may reflect clustered contacts. Friction and twist are excluded. For persistent events use `sim.contacts()`. This API is local to engine-core.

## What the checks mean

The [K4 fixture](../validation/k4-rebound.md) is a level 100 × 100 × 40 mm box with 480 mm clearance and friction 0.5. Step 313 spans 312–313 ms. The solver starts applying impulses at **positive** separation (2.308 mm), before the aggregate event opens. A solver point above the plane at that step is expected.

The [test](../../simulation-engine/engine-core/tests/alamein_contacts/impulses.rs) checks the sum of normal impulses against `m × (Δvz + g × dt)` each tick. It also differences the first impacts at restitution 0 and 0.5. With identical incoming motion and diagonal inertia, the difference in the four normal moments `r × (J n)` predicts the spin change due to the final restitution pass. This cancellation applies to this paired fixture. General contacts also need frictional moments. The study checks consistency with the solver. Its [accuracy gates](PROGRESS.md#p02--rebound-remains-open) remain separate.

The [surface test](../../simulation-engine/engine-core/tests/alamein_contacts.rs) drops a 1.12 kg four-pad body through 100 mm vertically to the first corner. Tile, the 5° ramp and stair use friction 0.65 and restitution 0.05. Rigid turf uses 0.90 and 0. These are synthetic test inputs. The stair is one 150 mm rise with a 300 mm tread and two pad centres over the lip. The test checks actual finite slab distance at committed poses, up to 0.5 mm proximity for support, and motion below 0.001 m/s and 0.001 rad/s while landed. All four pads must remain supported for the last 300 ms. Results exclude compliant grass, powered descents, unsupported overhangs and steeper slopes.
