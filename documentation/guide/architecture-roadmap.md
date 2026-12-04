# Architecture roadmap and current implementation

This inventory maps the proposed architecture to the current Boda branch. The Rust workspace already separates the physics core and host. Keep these boundaries while adding acceptance tests so changes can be checked against working baselines.

| Roadmap area | Current implementation | Remaining acceptance work |
| --- | --- | --- |
| Core and physics | `simulation-engine/engine-core` uses pinned Rapier 3D with enhanced determinism. The rigid-body baseline has free-fall, constant-torque and angular-momentum tests. The desktop flight loop has a 1 ms default physics step. | Run a documented rate sweep and publish solver settings, convergence and repeatability results. |
| Dynamics and sensors | The core contains propulsion, aero, ground effect, wind, sensor models, battery-related propulsion behavior and scripted scenarios. | Compare thrust and power against bench data, and sensor timing and noise against hardware references. |
| Autopilot | `engine-host/src/autopilot.rs` owns the PX4 MAVLink and ArduPilot JSON adapters. The Windows SITL button manages a Quad X ArduCopter session. ArduPilot's JSON backend synthesizes sensor readings in firmware using the exported parameter profile. | Validate mission upload and execution, estimator denial, failsafe and restart against pinned firmware. Validate physical HITL separately. |
| Visualization | Rust supplies authoritative physics and publishes versioned loopback snapshots to the desktop twin. The optional Unreal source consumes the same stream and renders a warehouse with RGB/depth capture. | Compile and run the Unreal project on a GPU runner. Validate depth units and camera projection. Add a shared scenario manifest and an exact-tick capture protocol before adding lockstep perception or segmentation. |
| Validation and release | The host has headless scenarios and desktop scenario tests. Boda has separate Windows installer and Linux AppImage workflows. | Establish a CI acceptance baseline for headless missions, flight-model convergence and renderer parity. Publish measured results. |

The first Windows milestone is real ArduCopter telemetry plus live snapshots from the project selected in Blaze. Mission Planner remains responsible for ground-station commands. Unreal and Bevy are optional renderer milestones, with Rust retaining ownership of physics and the simulation clock.
