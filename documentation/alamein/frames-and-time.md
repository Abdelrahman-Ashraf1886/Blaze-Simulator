# P01 · Frames, time and replay

What the code does today, with the function that does it. Paths are relative to the repository root. The [contract crate](../../simulation-engine/alamein-contract/README.md) holds the shared conversions and the integer clock.

## Frames

All lengths are metres unless stated. Every frame is right-handed except Unreal.

| Frame | Axes (x, y, z) | Used by |
| --- | --- | --- |
| `map_enu` | East, north, up. Origin at the V8 anchor | Alamein physics world, Three.js view (Z-up, `src/three/setup.ts`), LiDAR and sidecar measurement output |
| `base_link` (FLU) | Forward, left, up | Vehicle body in the engine, ROS messages, custom firmware protocol |
| Camera optical | Right, down, out of the lens | Contract helpers and `scripts/alamein/vision/stereo.py`. No runtime camera publishes it yet |
| NWU world (legacy) | North, west, up | Worlds other than Alamein at the autopilot boundary |
| NED world / FRD body | North, east, down / forward, right, down | PX4 and ArduPilot |
| Unreal | East, south, up in **centimetres**, body forward, right, up. Left-handed | Unreal viewer |

The V8 origin is (30.828385 N, 28.880146 E) and is approximate (`V8_ORIGIN_DEG`).

## One conversion per boundary

| Boundary | Conversion | Owner |
| --- | --- | --- |
| Engine → autopilot, position, velocity, attitude (Alamein) | ENU → NED | `Plant::advance` in `engine-host/src/autopilot.rs`, using `EnuM::ned`, `velocity_enu_to_ned_mps`, `FluToEnu::ned` |
| Same, other worlds | NWU → NED | `change_axes` and the `[w, x, -y, -z]` branch of `Plant::advance` |
| Engine → autopilot, gyro and specific force | FLU → FRD | `flu_to_frd` in `Plant::advance` |
| P05 instruments → MAVLink `HIL_SENSOR`, `HIL_GPS` | FLU → FRD, ENU → NED, local → geodetic AMSL | `send_measurements` in `engine-host/src/autopilot/px4/measurements.rs`, `Home::geodetic` in `autopilot/measurements.rs` |
| Truth path → MAVLink (no `sensorSuite`) | already NED/FRD, local → geodetic AMSL | `send_sensors` in `engine-host/src/autopilot/px4.rs` |
| Engine → ArduPilot JSON | sends the `Plant::advance` sample (NED, FRD, WXYZ) | `ardupilot_with_timeout` |
| Engine → custom firmware | **no conversion**: FLU and local ENU on the wire | `engine-host/src/autopilot/custom.rs` |
| Sidecar mirror → ROS 2 | no axis change (ENU, FLU). AMSL → ellipsoid height | `scripts/alamein/ros2/sensor_bridge.py` `messages` |
| Engine pose → Unreal | metres ENU/FLU → centimetres, Y mirrored | `ToUnrealPosition` and `RotationField` in `unreal-renderer/Source/BlazeUnreal/BlazeRenderGameMode.cpp` |
| Camera FLU mount → optical | (F, L, U) → (-L, -U, F) | `camera_flu_to_optical` / `optical_to_camera_flu` in the contract |

The physics world is never rotated. Do not apply a second conversion downstream of a row above.

## Quaternions, rotations and axial vectors

- Quaternions rotate **body into world**, Hamilton convention. The engine, the host protocol and ROS use `[x, y, z, w]`. MAVLink and ArduPilot use `[w, x, y, z]`. `Rotation::wxyz` only reorders.
- A change of basis is `R_out = S_world * R_in * inverse(S_body)`, where `S` maps input components to output components.

| Conversion | S_world | S_body | Quaternion xyzw in → out |
| --- | --- | --- | --- |
| ENU/FLU → NWU/FLU | (E,N,U) → (N,-E,U) | identity | left-multiply by yaw -90° |
| NWU/FLU → NED/FRD | diag(1,-1,-1) | diag(1,-1,-1) | (x, -y, -z, w) |
| ENU/FLU → Unreal | diag(1,-1,1) | diag(1,-1,1) | (-x, y, -z, w) |

- Angular velocity and torque are axial vectors: they transform with `det(S) S`. For the proper conversions that equals `S`. For the Unreal mirror it is (x, y, z) → (-x, y, -z), with no centimetre scaling for rad/s or for N m kept in SI (`axial_to_unreal_si`).
- `engine-host` reports both `angularVelocityRadps` (world) and `angularVelocityBodyRadps`. Only the body rate goes to an autopilot.

## Vertical datum

`home.altitudeM` is the altitude above mean sea level (AMSL) of the local zero plane. Two optional fields extend it. Without them the outputs are unchanged.

```json
"home": {"latitudeDeg": 30.828385, "longitudeDeg": 28.880146,
         "altitudeM": 0, "localZeroUpM": 0, "geoidUndulationM": 15.62}
```

| Quantity | Value |
| --- | --- |
| AMSL of a point at world height `z` | `altitudeM - localZeroUpM + z` |
| MAVLink `HIL_GPS.alt`, barometer input | AMSL |
| ROS `NavSatFix.altitude` | ellipsoidal: AMSL + N. NaN if no N is given |
| GNSS antenna | `position_m + R * mount` with the mount in `engine-core/profiles/p05/gnss.json` (0, 0, 0.08 m from the **body origin**). Its offset from the centre of mass is `R * (mount - com_body)` |

- **Height reference.** `map_enu` zero is the V8 ground plane. Its height above sea level is **11 m**, the SRTM 30 m value at the V8 origin read through [Open Topo Data](https://api.opentopodata.org/v1/srtm30m?locations=30.828385,28.880146|30.829333,28.884632) on 24 December 2026. The Engineering stair reads 9 m in the same data, so the flat ground plane hides about 2 m of slope. SRTM is a public satellite model in whole metres and can be several metres off: this fixes the reference, it is not a survey.
- The firmware bench in the app and the ROS live check send this height. A model file without `home` still gets 0 m and a warning, so older recordings repeat unchanged.
- N = 15.62 m is the EGM96 model value at the V8 origin, computed by `scripts/alamein/baseline/geoid_egm96.py` from the 5′ grid in PyPI `egm96` 0.3.0. It is not a default and it is not a survey.
- The antenna offset exists only with `sensorSuite`. The truth path reports the centre of mass as the GPS position.
- ArduPilot receives local NED. Its geographic home is set in ArduPilot, so it must match this datum by hand.

## Time

- One physics step is 1 ms (`DEFAULT_DT_S`). The engine counts steps in an integer and reports `time = steps * dt`, so there is no accumulated sum.
- `alamein_contract::clock::Clock` keeps integer nanoseconds. A rate `num/den` Hz is due on the first step at or after `k * den / num` seconds, `k = 1, 2, …`. There is no request at t = 0.
- **Camera triggers come from the engine.** `"cameraHz": [30, 1]` in `sensorSuite` adds one `camera` event per frame, with the frame number, the step it falls on and how late that step is after the exact deadline (under 1 ms). Any rate up to 1 kHz works, including 30000/1001. Deadlines are computed from the frame number, so nothing accumulates. There is no frame at t = 0. The ROS bridge publishes it as `blaze/camera_trigger`. No image is rendered yet (P10): a renderer must return its image with this frame number and stamp.

## Step order as executed

### Desktop session (`flight.session.step`)

For each of the N steps of one request, with one setpoint held (`flight_session.rs` `step` → `advance`):

1. The controller reads the state left by the previous step (`FlightLoop::step_with_rate_feedback` or `ClosedLoop::step_with_rate_feedback`) and produces motor signals.
2. `Flight::step` (`engine-core/src/flight.rs`): wind, gust and turbulence, ground effect, rotor, battery and damage models, then body drag.
3. `Simulation::step_recording` (`engine-core/src/sim.rs`): apply force and torque, set each mover's next pose, step Rapier once, increment the step count, record contacts.
4. Battery cut-off check (and propeller strikes when damage is on).
5. Land detector and hover-thrust estimator use the new state.
6. With sampling on, `Sampling::record` (`telemetry.rs`) advances the sensors, releases readings whose delay ended and appends the row.

After the N steps the host sends one response: final state, contacts, state hash and the rows.

### External autopilot (`Plant::advance`)

A batch is 4 steps for PX4 SITL, 10 for PX4 HITL and the frame period for ArduPilot. Each step runs `Flight::step` then `Suite::tick` (acquire and queue) and the LiDAR. After the whole batch: drain due P05 events, build the sample, publish the twin pose (at most every 33 ms of wall time), write the trace and send to the autopilot.

### Differences from the plan's order

The plan says: accept the command for the step, update environment, energy and propulsion, apply forces, step Rapier once, advance time, generate due measurements, deliver delayed ones, publish and log.

| Difference | Effect |
| --- | --- |
| A setpoint or motor command is held for the whole request or batch. `Clock::accept_command` is not used | No per-step command stamp |
| Cut-off, land detector and hover estimator run after the step | They act from the next step |
| Desktop sensors live in the sampling layer and are observed only. The exception is `flyOnGyro`, which feeds the **next** step | No effect on the plant otherwise |
| Desktop publishes once per request, not once per step | Rows keep per-step values |
| External paths deliver once per batch | A reading can reach the firmware up to one batch after its `delivery_ms` |
| Without `sensorSuite`, the accelerometer is the mean over the batch | Short impacts are smoothed |

## Sensor schedule and first sample

| Path | First acquisition | Then |
| --- | --- | --- |
| Desktop barometer, GPS (`engine-core/src/sensors.rs`) | step 1 | every `periodSteps`, visible `delaySteps` later |
| Desktop gyro, accelerometer | step 1 | every step, delayed |
| P05 suite (`sensors/p05.rs`) | step `1000/hz` (IMU step 4, GNSS step 100) | every `1000/hz` steps, `delivery_ms = sample_ms + delay` except in `ideal` mode |
| Contract clock | first deadline after t = 0 | see above |

No path takes a sensor sample at t = 0. A held reading keeps its original acquisition and delivery steps (`includeSensorTiming`). Consumers reject repeats and older acquisitions per channel (`SensorCursor` in Rust and in the ROS bridge).

## Start, pause, reset and stale messages

- **Initial state.** `flight.session.start` returns the step-0 state. Nothing moves until a step request, so motors are idle. PX4 SITL sends 4 ms priming batches with zero motor output until the first actuator message. PX4 HITL runs on wall time and zeroes outputs after 100 ms without one.
- **Pause and single step.** The desktop session is caller-stepped: not stepping is pause and `steps: 1` advances exactly one tick. This does not apply to external autopilots, where a silent peer times out after 2 s once connected.
- **New session.** A start rebuilds the plant, battery, controller and sensors. A refused start leaves no session. An engine error or non-finite load drops it.
- **Identity (opt-in).** `sessionId` on `flight.session.start` must be greater than any id the process has seen. Every `step` and `end` of that session must then repeat it. A mismatch returns `STALE_SESSION` and changes nothing, including a delayed `start`. A client that sends no id keeps the old behaviour, and its requests carry no protection. `log` needs none.
- **Desktop ids.** `EngineSupervisor` gives every start a new id and keeps counting across engine restarts. The start result carries it to `EngineFlightSource`, which repeats it on step and end. A late request of a replaced flight is refused, is not written to the new recording and does not fail it. The id is part of the recorded request lines and not of the state hash. Verification starts a fresh engine, so it sends them unchanged. Recordings without an id still verify.
- **Replaying by hand.** A process that has seen an id refuses the same recorded start line again. Replay on a fresh process, or go through the supervisor, which assigns a new id.
- **Restarting a client.** A new client on a running engine must pick an id above the earlier ones. Replaying a saved log that contains ids needs a fresh engine process.
- **External links.** One adapter process is one session. The custom protocol carries a session number and rejects other sessions. ArduPilot's frame counter going backwards ends the run.

## Random seeds

| Stream | Seeding |
| --- | --- |
| Desktop sensors | `SplitMix64(seed)` gives each sensor axis its own stream in fixed slots: gyro xyz, accelerometer xyz, barometer, GPS position xyz, GPS velocity xyz. Turning a sensor off does not move the others |
| P05 suite | `SplitMix64(seed)` gives six streams: accelerometer, gyro, magnetometer, pressure, range, GNSS |
| Dryden turbulence | its own explicit `seed` |
| Contract `sample_word(seed, entity, sensor, sample, draw)` | order-independent. Not used by the engine |

`"entity": n` in `sensorSuite` gives vehicle n its own six streams from the same seed. Entity 0, the default, keeps the earlier noise bit for bit. The engine still flies one vehicle per process (P17). Replay is claimed for the same build and platform only.

## Tests

| ID | Test |
| --- | --- |
| T01.1 | `alamein-contract/tests/p01.rs` `t01_1_*` |
| T01.2 | `t01_2_engineering_stair_frame`, `alamein_stair_reaches_the_autopilot_in_ned_without_rotating_the_twin` |
| T01.3 | `engine-host/tests/flight_session.rs` `alamein_t01_3_*` |
| T01.4, A01.5 | same file: `alamein_t01_4_*`, `alamein_pause_is_not_stepping_*`, `alamein_requests_from_a_previous_session_are_refused`; desktop: `tests/unit/flight-live.test.ts` `flight session identity` |
| A01.2 | `a01_2_*` in `autopilot/px4/measurements.rs`, `DatumTests` in `ros2/test_sensor_bridge.py` |

```sh
cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-host --features autopilot
cargo test --locked --manifest-path simulation-engine/alamein-contract/Cargo.toml
python3 -B -m unittest discover -s scripts/alamein/ros2
```

Still open: an external client that owns a `SensorCursor`, captures scheduled by the running system, a surveyed height, and live SITL or ROS 2 checks of this datum.
