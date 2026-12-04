# Architecture roadmap and current implementation

This inventory maps the proposed architecture to the current Boda branch. The Rust workspace already separates the physics core and host. Keep these boundaries while adding acceptance tests so changes can be checked against working baselines.

| Roadmap area | Current implementation | Remaining acceptance work |
| --- | --- | --- |
| Core and physics | `simulation-engine/engine-core` uses pinned Rapier 3D with enhanced determinism. The rigid-body baseline covers free fall, constant torque, angular momentum and repeatability. Free fall is tested at 250, 500, 1000 and 2000 Hz. The desktop flight loop has a 1 ms default physics step. | Extend the rate sweep to contact, propulsion and closed-loop flight. |
| Dynamics and sensors | The core contains propulsion, aero, ground effect, wind, sensor models, battery-related propulsion behavior and scripted scenarios. | Compare thrust and power against bench data, and sensor timing and noise against hardware references. |
| Autopilot | `engine-host/src/autopilot.rs` owns the PX4 MAVLink and ArduPilot JSON adapters. The Windows SITL button manages a Quad X ArduCopter session. ArduPilot's JSON backend synthesizes sensor readings in firmware using the exported parameter profile. An isolated native ArduCopter 4.7.3 run completed a MAVLink-uploaded takeoff, waypoint, and landing mission in City streets. | Test a full mission with PX4 firmware, then run estimator-denial, failsafe, and restart acceptance against both stacks. Validate physical HITL separately. |
| Visualization | Rust publishes versioned loopback snapshots. The Unreal Engine 5.6 viewer consumes the model for Warehouse, Forest, and City streets. The Windows SITL UI can launch a packaged viewer with that session's model. The Unreal stream carries an ideal planar LiDAR scan from Rapier, which the viewer can record with RGB/depth metadata. | Compile and run the Unreal project on a GPU runner. Validate camera projection, depth, and captured LiDAR against reference geometry. Add an exact-tick capture protocol for lockstep perception, then segmentation and live sensor delivery. |
| Validation and release | The host has headless scenarios and desktop scenario tests. Boda has separate Windows installer and Linux AppImage workflows. | Establish a CI acceptance baseline for headless missions, flight-model convergence and renderer parity. Publish measured results. |

The Windows acceptance test starts native ArduCopter from the UI, receives its MAVLink heartbeat on the Mission Planner port, checks live snapshots in the project's warehouse, and verifies the port closes when SITL stops. Mission Planner remains responsible for ground-station commands. Unreal and Bevy are optional renderer milestones, with Rust retaining ownership of physics and the simulation clock.

The separate headless mission test used ArduCopter 4.7.3 (`7881f752`), the 500 Hz sensor and 250 Hz flight-loop profile, and a flight-ready Quad X with position aiding enabled. It uploaded a 4 m takeoff, a waypoint about 6 m away, and a landing at the waypoint. The simulator reached 4.044 m peak relative altitude and reported automatic disarm after landing. The test used MAVLink directly and exercised the mission executor independently of the desktop renderer. A second session with its compass disabled retained a GPS fix but did not report an absolute horizontal EKF position in any of 40 samples.

## Measured numerical baseline

Windows x64, Rapier 0.36.1, four default solver substeps, one second of headless free fall with an asymmetric rigid body and no contacts. Each rate halving of the physics step halved the position error. Velocity error stayed below `1.3e-12 m/s` at all four rates.

| Physics rate | Vertical position error |
| --- | ---: |
| 250 Hz | 4.903 mm |
| 500 Hz | 2.452 mm |
| 1000 Hz | 1.226 mm |
| 2000 Hz | 0.613 mm |

The same run passed the existing ten-second repeatability test with matching hashes for identical inputs. Reproduce with `cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-core sim::tests -- --nocapture`.
