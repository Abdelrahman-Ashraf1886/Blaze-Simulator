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
- The registered [Engineering footprint and roof](wind-field.yaml) define a signed distance independent of the wind switch. The outer 8 m increase correlated directional error and random noise on position and velocity. Inside the envelope the fix is absent. On exit the worse of the local exposure and a three-second recovery curve controls quality. The proxy covers Engineering only. It does not trace satellite paths.
- Range uses the first fixed Rapier surface and rejects incidence above 60°, missed beams and out-of-range distances. Explicit obstacle ID prefixes `glass:` and `mesh:` suppress the return and block surfaces behind them. Untagged V8 solids remain opaque. The tags are a controlled policy pending material survey. The [4° wing probe](evidence/P02.png) remains a separate oblique geometry regression. Stereo, RGB, flow and 3D LiDAR belong to P10.

## Clocks and consumers

Each event has a unique session-local acquisition ID. Delivery can reorder IDs. A dropped acquisition leaves a gap. Use `sample_ms` for synchronized simulation time, `device_us` for the device clock, `delivery_ms` for scheduled release and `receipt_ms` for the host's simulation tick when it drained the queue. `host_receipt_us` is elapsed monotonic host time since plant creation. Exclude it from deterministic comparisons. The ROS adapter optionally logs its own monotonic read time. These clocks do not establish when a flight estimator fused a sample.

### PX4 SITL and ROS 2

Run the following in a ROS 2 environment with the Python message packages available. It starts the simulator listener. PX4 must connect separately. The model generated above is an idle sensor probe. Use a flight-ready model for flight tests.

```sh
simulation-engine/target/app/drone-engine --autopilot px4-sitl 127.0.0.1:4560 ../courtyard-p05.json --emit-sensors \
  | python3 -B scripts/alamein/ros2/sensor_bridge.py --receipt-log ../bridge-times.ndjson
```

For offline replay, pipe the saved NDJSON to the same adapter. The optional mirror is a synchronous stdout pipe. A slow reader can stall the simulator. Omit `--emit-sensors` for a socket-only experiment. Start a new adapter for each session. The P05 bridge accepts one acquisition per sensor timestamp and drops held or older samples independently per device. It rejects impossible delivery times. The optional `--clock` publishes monotonic simulation time from the queue's receipt tick (scan end for LiDAR). Message headers retain acquisition time. A GNSS fix sampled at 100 ms and received at 180 ms therefore carries a 100 ms header even as the clock advances to 180 ms. The optional `--tf` publishes the static LiDAR mount. A live graph is still needed to verify delivery.

| Consumer | Conversion and noise ownership |
| --- | --- |
| [PX4 writer](../../simulation-engine/engine-host/src/autopilot/px4/measurements.rs) | Blaze owns the noise. The writer maps FLU to FRD and ENU to NED. HIL_SENSOR marks only fresh fields, with gauss and hPa. HIL_GPS uses degree × 10⁷, mm AMSL, cm/s and DOP × 100. No fix uses type 1, zero satellites, zero placeholder coordinates and unknown DOP/speed. A missing range suppresses DISTANCE_SENSOR. The P05 writer omits HIL_STATE_QUATERNION. Check PX4 input, estimator handling and any additional simulator noise in P06. |
| [ROS 2 bridge](../../scripts/alamein/ros2/sensor_bridge.py) | Copies the same events without adding noise. Topics under `blaze/` are `imu` (orientation unavailable), `mag` (tesla), `pressure` (Pa), `range` (metres or NaN), `fix` (NavSatFix) and `velocity` (Vector3Stamped in ENU). A lost fix emits status −1 with NaN coordinates and no velocity. Pass a surveyed `--geoid-m` for ellipsoid altitude. Otherwise altitude stays NaN. V8 AMSL zero is provisional. |
| ArduPilot | The current JSON path leaves emulated sensors and noise to the firmware. It rejects P05 to avoid combining that path with this model or silently forwarding ideal coordinates. Verify a single noise owner and no-fix behavior in P07. PX4 and ArduPilot hardware modes reject this suite. The separate [P06 custom prototype](firmware-support.md) takes the IMU subset only. |

The [benchmark runner](../../scripts/alamein/benchmarks/phase5.py) repeats 1,108 evidence rows, tests eight staged V8 streams, rejects five invalid configurations and checks ROS field dictionaries without ROS libraries. The [loopback probe](../../scripts/alamein/benchmarks/phase5_wire.py) compares two real TCP streams with the NDJSON mirror. Each probe sees 69 IMU packets and five range packets before the second GNSS message. GNSS sample times 100 and 200 ms arrive at simulated ticks 180 and 280. The Rust decoder also checks the encoded masks, units and no-fix transitions.

[Wire definitions](https://mavlink.io/en/messages/common.html#HIL_SENSOR) · [GNSS](https://mavlink.io/en/messages/common.html#HIL_GPS) · [Range](https://mavlink.io/en/messages/common.html#DISTANCE_SENSOR) · [ROS sensor messages](https://docs.ros.org/en/humble/p/sensor_msgs/)
