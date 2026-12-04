# Architecture roadmap and current implementation

This inventory maps the proposed architecture to the current Boda branch. The Rust workspace already separates the physics core and host. Keep these boundaries while adding acceptance tests so changes can be checked against working baselines.

| Roadmap area | Current implementation | Remaining acceptance work |
| --- | --- | --- |
| Core and physics | `simulation-engine/engine-core` uses pinned Rapier 3D with enhanced determinism. The rigid-body baseline covers free fall, constant torque, angular momentum and repeatability. Free fall is tested at 250, 500, 1000 and 2000 Hz. The desktop flight loop has a 1 ms default physics step. | Extend the rate sweep to contact, propulsion and closed-loop flight. |
| Dynamics and sensors | The core contains propulsion, aero, ground effect, wind, sensor models, battery-related propulsion behavior and scripted scenarios. | Compare thrust and power against bench data, and sensor timing and noise against hardware references. |
| Autopilot | `engine-host/src/autopilot.rs` owns the PX4 MAVLink and ArduPilot JSON adapters. The Windows SITL button manages a Quad X ArduCopter session. ArduPilot's JSON backend synthesizes sensor readings in firmware using the exported parameter profile. | Validate mission upload and execution, estimator denial, failsafe and restart against pinned firmware. Validate physical HITL separately. |
| Visualization | Rust supplies authoritative physics and publishes versioned loopback snapshots to the desktop twin. The optional Unreal source consumes the same stream and renders a warehouse with RGB/depth capture. | Compile and run the Unreal project on a GPU runner. Validate depth units and camera projection. Add a shared scenario manifest and an exact-tick capture protocol before adding lockstep perception or segmentation. |
| Validation and release | The host has headless scenarios and desktop scenario tests. Boda has separate Windows installer and Linux AppImage workflows. | Establish a CI acceptance baseline for headless missions, flight-model convergence and renderer parity. Publish measured results. |

The Windows acceptance test starts native ArduCopter from the UI, receives its MAVLink heartbeat on the Mission Planner port, checks live snapshots in the project's warehouse, and verifies the port closes when SITL stops. Mission Planner remains responsible for ground-station commands. Unreal and Bevy are optional renderer milestones, with Rust retaining ownership of physics and the simulation clock.

## Measured numerical baseline

Windows x64, Rapier 0.36.1, four default solver substeps, one second of headless free fall with an asymmetric rigid body and no contacts. Each rate halving of the physics step halved the position error. Velocity error stayed below `1.3e-12 m/s` at all four rates.

| Physics rate | Vertical position error |
| --- | ---: |
| 250 Hz | 4.903 mm |
| 500 Hz | 2.452 mm |
| 1000 Hz | 1.226 mm |
| 2000 Hz | 0.613 mm |

The same run passed the existing ten-second repeatability test with matching hashes for identical inputs. Reproduce with `cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-core sim::tests -- --nocapture`.
