# P00 · Quad X reference

This synthetic one-kilogram quad is the common input for repeatability checks. It has no measured motor curves, identified propeller geometry or calibrated airframe. Use the [test record](PROGRESS.md) to interpret results.

## Rebuild the hover from a clean checkout · T00.1

Use a fresh checkout of the revision under review with stable Rust, Cargo, a native linker and Python 3.9 or newer. The following POSIX commands run from the repository root. An empty status and an unused target directory keep earlier builds out of the comparison. No Unreal installation is required.

```sh
set -eu
git rev-parse HEAD
test -z "$(git status --porcelain)"
OUT="$(mktemp -d)"
export CARGO_TARGET_DIR="$OUT/target"
cargo build --release --locked --manifest-path simulation-engine/Cargo.toml --features engine-host/autopilot
python3 -B scripts/alamein/baseline/capture_pair.py --repo . \
  --binary "$CARGO_TARGET_DIR/release/drone-engine" --out "$OUT/hover"
echo "$OUT/hover/comparison.json"
```

Keep the entire hover directory. The report records the Git revision, tool versions, binary and fixture hashes, and two run summaries. The shared input stream is in `requests.ndjson`. Inspect `status` and `trace_comparison.first_divergence`. An `equal` result means both 20 s scenarios passed, with identical recorded channels and final state hashes on this build. Compare `runs[].report.finalStateHash` separately to the fixture’s `scenario.expectedHash` of `a9e5e5fc53fd27b9`. Treat a difference as a finding to investigate. Missing tool versions and external firmware runs remain unverified.

## Vehicle and units · A00.2

The [release fixture](../../scripts/release/fixtures/self-check.json) defines engine version 0.8.0. Paths in this table start at `vehicleLoad`. Body axes point forward, left and up.

| Fixture field | Reference value |
| --- | --- |
| `vehicle.totalMassKg`, `vehicle.com` | 1 kg at (0, 0, 0) m |
| `vehicle.inertia` | Diagonal (0.01, 0.01, 0.02) kg·m², all cross terms zero |
| `vehicle.parts[0].shape.halfExtents` | Single body box with half sizes (0.05, 0.05, 0.02) m |
| `vehicle.motors[].position`, `spin` | m1 (0.15, −0.15, 0) and m2 (−0.15, 0.15, 0) m CCW. m3 (0.15, 0.15, 0) and m4 (−0.15, −0.15, 0) m CW |
| `vehicle.motors[].thrustAxis` | All four along unit vector (0, 0, 1) |
| `propulsion.motors[]` | Each motor has `kvRadPerSV` 100 rad/(s·V), `resistanceOhm` 0.1 Ω, `noLoadCurrentA` 0.5 A and `inertiaKgM2` 2 × 10⁻⁵ kg·m² |
| `propulsion.motors[]` | `thrustCoefNs2` 2 × 10⁻⁵ N·s² and `torqueCoefNms2` 10⁻⁷ N·m·s² at `referenceDensityKgM3` 1.225 kg/m³ |
| `propulsion.battery` | `openCircuitVoltageV` 10 V, `internalResistanceOhm` 0.01 Ω, `capacityC` 18,720 C (5.2 Ah) |
| `aero.cdBody`, `aero.areaM2` | Dimensionless drag coefficients (1, 1, 1) and projected areas (0.01, 0.01, 0.01) m² |

The [physics defaults](../../simulation-engine/engine-core/src/sim.rs) use 1 ms per step and downward gravity of 9.80665 m/s². The fixture’s `scenario.requests[0].config` sets air density to 1.225 kg/m³ and the charge cutoff to 1,000 mAh. The separate `flight.requests[0]` starts at (0, 0, 0.02) m in free space with sensor seed −12. Inspect the saved requests for overrides in each experiment.

## Test environments and limits

- **Flat floor** at z = 0 m. A level body at z = 0.02 m has its lower face on the floor.
- **Measurement room** uses the same floor with four 4 m walls. Inner faces bound x and y at ±5 m. There is no roof. Both environments use friction 0.5 and restitution 0. These are benchmark choices.
- **Campus** uses the separate V8 authoring kit. Run the [asset preflight](../../scripts/alamein/baseline/README.md) with the extracted kit. A missing kit leaves T00.2 untested.
- **Contact limits** include rebound with multiple contacts and clearance above raised obstacles. Check sustained contact and vertical speed after the first hit. For obstacle clearance, subtract the local support height from the lowest point of the vehicle. World z alone cannot establish a safe gap.

## Repeat the command gap and landing · A00.4

From the repository root, use the release sidecar built above and a new output folder. The experiment needs Python's standard library. The two optional figures need Matplotlib.

```sh
python3 -B scripts/alamein/baseline/flight_pair.py --binary "$CARGO_TARGET_DIR/release/drone-engine" --out "$OUT/gap"
python3 -B scripts/alamein/benchmarks/flight_gap.py "$OUT/gap"
python3 -B scripts/alamein/benchmarks/sensor_timing.py "$OUT/gap"
```

If using a regular in-tree release build, omit `--binary`. The script writes exact input requests, two CSV traces and a JSON report. Preserve the entire folder to reproduce a result. [Clean build report](evidence/P00-clean.json) · [Flight report](evidence/P00-flight.json). The latter records the base commit with a dirty flag because the timestamp feature and runner were tested before committing. It includes the binary and runner digests.

| Simulation time | Input to the position controller |
| --- | --- |
| 0 to 1 s | Land on the floor, verify rest |
| 1 to 12 s | Take off to 1.5 m above initial centre of mass |
| 12 to 13 s | Hold and check altitude |
| 13 to 13.5 s | Positive vertical stick at 0.5 |
| 13.5 to 14.5 s | Drop simulated source packets. Compare two responses to the same gap |
| 14.5 to 17.5 s | Resume fresh hold commands and check settling |
| 17.5 to 27.5 s | Land. Require ground contact, completed landing and a stable final second |

The source normally updates every 20 ms. The **before** case retains the last climb input. The **after** case selects Hold at 13.68 s, 200 ms after the final good packet at 13.48 s. This policy lives in the benchmark. The test keeps advancing the real Blaze session with a resolved input during the outage. It does not measure radio loss, a firmware failsafe or real aircraft behavior. The peak window includes one second after commands resume.

Each case runs twice in one process, restarting the session with 100 and 33 tick request boundaries. The test compares all selected channels on a 10 ms grid and the final state hash. It checks nominal rest within 1 mm, vertical speed below 0.01 m/s at rest, hover within 3 cm and a 0.1 m lateral envelope. These thresholds apply only to this fixture. End-to-end run duration is simulated time.

## Sensor timing · T01.4

For a sampled `flight.session.start`, set `includeSensorTiming` to `true` with `sampleEverySteps` and at least one active sensor. Read channels by name. For each of `gyro`, `accelerometer`, `barometer`, `gps`, the two appended columns are `sensor.<name>.acquiredStep` and `sensor.<name>.deliveredStep`. Disabled, pending and invalid readings have null ticks. Previously delivered readings retain both ticks until replaced. The columns describe the raw measurement, independent of controller feedback and display refresh. Omit the flag to keep the historical channel layout.

Use the session's `dtS` to convert ticks to seconds. Measurement age at a log row is `(rowStep - acquiredStep) * dtS`. The sensor's transport delay is `(deliveredStep - acquiredStep) * dtS`. Both can differ from the time a renderer displays a frame. The test sets a 5 Hz GPS with 70 ms latency and no noise and a 25 Hz barometer with 16 ms latency and 0.3 Pa noise. The seed is 721. These sensors are observed only. A recorded zero-noise GPS value can repeat while its actual acquisition tick advances.

```sh
cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-host --features autopilot --test flight_session alamein_gps_timing
```

This test uses 30 and 144 simulated display deadlines per second to partition a 1 kHz session. The harness keys each response to the session that sent it. The Rust clock helper rejects a previous-session stamp, future delivery or reversed acquisition order. An application integrating a remote renderer must preserve the originating session ID separately. No external timing transport has been validated.
