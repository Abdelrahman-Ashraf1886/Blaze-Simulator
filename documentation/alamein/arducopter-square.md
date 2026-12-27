# P07 · ArduCopter on the Blaze Quad X

**GPS-loss follow-up.** The [opt-in cold-start study](gps-cold-start.md) preserves the 18 s outage and default simulated gyro drift. It compares a frozen stationary calibration with matched control flights. The baseline below remains the default profile.


**Linux SITL passed the P07 checks on ArduCopter 4.7.3.** Both navigation sources completed the 96 s square. The largest hold RMSE was 0.151 m against a 0.50 m limit. In a separate GPS outage, the vehicle entered LAND automatically and drifted 10.10 m from launch before touching down. That result warrants a separate investigation before relying on landing accuracy without GPS.

[Full-rate scores and build hashes](evidence/P07/metrics.json) · [Flight runner](../../scripts/alamein/benchmarks/arducopter_square.py) · [Scoring code](../../scripts/alamein/benchmarks/arducopter_score.py) · [Offline checks](../../scripts/alamein/benchmarks/test_arducopter_score.py)

![Ground track, three-dimensional tracking error and altitude for GPS and simulated Vicon](evidence/P07/square.png)

## Independent rerun · 21 December 2026

On Linux x86-64 at `b26d797`, Rust 1.100.1, Python 3.12.16, pymavlink 2.4.50 and the pinned ArduCopter binary, the 50 host tests and five offline acceptance tests passed. A clean [idle session](evidence/P07/recheck-idle.json) verified the frame counter, four channels, 27 heartbeats and 500 Hz exchange. The rebuilt desktop engine then completed all six runs in the reproduction instructions in one attempt each.

| Rerun | Observation |
| --- | --- |
| GPS / external | Route RMSE 0.14269 / 0.15059 m. Largest of ten hold errors 0.15139 m. |
| GPS loss | LAND after 7.740 s. Touchdown offset 10.0955 m. The drift reproduced. |
| Compass | Peak X innovation 153 mG. Unhealthy at 68.525 s, healthy at 79.125 s. |
| JSON loss / cold start | Engine stopped after 2.059 s. All 3,094 new samples were idle. |

[Full-rate scores and build digests](evidence/P07/recheck.json) retain the second run separately. The logs, plots and sampled traces below belong to the original run. No hardware qualification or GPS-loss landing accuracy claim follows from either run.

## Battery and failsafe audit · 22 December 2026

The earlier logs used ArduCopter's 3,300 mAh default with a 5,200 mAh simulated pack. The square runner now derives `BATT_CAPACITY` from the model's coulombs divided by 3.6. The [new audit](evidence/P07/electrical.json) confirms 5,200 mAh in DataFlash for all three trials. Earlier records remain available above.

The [electrical replay](../../scripts/alamein/benchmarks/arducopter_electrical.py) replays every recorded PWM command through the exact same engine build. It requires matching timestamps and identical positions and velocities before comparing electrical data. Each healthy BAT sample is compared to the JSON value from one 2 ms interval earlier. The fixed delay applies to all signals and flights. Across 186,268 frames and 1,685 battery observations, maximum voltage and current differences were each below 0.5 µV and 0.5 µA respectively.

| Run | 500 Hz energy | Firmware energy | Difference | Minimum JSON voltage |
| --- | ---: | ---: | ---: | ---: |
| Square | 0.72480 Wh | 0.72525 Wh | +0.063% | 9.868 V |
| GPS loss | 0.21091 Wh | 0.21117 Wh | +0.121% | 9.930 V |
| Undervoltage | 0.14961 Wh | 0.14799 Wh | −1.086% | 8.778 V |

Each integral covers the BAT samples bracketing arming and disarming. The audit compares the firmware's accumulated mAh and Wh to right-endpoint integration of the same samples at 10 Hz, with a relative error limit of 0.1%. All six comparisons were within 0.009%. The 500 Hz column includes rapid transients and signed current during spin-down. This checks the simulated load line and firmware accounting. Real pack discharge curves, recharge acceptance and sensor calibration still need bench data.

For the separate undervoltage trial the synthetic pack resistance increases from 10 to 250 mΩ at the same 10 V open circuit. The first BAT sample below 9.6 V occurred at 50.325 s. After 10.100 s of sustained low voltage, ArduCopter logged a battery failsafe and entered LAND with reason 4. The pilot sent no LAND command. Touchdown occurred at 71.085 s and disarming at 72.801 s. The 10 s timer, threshold and simulated fault apply only to this trial.

The new GPS-loss flight still touched down 10.085 m from launch. At LAND entry the offset was 1.096 m. At the first restored fix the vehicle was moving horizontally at 1.418 m/s and had only 0.366 s before touchdown. Between those events the mean true tilt was 0.662° and the EKF3 mean tilt was 0.009°. Integrating the horizontal thrust direction under a weight-balance assumption, plus entry velocity, leaves a 0.144 m displacement residual. The approximation omits drag and vertical acceleration.

## Flight records

| EKF3 horizontal source | 3D route RMSE | Largest hold RMSE | EKF3 position RMSE relative to Blaze | Offset at rest | Evidence |
|---|---:|---:|---:|---:|---|
| GPS | 0.14127 m | 0.14958 m | 0.03947 m | 0.0475 m | [Trace](evidence/P07/square/trace.csv) · [DataFlash](evidence/P07/square/flight.BIN.xz) · [Events](evidence/P07/square/run.json) |
| Simulated Vicon with GPS disabled | 0.14365 m | 0.15100 m | 0.04637 m | 0.0129 m | [Trace](evidence/P07/external/trace.csv) · [DataFlash](evidence/P07/external/flight.BIN.xz) · [Events](evidence/P07/external/run.json) |

Each row represents one accepted flight. The small difference cannot establish a ranking. Both runs show a brief climb error above 0.50 m. T06.2 applies the threshold to stable intervals. All five intervals in each flight passed. DataFlash recorded normal arming, GUIDED flight, a requested LAND, disarming, zero reported logger drops and zero EKF3 fault bits while armed.

### Shared reference and axes

The [PX4 benchmark](px4-square.md) and this runner call the same position and velocity function. The vehicle is a 1 kg Quad X over level ground in calm air. The scorer checks the vehicle, world, motor order and flight configuration against the P06 fixture. The launch origin is 30.828385° N, 28.880146° E, 0 m, facing east. The JSON bridge converted the two 10 m markers from the Alamein east-north-up world into north-east-down coordinates within 1 mm. The measured headings at arm were 90.88° and 91.31°.

ArduCopter uses its own takeoff command to start the climb at boot time 50 s, after EKF3 reports the intended source. From route time 1.4 s the client streams local NED position and velocity with a fixed east heading. The route climbs to 3 m over 8 s, holds 20 s and flies north, east, south and west. Each 10 m leg lasts 12 s and ends with a 5 s hold. The runner requests LAND after 96 s on both complete squares. The clock and attitude safety check come from MAVLink. The pilot never reads the evaluator's trace.

Blaze advances the plant at 1 ms steps. After startup the JSON exchange runs at 500 Hz and the configured firmware scheduler runs at 250 Hz. The scorer checks every post-startup interval, interpolates XKF1 positions at the plant timestamps and computes the RMS of the Euclidean position error. It references plant positions to the settled ground position at 2 s and EKF3 positions to the estimate at the route epoch. The five hold windows are 10–28, 42–45, 59–62, 76–79 and 93–96 s, with the right edge excluded. Published CSV files sample every 50th plant record for inspection. Blank reference cells indicate time outside the scored reference.

## Sensor ownership

| Signal | Producer and EKF3 configuration |
|---|---|
| Motion and power | Blaze supplies simulated body rates, specific force, pose, velocity, voltage and current over JSON. The P05 measurement stream is absent. The flight client has no independent truth input. |
| IMU and height | ArduCopter has one simulated IMU and one barometer. The logged additional IMU noise settings are zero. The barometer noise setting is 0.2. EKF3 uses barometric height in both profiles. |
| Heading | The first compass supplies yaw. Additional compass sources are disabled. The configured additional magnetic noise is zero. |
| GPS | One receiver at 5 Hz with 100 ms delay. GPS supplies horizontal position and all velocity components. The configured additional GPS position noise is zero. [Model](evidence/P07/square/model.json) · [Parameters](evidence/P07/square/defaults.parm) |
| External navigation | The firmware's simulated Vicon device supplies MAVLink ODOMETRY on its fifth serial port. The position and velocity standard deviations are 0.025 m and 0.015 m/s. All three EKF3 source sets select external horizontal position and velocity. GPS is disabled and DataFlash contains zero GPS records. The global origin is set once. [Model](evidence/P07/external/model.json) · [Parameters](evidence/P07/external/defaults.parm) |

The firmware synthesizes measurements from the same simulated motion. This verifies external data ingestion and fusion in a separate flight. It does not validate a physical Vicon system, a live GPS-to-vision handover or a camera estimator. PX4 and ArduCopter use different sensor implementations. Their absolute errors are not interchangeable measures of controller quality.

Initial preflight checks rejected a mismatched accelerometer configuration, a 10.5 V threshold above the simulator's 10 V open-circuit pack voltage and a request made before GPS aiding was ready. The SITL profile identifies the single simulated IMU, restores neutral calibration for the unused second IMU and uses a 9 V threshold for this synthetic pack only. The launcher waits for aiding and does not skip arming checks. Keep these parameters confined to this test.

### External-navigation screening

The acceptance check requires more than 900 non-ignored records of each type during the 96 s route and no gap of 800 ms or longer. Requested transmission rate and actual logged coverage differ. The first two profiles failed the velocity count. Pairing position and velocity in one message passed both checks.

| Requested stream | VISP positions | VISV velocities | Longest velocity gap | Result |
|---|---:|---:|---:|---|
| Separate messages, 30 Hz | 1,725 | 815 | 236 ms | Excluded |
| Separate messages, 50 Hz | 1,864 | 794 | 236 ms | Excluded |
| ODOMETRY, 50 Hz | 2,427 | 2,427 | 124 ms | Accepted |

[Screening counts and log digests](evidence/P07/vision-screen.json) include all three attempts. The accepted configuration uses `SIM_VICON_TMASK=16`. The two earlier attempts used mask 3. Only the accepted external flight's full log is included.

## Fault behavior

![GPS fix loss, automatic descent, horizontal drift versus EKF3 and compass innovation during a different flight](evidence/P07/faults.png)

### GPS interruption

The runner degrades reported accuracy at boot time 58 s and reduces satellite count before disabling the receiver at 61 s. It restores the receiver at 79 s. The three boundaries correspond to route times 8, 11 and 29 s, matching the P06 timing. The first logged invalid fix was at 61.285 s. The firmware entered LAND at 69.025 s, 7.740 s later, with reason 6 and an EKF failsafe message. The client sent no LAND command in this case.

The horizontal difference between the estimated and simulated positions peaked at 8.05 m during loss. GPS returned at 79.285 s, shortly before inferred contact at 79.651 s. The vehicle was 10.1039 m from launch at contact and 10.2891 m away after settling. The scorer identifies contact by the fall in downward speed through 0.20 m/s within 3 mm of resting height. Using a 3 cm altitude crossing alone gave an earlier, smaller offset. The fault test establishes a protective mode change. It provides no guarantee of obstacle clearance or landing accuracy.

#### Where the drift comes from

![Tilt error and distance from the hover point after GPS loss](evidence/P07/gps/drift-cause.png)

ArduPilot SITL adds gyro drift by default, `SIM_DRIFT_SPEED=0.05` degrees per second per minute. In the original flight the logged X gyro on the ground rose at 0.0505 in those units. The estimator lagged behind this drift. Its tilt error was 0.27 degrees when GPS was lost and 0.76 degrees at 79 s. The controller leveled the estimated attitude, so the simulated vehicle stayed slightly tilted and sped up sideways.

| Moment | Time | Distance from the hover point |
|---|---:|---:|
| GPS lost | 61.3 s | 0.04 m |
| Landing mode starts | 69.0 s | 1.10 m |
| Descent starts | 73.5 s | 3.38 m |
| Just before contact | 78.9 s | 9.04 m |

About 88% of the drift built up after landing mode started, including a wait of about 4.5 s before descent. Recreate the historical plot with `python scripts/alamein/benchmarks/gps_drift.py`.

#### Controlled gyro comparison

[Four new flights](evidence/P07/gyro-drift-control.json) repeated the GPS outage with the corrected 5,200 mAh profile. The [comparison runner](../../scripts/alamein/benchmarks/arducopter_drift.py) reverses the order in the second pair and starts each flight with fresh SITL state. All 1,368 other logged startup parameters matched. The first lost fix, autonomous LAND (reason 6) and restored fix occurred at 61.285 s, 69.025 s and 79.285 s in all four runs.

| SITL gyro setting | Ground X rate slope (°/s/min) | Mean true tilt during LAND before fix | Contact offsets from launch | Mean offset |
|---|---:|---:|---:|---:|
| Default 0.05 | 0.05047 | 0.6615° | 10.08557 m, 10.09951 m | 10.09254 m |
| Diagnostic control 0 | 0.000477 | 0.06544° | 0.77562 m, 0.75908 m | 0.76735 m |

For each run the scorer requires 875 healthy, continuous 25 Hz IMU samples over 5–40 s, no DataFlash drops, the original GPS fault and mode checks, and normal disarm. Replay matched position, velocity and timing across 222,390 frames at 500 Hz and checked 1,390 BAT samples. The JSON records log and trace hashes. Fresh captures can vary slightly.

Removing simulated gyro drift reduced the mean offset by 9.32519 m (92.397%). This identifies a dominant cause in this model. The two pairs do not establish real-world accuracy. **The default still drifts about 10 m.** The normal GPS scorer rejects zero-drift logs. A separate [aided outage](gps-aided.md) now tests a simulated Vicon handover. The control’s residual offset remains unexplained.

[GPS trace](evidence/P07/gps/trace.csv) · [DataFlash](evidence/P07/gps/flight.BIN.xz) · [Parameter acknowledgements and events](evidence/P07/gps/run.json)

### Compass disturbance

A temporary X offset from 61 to 66 s produced a peak absolute X innovation of 151 mG. The runner then interrupted the first compass from 68 to 79 s. DataFlash reported it unhealthy at 68.525 s and healthy at 79.125 s, with corresponding error and recovery events. ArduCopter stayed in GUIDED and landed on request at 92.017 s. This build did not trigger an automatic compass-loss landing in this scenario.

[Compass trace](evidence/P07/compass/trace.csv) · [DataFlash](evidence/P07/compass/flight.BIN.xz) · [Parameter acknowledgements and events](evidence/P07/compass/run.json)

### JSON interruption and restart

The runner paused the local SITL child during hover. With a two-second deadline the engine exited after 2.021 s of wall time. Duplicate frames can still retrieve the previous response. Only a fresh valid frame renews the deadline. The Rust regression test keeps sending duplicate and partial packets to verify this behavior. The next cold session began at 1 ms and remained at zero motor command for all 3,096 recorded samples. Restart creates a fresh session and deliberately requires a new arming sequence.

[Timeout](evidence/P07/disconnect/run.json) · [Last active samples](evidence/P07/disconnect/endpoint.csv) · [Restart](evidence/P07/restart/run.json) · [Idle samples](evidence/P07/restart/endpoint.csv) · [Bridge implementation](../../simulation-engine/engine-host/src/autopilot.rs)

## Reproduce on Linux x86-64

Use a private simulation environment with procfs, Python 3.12 or later, Rust and Node. The upstream SITL listener can bind all interfaces. The scripts connect only on loopback and verify the local child owns its listener. Keep UDP 9002 and TCP 5761 free. The idle check uses UDP 14565 for MAVLink. Do not start Betaflight or a GCS on these ports during the run. Use fresh output directories.

```sh
python3 -m pip install pymavlink==2.4.50 numpy matplotlib
npm run engine:build
curl -fSL https://firmware.ardupilot.org/Copter/stable-4.7.3/SITL_x86_64_linux_gnu/arducopter -o ../arducopter
echo "37e8502e9dd7ed19f4e825c37e2992f4128d41f1cc92837c1dc07a172b62cb1e  ../arducopter" | sha256sum -c -
chmod +x ../arducopter
bench=scripts/alamein/benchmarks
python3 -B "$bench/arducopter_link.py" --copter ../arducopter --out ../p07-idle
python3 -B "$bench/arducopter_square.py" --copter ../arducopter --runs ../p07-runs
python3 -B "$bench/arducopter_square.py" --copter ../arducopter --runs ../p07-runs --case undervoltage
python3 -B "$bench/arducopter_score.py" --runs ../p07-runs --out ../p07-results
python3 -B "$bench/arducopter_electrical.py" --runs ../p07-runs --out ../p07-results/electrical.json
python3 -B "$bench/arducopter_drift.py" --copter ../arducopter --runs ../p07-gyro --out ../p07-results/gyro-drift-control.json
python3 -B "$bench/plot_arducopter.py" ../p07-results
```

The runner verifies the executable digest before launch. Its six baseline cases are `square`, `gps`, `compass`, `external`, `disconnect` and `restart`. Run the additional `undervoltage` case under the same root. Each case needs its own fresh subdirectory. Preserve the full local runs and the exact engine binary until the electrical audit finishes. The published 10 Hz traces alone cannot reconstruct the 500 Hz PWM inputs. Scores and timing can vary between runs.

The electrical audit uses `square`, `gps` and `undervoltage` by default. Pass `--case` to replay a single case. Use `--legacy-capacity` only with original 3,300 mAh firmware logs and their matching engine. The report flags the capacity mismatch and excludes the later undervoltage trial.

The gyro diagnostic needs its own fresh directory. Omit `--copter` on a subsequent invocation to rescore those four captures without launching SITL.

The offline audit reads the four published logs, checks their decompressed SHA-256 values, verifies the source and flight events, and tests rejection of corrupted traces. The plotter uses the published CSV samples and metrics. For a clean working tree, copy the evidence directory before plotting.

```sh
python3 -B scripts/alamein/benchmarks/test_arducopter_score.py -v
python3 -B scripts/alamein/benchmarks/test_arducopter_electrical.py -v
python3 -B scripts/alamein/benchmarks/test_arducopter_drift.py -v
cp -R documentation/alamein/evidence/P07 ../p07-charts
python3 -B scripts/alamein/benchmarks/plot_arducopter.py ../p07-charts
cargo test --manifest-path simulation-engine/Cargo.toml --locked -p engine-host --features autopilot
```

[Support matrix](firmware-support.md#arducopter-json) · [Phase plan](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/ad35d57eecd8be1f91b923d670dafafc668dc1a3/documentation/alamein/Blaze_Alamein_Final_Plan.md#p07) · [Guided commands](https://ardupilot.org/dev/docs/copter-commands-in-guided-mode.html) · [External navigation](https://ardupilot.org/dev/docs/mavlink-nongps-position-estimation.html) · [Vicon simulator source](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/SITL/SIM_Vicon.cpp)

The [rebuilt-engine repetition](evidence/P07/gyro-drift-repeat.json) gave 10.09789 m at default drift and 0.78041 m in the idealized control.
