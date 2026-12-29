# P05 · Measurements at Engineering

**T05.1–T05.5 passed at the simulated sensor outputs on Linux.** The optional suite drives the PX4 SITL socket and the ROS 2 adapter from one stream. The wire tests use a local receiver during simulator startup. PX4, ArduPilot, a live ROS graph, hardware and autonomous flight through the building remain unverified.

## جرّبها من جذر المشروع

بعد تثبيت متطلبات المشروع وPython 3.12 وMatplotlib شغّل الأوامر دي. أول تجربة بتعيد الاختبارات والرسوم. الأمر اللي بعده بيولّد ملف تجربة جديد في الساحة. آخر أمر بيسجّل أول 480 خطوة والمحركات واقفة. الدرون هيقع تحت تأثير الجاذبية في المحاكاة.

```sh
npm ci
npm run engine:build
npm run test:sensors -- --out ../sensor-run
npm run test:sensors -- --model ../courtyard-p05.json
simulation-engine/target/app/drone-engine --autopilot sensor-stream 480 ../courtyard-p05.json > ../sensors.ndjson
```

في ملف تجربة العلمين الخارجي، ضيف الحقل ده في المستوى الرئيسي. لازم يكون العالم `"twinWorldId": "alamein"` والخطوة `1 ms`. اختار `ideal` للرياضيات، أو `calibrated` للضوضاء والبيئة، أو `faulted` لإضافة فقد وتأخير المدى. غيّر `seed` لإعادة الاختبار بضوضاء مختلفة. إعدادات الواجهة القديمة بتفضل زي ما هي.

```json
"sensorSuite": { "mode": "faulted", "seed": 42 }
```

Omitting the field selects the legacy bridge. An explicit null, unknown mode, unexpected key or seed outside unsigned 32-bit range is invalid. The existing availability profile still masks disabled channels. GNSS follows the bridge's existing waypoint-aiding gate. A valid range is independent of that gate.

## Results

| Ideal sensor output | Seed 42 with environment and faults |
| --- | --- |
| [![Ideal output](evidence/P05-before.png)](evidence/P05-before.png) | [![Degraded output](evidence/P05-after.png)](evidence/P05-after.png) |

The pair compares P05 modes on identical axes. GNSS uses successive stationary probes at the courtyard, entrance, hall and courtyard again. The lower panels isolate a pressure step and magnetic interference. A separate moving-receiver test traverses the entrance at 4 m/s in both directions with prescribed poses.

| Check | Measured result | Evidence |
| --- | --- | --- |
| T05.1 | All six stationary gravity signs passed. Simulated free fall produced zero specific force within 1e−11 m/s². Constant yaw at 3 rad/s appeared on the gyro z axis. | [Analytic tests](../../simulation-engine/engine-core/src/sensors/p05/tests.rs) |
| T05.2 | A 40 mm forward lever arm produced −0.36 m/s² on x at 3 rad/s and +0.08 m/s² on y at 2 rad/s². Across 30,000 stationary IMU samples, all six variances were within 0.82% of the white-noise plus quantization prediction. | [Statistics](evidence/P05-stats.csv) · [First second](evidence/P05-noise.csv) · [Allan deviation](evidence/P05-allan.csv) |
| T05.3 | Of 1,000 range acquisitions, exactly 900 arrived with 40 ms scheduled delay. Every tenth acquisition was missing. A receiver polling every 13 ms saw 0–12 ms of additional wait. | [Counts](evidence/P05-count.csv) · [First 40 acquisitions](evidence/P05-timing.csv) |
| T05.4 | Mean horizontal error rose from 2.51 m outdoors to 10.75 m at the door. Mean 3D speed error rose from 0.121 to 0.773 m/s. All 30 hall reports had no fix. On exit visibility climbed from 5 to 12 satellites over 3 s. | [Receiver trace](evidence/P05-gnss.csv) · [V8 sidecar and TCP](evidence/P05-sidecar.json) |
| T05.5 | The 20 A probe gave +9.76° yaw error at 1.2 s. The facade probe gave −5.27° at 2.6 s. A 20 m step produced 4.27 m on the first pressure update and 19.96 m at 4 s. The downward beam returned 0.963 m in the hall and 0.770 m over the roof. | [Pressure and heading](evidence/P05-response.csv) · [Range](evidence/P05-range.csv) · [Geometry tests](../../simulation-engine/engine-core/tests/alamein_contacts.rs) |

[![Acceleration and gyro sample traces, non-overlapping Allan deviation and range delivery](evidence/P05-noise.png)](evidence/P05-noise.png)

The stationary record is synthetic. Statistics use axes 0–2 for accelerometer xyz after gravity removal and 3–5 for gyro xyz. Predicted variance is density² × rate / 2 + resolution² / 12. Tests allow 8% relative variance error and mean error up to 0.15 predicted standard deviations about the configured bias. Allan deviation uses adjacent non-overlapping averages. At 10 s only twelve block averages remain. Independent sensor calibration needs measured logs in P08.

## Time-correlated GNSS and stock PX4

[![Slowly wandering GPS error and the PX4 square flown on it](evidence/P05-round2-after.png)](evidence/P05-round2-after.png)

PX4 v1.16.0 estimates stationary drift by filtering the fix-to-fix change over 10 s, which turns white noise of σ into about σ / 10 s. The 1.70 m white error of `calibrated` therefore reads as roughly 0.17 m/s against a 0.1 m/s limit. PX4 reports **GPS Horizontal Pos Drift too high** and never arms, even with the 0.5 s check window of the older P06 runs. With `receiver` it arms with every GNSS check at its stock value, including the 10 s window ([before](evidence/P05-round2-before.png)).

| Run | Armed and landed | PX4 position minus target, worst hold | True route error RMSE | Largest true wander per axis | Limits met |
| --- | --- | ---: | ---: | ---: | --- |
| `calibrated`, seed 42 | Refused | – | – | – | No |
| `receiver`, seed 42 | Yes | 0.182 m | 0.85 m | 1.11 m | Yes |
| `receiver`, seed 7 | Yes | 0.147 m | 0.98 m | 0.58 m | Yes |
| `receiver`, seed 1234 | Yes | 0.194 m | 1.76 m | **2.25 m** | **No, limit 1.95 m** |
| `rtk`, seed 42 | Yes | 0.115 m | 0.14 m | 0.08 m | Yes, limit 0.20 m |
| `rtk`, seed 7 | Yes | 0.150 m | 0.15 m | 0.10 m | Yes |
| `rtk`, seed 1234 | Yes | 0.128 m | 0.14 m | 0.11 m | Yes |
| `rtk`, seed 1234, default rotor effects | Yes | 0.126 m | 0.14 m | 0.11 m | Yes |

**Why one flight fails, and the fix.** The error of an ordinary single-frequency receiver wanders by metres in minutes, and PX4 has nothing better to follow. That is a limit of the hardware being modelled, not a control fault, so the 1.95 m limit stays and the failure stays recorded. Two things changed:

1. The simulator told PX4 the wrong accuracy. `HIL_GPS` carried HDOP where PX4 v1.16.0 reads an accuracy in centimetres, so a 1.7 m receiver claimed 1 m. It now sends the real figure. The seed 1234 drift went from 2.37 m to 2.25 m.
2. The new `rtk` mode models a fixed RTK solution, the equipment that solves this on a real aircraft: 0.01 m CEP horizontally and 0.01 m R50 vertically from the u-blox ZED-F9P data sheet, with the same slow correlation and building shadow. Its 0.20 m limit was committed before the first flight. All four flights passed.

RTK needs a base station and a good sky view. The model has no float solution, no loss of fix ambiguity and no multipath near buildings.

[![The failed flight](evidence/P05-round3-before.png)](evidence/P05-round3-before.png)
[![The same seed with RTK](evidence/P05-round3-after.png)](evidence/P05-round3-after.png)

The [limits](../../scripts/alamein/benchmarks/px4_receiver.py) were committed before the first flight and were not changed. On seed 1234 the receiver error itself moved by 2.34 m and PX4 followed it. Over 3,000 seeds the wander over 96 s has 0.653 m RMS against 0.651 m expected and a kurtosis of 3.02, and 38 of 6,000 axes exceed the limit. A real unit on a real flight would also carry this metre-level error. In a separate outage run PX4 saw EPH grow from 1.0 to 4.3 m, lost the fix at 25 s, entered failsafe at 28.7 s and landed blind. This is software in the loop in calm air. No receiver was measured. See the [scores](evidence/P05-px4-receiver.json), the [seed 42 log](evidence/P05-px4-receiver-42.ulg.xz) and the [outage log](evidence/P05-px4-receiver-outage.ulg.xz).

## Sensor model

The [engine](../../simulation-engine/engine-core/src/sensors/p05.rs) samples after each 1 ms physics step. All mounts use metres from the body origin and sensor-to-body xyzw quaternions. World axes are east, north, up. Body axes are forward, left, up. Profiles are embedded at build time. Rebuild after changing them. The shipped rates divide 1,000 exactly.

| Profile | Rate | Limits and signal | Timing and assumptions |
| --- | --- | --- | --- |
| [IMU](../../simulation-engine/engine-core/profiles/p05/imu.json) | 250 Hz | ±16 g and ±2,000°/s, output in m/s² and rad/s | Synchronous. Subtract gravity from CoM acceleration and rotate into body axes. Add angular acceleration and centripetal terms about the CoM. Apply per-axis bias, random walk, current-scaled 87 Hz vibration, white noise, quantization and saturation in sensor axes. |
| [Magnetometer](../../simulation-engine/engine-core/profiles/p05/magnetometer.json) | 50 Hz | ±800 µT, 0.1 µT steps | Synchronous. Rotate a fixed ENU field into the body. Add a current term and a synthetic metal exposure decaying to zero 4 m from the Engineering envelope. |
| [Barometer](../../simulation-engine/engine-core/profiles/p05/barometer.json) | 25 Hz | 30–110 kPa, 0.25 Pa steps | Synchronous with a 160 ms first-order pressure response. Uses ISA at the mounted altitude and inverts the measured pressure. Suppress out-of-domain values. |
| [GNSS](../../simulation-engine/engine-core/profiles/p05/gnss.json) | 10 Hz | −1,000 to 12,000 m AMSL and ≤300 m/s | Device clock +2 ms, delivery +80 ms. Antenna velocity includes rotation about the CoM. Output includes ENU variance, modeled DOP and satellite count. |
| [Range](../../simulation-engine/engine-core/profiles/p05/range.json) | 25 Hz | 0.10–12.00 m, 1 cm steps | Delay 8 ms. Faulted delay replaces it with 40 ms and discards every tenth acquisition. Beam origin 4 cm below the body. Sensor +x faces down. |

The [component catalog](../../database/seed/components.v1.json) supplies the Pixhawk 6C ICM-42688-P densities of 70 µg/√Hz and 2.8 mdps/√Hz, barometer RMS of 0.012 mbar and M10 horizontal CEP of 2 m. The model converts CEP to single-axis sigma using CEP / √(2 ln 2). Remaining settings, including timing, sensor locations, bias, bandwidth, vertical accuracy, interference and multipath, are simulation assumptions. The name `calibrated` identifies this specification-based mode. No physical log was fitted.

- Ideal mode keeps mounts, sampling rates, geometry and validity limits. It bypasses delay, clock offset, interference, noise, quantization, lag and GNSS shadow.
- `receiver` keeps the `calibrated` instruments and CEP and replaces the GNSS error. Position error is a slow first-order Gauss–Markov process, x ← φx + √(1 − φ²)n with φ = exp(−dt/τ), plus 2 cm of white jitter per axis. τ = 1,259 s is the 20.98 min relaxation time measured on a stationary single-frequency receiver by [an analysis of civilian GPS data, Sensors 2020, 20(21), 6050](https://doi.org/10.3390/s20216050). A published UAV simulator uses [1,100 s](https://github.com/byu-magicc/mavsim_public/blob/main/mavsim_python/parameters/sensor_parameters.py). The jitter is an assumption. This mode shadows the fix inside and beside every registered building, not only Engineering.
- In every other mode the registered [Engineering footprint and roof](wind-field.yaml) define a signed distance independent of the wind switch. The outer 8 m increase correlated directional error and random noise on position and velocity. Inside the envelope the fix is absent. On exit the worse of the local exposure and a three-second recovery curve controls quality. The proxy covers Engineering only. It does not trace satellite paths.
- Range uses the first fixed Rapier surface and rejects incidence above 60°, missed beams and out-of-range distances. Explicit obstacle ID prefixes `glass:` and `mesh:` suppress the return and block surfaces behind them. Untagged V8 solids remain opaque. The tags are a controlled policy pending material survey. The [4° wing probe](evidence/P02.png) remains a separate oblique geometry regression. Stereo, RGB, flow and 3D LiDAR belong to P10.

## Scheduled faults

A non-ideal `sensorSuite` can include a `faults` array. Each object has a `kind` and an acquisition window `[startMs, endMs)`. All fixture parameters are synthetic. Faults of the same kind on the same sensor need disjoint windows. Stochastic fixtures use independent streams keyed by seed, entity, kind, sensor and window start.

| Kind | Parameters and units |
| --- | --- |
| `correlatedNoise` | `sensor`, `sigma` in the sensor's units, `tauS` in seconds. Applies to IMU acceleration, magnetic field, pressure, GNSS position or range. |
| `clockSkew` | `sensor`, signed `ppm` and optional signed `stepUs`. Changes `device_us` only. |
| `stale` | `sensor`. Repeats the last good packet with its original acquisition and device times and a new delivery time. |
| `dropout` | `sensor` and optional `probability` in [0, 1]. Omission drops every acquisition in the window. |
| `imuClipping` | `accelLimit` in m/s² and `gyroLimit` in rad/s. Both are positive and below the profile limits. |
| `vibration` | `accelAmplitude` in m/s², `gyroAmplitude` in rad/s, `frequencyHz`, and optional relative second `harmonic`. The forward body axis sees the signal at 250 Hz. |
| `magInterference` | Body FLU vector `fieldUt`, plus optional vector `perAmpUt` in µT/A. |
| `pressureDisturbance` | Signed `pressurePa`. A step by default. Set `ramp: true` for a linear ramp across the window. Both enter before the pressure lag. |
| `multipath` | `positionEnuM`, `sigma` in metres, `tauS` in seconds, optional `velocityEnuMps` and `growAccuracy`. The bias approaches its target with time constant `tauS` and position also gets correlated wander. With `growAccuracy: true`, the reported variances grow with the added errors. |

The generic transport faults accept `imu`, `mag`, `baro`, `gnss`, `range` and `camera`. The JSON event schema is unchanged. PX4 HIL uses acquisition timestamps and receives held packets and gaps. The ROS bridge suppresses repeated acquisition timestamps and preserves gaps. The device clock is available in the event stream. See the [S04 protocol and evidence](../validation/S04/README.md).

## Clocks and consumers

Each event has a unique session-local acquisition ID. Delivery can reorder IDs. A dropped acquisition leaves a gap. Use `sample_ms` for synchronized simulation time, `device_us` for the device clock, `delivery_ms` for scheduled release and `receipt_ms` for the host's simulation tick when it drained the queue. `host_receipt_us` is elapsed monotonic host time since plant creation. Exclude it from deterministic comparisons. The ROS adapter optionally logs its own monotonic read time. These clocks do not establish when a flight estimator fused a sample.

### PX4 SITL and ROS 2

Run the following in a ROS 2 environment with the Python message packages available. It starts the simulator listener. PX4 must connect separately. The model generated above is an idle sensor probe. Use a flight-ready model for flight tests.

```sh
simulation-engine/target/app/drone-engine --autopilot px4-sitl 127.0.0.1:4560 ../courtyard-p05.json --emit-sensors \
  | python3 -B scripts/alamein/ros2/sensor_bridge.py --receipt-log ../bridge-times.ndjson
```

For offline replay, pipe the saved NDJSON to the same adapter. The optional mirror is a synchronous stdout pipe. A slow reader can stall the simulator. Omit `--emit-sensors` for a socket-only experiment. Start a new adapter for each session. The P05 bridge accepts one acquisition per sensor timestamp and drops held or older samples independently per device. It rejects impossible delivery times. The optional `--clock` publishes monotonic simulation time from the queue's receipt tick (scan end for LiDAR). Message headers retain acquisition time. A GNSS fix sampled at 100 ms and received at 180 ms therefore carries a 100 ms header even as the clock advances to 180 ms. The optional `--tf` publishes a static transform from `base_link` to every sensor frame. `--wait-for N` holds the input until N subscribers are matched on every topic. `--reliable` offers reliable, transient-local delivery for recording, because the default sensor QoS drops data whenever a reader stalls.

#### Live graph check

The [live check](../../scripts/alamein/ros2/live_check.py) runs the engine, the bridge and a separate subscriber on ROS 2 Jazzy, records with rosbag2 and replays the bag. It compares every message with the engine rows: value, acquisition stamp, frame, NO_FIX window, growing covariance, `/clock` order, PointCloud2 layout, static transforms and a second session. It exits with 77 when ROS 2 is missing. In the final harness 19 of 20 repeats delivered all 4,267 data messages in both sessions and the replay ([result](evidence/P05-ros2-live.json)). The run that failed lost the first 100 IMU samples while the host was compiling. Reversing the accelerometer axes in the bridge makes the check fail.

```sh
micromamba create -n ros -c robostack-jazzy -c conda-forge ros-jazzy-rclpy ros-jazzy-sensor-msgs ros-jazzy-geometry-msgs \
  ros-jazzy-tf2-ros ros-jazzy-tf2-ros-py ros-jazzy-rosgraph-msgs ros-jazzy-rosbag2 ros-jazzy-ros2bag matplotlib-base
micromamba run -n ros python -B scripts/alamein/ros2/live_check.py --out ../ros-live
```

| Consumer | Conversion and noise ownership |
| --- | --- |
| [PX4 writer](../../simulation-engine/engine-host/src/autopilot/px4/measurements.rs) | Blaze owns the noise. The writer maps FLU to FRD and ENU to NED. HIL_SENSOR marks only fresh fields, with gauss and hPa. HIL_GPS uses degree × 10⁷, mm AMSL, cm/s and DOP × 100. No fix uses type 1, zero satellites, zero placeholder coordinates and unknown DOP/speed. A missing range suppresses DISTANCE_SENSOR. The P05 writer omits HIL_STATE_QUATERNION. Check PX4 input, estimator handling and any additional simulator noise in P06. |
| [ROS 2 bridge](../../scripts/alamein/ros2/sensor_bridge.py) | Copies the same events without adding noise. Topics under `blaze/` are `imu` (orientation unavailable), `mag` (tesla), `pressure` (Pa), `range` (metres or NaN), `fix` (NavSatFix) and `velocity` (Vector3Stamped in ENU). A lost fix emits status −1 with NaN coordinates and no velocity. Pass a surveyed `--geoid-m` for ellipsoid altitude. Otherwise altitude stays NaN. V8 AMSL zero is provisional. |
| ArduPilot | The current JSON path leaves emulated sensors and noise to the firmware. It rejects P05 to avoid combining that path with this model or silently forwarding ideal coordinates. Verify a single noise owner and no-fix behavior in P07. PX4 and ArduPilot hardware modes reject this suite. The separate [P06 custom prototype](firmware-support.md) takes the IMU subset only. |

The [benchmark runner](../../scripts/alamein/benchmarks/phase5.py) repeats 1,108 evidence rows, tests eight staged V8 streams, rejects five invalid configurations and checks ROS field dictionaries without ROS libraries. The [loopback probe](../../scripts/alamein/benchmarks/phase5_wire.py) compares two real TCP streams with the NDJSON mirror. Each probe sees 69 IMU packets and five range packets before the second GNSS message. GNSS sample times 100 and 200 ms arrive at simulated ticks 180 and 280. The Rust decoder also checks the encoded masks, units and no-fix transitions.

[Wire definitions](https://mavlink.io/en/messages/common.html#HIL_SENSOR) · [GNSS](https://mavlink.io/en/messages/common.html#HIL_GPS) · [Range](https://mavlink.io/en/messages/common.html#DISTANCE_SENSOR) · [ROS sensor messages](https://docs.ros.org/en/humble/p/sensor_msgs/)
