# Known issues · P00 to P08

Register for `A00.4`, checked on 24 December 2026, Linux x86-64. **open** needs work or missing inputs. **closed** was fixed and the evidence says so. **limit** is a stated boundary of the model or method that results must respect. "Re-run" means observed again for this register. "Recorded" means read from committed evidence and not repeated.

| ID | Symptom | Evidence | Status | Phase |
| --- | --- | --- | --- | --- |
| KI-01 | Multi-point contact rebound is low on the stock Rapier build | Re-run: level 480 mm box drop, restitution 0.5 (120 mm expected). Stock `cargo build` 65.69 mm, desktop build 119.26 mm. [Probe](evidence/P00-known-issues.json). The clean-checkout baseline in `baseline.md` uses the stock build | closed for the desktop build, limit for stock | P02 |
| KI-02 | Height over a raised obstacle is not clearance. Altitude hold and telemetry `z` use world Z | `flight_loop.rs` feeds `state.com_m[2]` to the controller. [Baseline limits](baseline.md#test-environments-and-limits). Subtract local support height | limit | P00, P12 |
| KI-03 | Three trajectory hashes failed on Linux (two vertical 4.7 Rust tests, one Vitest `com_offset`) | Re-run: `vertical_conformance_to_47_*` 2 of 2 pass. `scenario-protocol.test.ts` 35 of 35 pass. The Rust tests now compare with a frozen controller instead of a stored hash. `com_offset` keeps separate Linux and Windows values. On Windows 11 x64 the [stock and desktop Rust suites and Vitest](../validation/S01/README.md) pass | closed on Linux and Windows x86-64 | P00 |
| KI-04 | Supported Windows build of this revision was unconfirmed | [GitHub run 51622898460](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/actions/runs/51622898460) on Windows Server 2025, revision `44192e8`: 62 engine host tests passed, the installer was built, and its engine and bridge answered. The app window, flight in the app and Unreal were not tried on Windows | closed for build and engine | P00 |
| KI-05 | GPS-only ArduCopter LAND after GPS loss touches down about 10 m away | Recorded: [10.09 m baseline, 0.096 to 0.143 m mean with the opt-in cold-start profile](gps-cold-start.md). In 6 m/s wind the GPS-only landing is still 9.7 m away, because nothing on board senses the drift. With an [external position sensor](gps-aided.md#landing-in-wind-after-gps-is-lost-for-good) the same loss lands within 0.01 m of the hold point in calm air, 3 and 6 m/s | limit without a position sensor, closed with one (SITL, ideal sensor) | P07 |
| KI-06 | Raw INAV motor outputs stay at 0.081 after RC loss on the fixed stand | Explained and confirmed by changing one setting per run: 0.081 is INAV's motor idle, latched because its failsafe needs stick movement to exit. In flight the raw output reaches zero after about 4 s. Betaflight SITL always reports a complete RC frame and cannot detect the loss. The bench gate zeroes both after 96 ms. [Firmware support](firmware-support.md) | limit | P06 |
| KI-07 | V8 authoring kit is not in the repository | The [kit was recovered](../validation/S01/README.md#v8-kit) and all baseline tests pass with it on Windows, including the renamed-texture refusal. It is still kept outside the repository, so other machines skip `test_t00_2_original_and_renamed_texture` without `BLAZE_ALAMEIN_KIT` | limit | P00 |
| KI-08 | Holding the command at 1.5 m/s into the wing does not stop the vehicle | Re-run: it crosses above the wing at 1.614 m (desktop build). Retreating on the first reported impulse stops it at both tested speeds, but that is a test-harness policy. Nothing in the app does it. [Probe](evidence/P00-known-issues.json) · [Study](engineering-probes.md) | limit | P11 |
| KI-09 | Off-rate landings (250 Hz short rebound, 2,000 Hz overturn) | Recorded: [all 16 drops pass with the desktop solver](rigid-body.md). Not repeated. The stock build keeps its findings | closed for the desktop build | P02 |
| KI-10 | Independent torque, timing and thermal calibration is missing | [Propulsion](propulsion.md). Needs bench hardware | open | P03, P08 |
| KI-11 | Ceiling, descent, coaxial wake, wall pull, neighbour load and shelter all exist now, and none is validated on the aircraft. Some coefficients are assumed. The app has them on by default at the owner's request, against the T04.5 rule | [Airflow](airflow.md). `alamein-v2` shelters 18 buildings. `A04.4` and `T04.5` pass for one published propeller only | open | P04 |
| KI-12 | Sensors are not validated against a physical log | PX4 v1.16.0 with stock GNSS checks and a live ROS 2 Jazzy graph now pass in software. With an ordinary receiver one of three PX4 seeds still exceeds the frozen wander limit. PX4 follows the receiver, so the remedy is a better receiver: with RTK all pass. [Sensors](sensors.md) | open | P05, P08 |
| KI-13 | Physical HITL is unqualified | Betaflight and INAV fly closed loop in SITL. ESP32 images run on an emulated chip only, and the strict 4 ms serial deadline is not reliable there. [Firmware support](firmware-support.md). Needs boards | open | P06 |
| KI-14 | Only 3 of 13 held-out flights pass both speed-to-force limits. No same-board or same-airframe data | Recorded: [sim-to-real](sim-to-real.md) | open | P08 |
| KI-15 | No renderer returns images for the capture schedule | The engine now issues [camera triggers](frames-and-time.md#time) on cumulative deadlines and the ROS bridge publishes them. 300 of 300 arrived in the [live check](evidence/P05-ros2-live.json). External clients still send no `sessionId` | closed for P01, images are P10 | P01, P10 |
| KI-16 | Site elevation is not surveyed | The reference is now 11 m AMSL from SRTM, sent by the firmware bench. A model without `home` still gets 0 m and a warning. [Vertical datum](frames-and-time.md#vertical-datum) | limit until a survey | P01, P13 |
| KI-17 | External autopilot paths deliver sensors once per batch (4 or 10 ms). Without `sensorSuite` the accelerometer is the batch mean | `Plant::advance`. [Step order](frames-and-time.md#step-order-as-executed) | limit | P05, P06 |
| KI-18 | The Vitest notices suite once recorded a Linux package mismatch (`unescaper`) | Re-run in a normal checkout: the full Vitest suite passes, 1,346 of 1,346 | closed | P00 |
| KI-19 | The engine flies one vehicle | Noise can now differ per vehicle through `entity`. [Seeds](frames-and-time.md#random-seeds) | limit | P01, P17 |
| KI-20 | Copper heating, ESC conditioning and `rotorAero` had no control in the app | **Setup → Detailed physics**, on by default. [Board power](board-power.md) · [Propulsion](propulsion.md) · [Airflow](airflow.md) | closed | P03, P04, P08 |
| KI-21 | ROS 2 delivery can lose data on an overloaded host | Final harness: 19 of 20 repeats lossless, one lost 100 IMU samples during a compile. [Live check](sensors.md#live-graph-check) | limit | P05 |
| KI-22 | Thrust turns negative at a high advance ratio | The measured APC curve crosses zero between J = 0.636 and 0.661, and the last row is held beyond J = 0.782. [S03](../validation/S03/README.md#ablation-and-screening) | limit | P04 |
| KI-23 | Ground effect in strong crosswind misses the loss of lift reported above about the hover inflow speed | [S03 crosswind screen](../validation/S03/README.md#ablation-and-screening) | open | P04 |
| KI-24 | Thrust predicted at 14.8 V from 11.1 V data is up to 30.3% high | RMSE 1.382 N. [S03 bench pair](../validation/S03/README.md#different-voltage-bench-pair) | open | P03 |
| KI-25 | The S04 reference filter is overconfident with ordinary GPS and RTK | Error coverage 1.64% and 35.50% against an 85% limit, because the GNSS error is correlated. [S04](../validation/S04/README.md#reference-filter-consistency-and-false-alarms) | limit | P05 |
| KI-26 | The S04 reference filter misses weak faults and can reset onto a faulty RTK fix | 145 of 245 RTK resets used faulted fixes. [S04](../validation/S04/README.md#reference-filter-fault-results) | open | P05 |

```sh
npm run engine:build
python3 -B scripts/alamein/baseline/known_issues.py --stock STOCK_ENGINE \
  --desktop simulation-engine/target/app/drone-engine --out known.json
cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-core --lib vertical_conformance
npx vitest run tests/unit/scenario-protocol.test.ts
python3 -B -m unittest discover -s scripts/alamein/baseline
```

Build `STOCK_ENGINE` as in [the baseline](baseline.md) and copy it before `npm run engine:build`, which replaces `target/release`.
