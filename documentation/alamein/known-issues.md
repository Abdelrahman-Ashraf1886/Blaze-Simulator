# Known issues · P00 to P08

Register for `A00.4`, checked on 23 December 2026, Linux x86-64. **open** needs work or missing inputs. **closed** was fixed and the evidence says so. **limit** is a stated boundary of the model or method that results must respect. "Re-run" means observed again for this register. "Recorded" means read from committed evidence and not repeated.

| ID | Symptom | Evidence | Status | Phase |
| --- | --- | --- | --- | --- |
| KI-01 | Multi-point contact rebound is low on the stock Rapier build | Re-run: level 480 mm box drop, restitution 0.5 (120 mm expected). Stock `cargo build` 65.69 mm, desktop build 119.26 mm. [Probe](evidence/P00-known-issues.json). The clean-checkout baseline in `baseline.md` uses the stock build | closed for the desktop build, limit for stock | P02 |
| KI-02 | Height over a raised obstacle is not clearance. Altitude hold and telemetry `z` use world Z | `flight_loop.rs` feeds `state.com_m[2]` to the controller. [Baseline limits](baseline.md#test-environments-and-limits). Subtract local support height | limit | P00, P12 |
| KI-03 | Three trajectory hashes failed on Linux (two vertical 4.7 Rust tests, one Vitest `com_offset`) | Re-run: `vertical_conformance_to_47_*` 2 of 2 pass. `scenario-protocol.test.ts` 35 of 35 pass. The Rust tests now compare with a frozen controller instead of a stored hash. `com_offset` keeps separate Linux and Windows values | closed on Linux x86-64. Windows not run | P00 |
| KI-04 | Supported Windows build of this revision is unconfirmed | No Windows host | open | P00 |
| KI-05 | GPS-only ArduCopter LAND after GPS loss touches down about 10 m away | Recorded: [10.09 m baseline, 0.096 to 0.143 m mean with the opt-in cold-start profile](gps-cold-start.md). Simulated gyro ramp only | limit (default profile unchanged) | P07 |
| KI-06 | Raw INAV motor outputs stay nonzero after the bench gate cuts the virtual command | Recorded: `rawNonzeroAtEnd: true` in [native mixer metrics](evidence/native-mixer/metrics.json). Betaflight returns to zero by the end but is also nonzero at the end of the gap | open | P06 |
| KI-07 | V8 authoring kit is not in the repository | Re-run: baseline tests pass except `test_t00_2_original_and_renamed_texture`, skipped without `BLAZE_ALAMEIN_KIT`. Proven: collider and route-clearance checks on synthetic input. Untested: the real V8 assets, the renamed-texture refusal | open | P00 |
| KI-08 | Holding the command at 1.5 m/s into the wing does not stop the vehicle | Re-run: it crosses above the wing at 1.614 m (desktop build). Retreating on the first reported impulse stops it at both tested speeds, but that is a test-harness policy. Nothing in the app does it. [Probe](evidence/P00-known-issues.json) · [Study](engineering-probes.md) | limit | P11 |
| KI-09 | Off-rate landings (250 Hz short rebound, 2,000 Hz overturn) | Recorded: [all 16 drops pass with the desktop solver](rigid-body.md). Not repeated. The stock build keeps its findings | closed for the desktop build | P02 |
| KI-10 | Independent torque, timing and thermal calibration is missing | [Propulsion](propulsion.md). Needs bench hardware | open | P03, P08 |
| KI-11 | `A04.4`, `A04.5`, `T04.5` not accepted. Wind shelter covers Engineering only | [Airflow](airflow.md). Check the current P04 record for newer work | open | P04 |
| KI-12 | P05 instruments and the vertical datum are not validated inside PX4, ArduPilot or a live ROS 2 graph | [Sensors](sensors.md) · [Frames](frames-and-time.md). ROS 2 absent on this machine | open | P05, P01 |
| KI-13 | Physical HITL and active native control are unqualified | [Firmware support](firmware-support.md). Needs boards | open | P06 |
| KI-14 | Only 3 of 13 held-out flights pass both speed-to-force limits. No same-board or same-airframe data | Recorded: [sim-to-real](sim-to-real.md) | open | P08 |
| KI-15 | No running component owns a sensor cursor or schedules captures on the integer clock (the desktop now sends `sessionId`; external clients do not) | [Frames and time](frames-and-time.md) | open | P01, P10 |
| KI-16 | Site elevation is unsurveyed. Home stays at a 0 m AMSL placeholder | [Vertical datum](frames-and-time.md#vertical-datum) | open | P01, P13 |
| KI-17 | External autopilot paths deliver sensors once per batch (4 or 10 ms). Without `sensorSuite` the accelerometer is the batch mean | `Plant::advance`. [Step order](frames-and-time.md#step-order-as-executed) | limit | P05, P06 |
| KI-18 | The Vitest notices suite has a recorded Linux package mismatch (`unescaper`) | Recorded in PROGRESS. Re-run is inconclusive here: `npm ls` rejects the shared `node_modules`, so 1 of 7 fails for that reason | open, unverified | P00 |
| KI-19 | Random streams are separated per sensor, not per entity. The engine flies one vehicle | [Seeds](frames-and-time.md#random-seeds) | limit | P01, P14 |

```sh
npm run engine:build
python3 -B scripts/alamein/baseline/known_issues.py --stock STOCK_ENGINE \
  --desktop simulation-engine/target/app/drone-engine --out known.json
cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-core --lib vertical_conformance
npx vitest run tests/unit/scenario-protocol.test.ts
python3 -B -m unittest discover -s scripts/alamein/baseline
```

Build `STOCK_ENGINE` as in [the baseline](baseline.md) and copy it before `npm run engine:build`, which replaces `target/release`.
