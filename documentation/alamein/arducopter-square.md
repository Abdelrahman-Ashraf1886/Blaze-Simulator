# P07 · ArduCopter on the Blaze Quad X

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

The likely source is a gyro drift that ArduPilot SITL adds by default, `SIM_DRIFT_SPEED=0.05` degrees per second per minute. The logged gyro on the ground rises at 0.0505. The estimator lags behind this drift. Its tilt error was 0.27 degrees when GPS was lost and 0.76 degrees at 79 s. The controller levels the estimated attitude, so the real vehicle stays slightly tilted and speeds up sideways.

| Moment | Time | Distance from the hover point |
|---|---:|---:|
| GPS lost | 61.3 s | 0.04 m |
| Landing mode starts | 69.0 s | 1.10 m |
| Descent starts | 73.5 s | 3.38 m |
| Just before contact | 78.9 s | 9.04 m |

About 88% of the drift builds up after landing mode starts. It includes a wait of about 4.5 s before the descent. A second source of horizontal velocity, such as optical flow or VIO, would limit it. An earlier failsafe or a shorter descent would reduce it. This is a log analysis. Confirm the cause by repeating the flight with `SIM_DRIFT_SPEED=0`.

Repeat with `python scripts/alamein/benchmarks/gps_drift.py`.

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
python3 -B "$bench/arducopter_score.py" --runs ../p07-runs --out ../p07-results
python3 -B "$bench/plot_arducopter.py" ../p07-results
```

The runner verifies the executable digest before launch. Its six independent cases are `square`, `gps`, `compass`, `external`, `disconnect` and `restart`. Run an isolated case with `--case` and a fresh destination. Preserve the full local run folders for scoring. Each summary includes the engine and firmware digests. Scores and timing can vary between runs.

The offline audit reads the four published logs, checks their decompressed SHA-256 values, verifies the source and flight events, and tests rejection of corrupted traces. The plotter uses the published CSV samples and metrics. For a clean working tree, copy the evidence directory before plotting.

```sh
python3 -B scripts/alamein/benchmarks/test_arducopter_score.py -v
cp -R documentation/alamein/evidence/P07 ../p07-charts
python3 -B scripts/alamein/benchmarks/plot_arducopter.py ../p07-charts
cargo test --manifest-path simulation-engine/Cargo.toml --locked -p engine-host --features autopilot
```

[Support matrix](firmware-support.md#arducopter-json) · [Phase plan](Blaze_Alamein_Final_Plan.md#p07) · [Guided commands](https://ardupilot.org/dev/docs/copter-commands-in-guided-mode.html) · [External navigation](https://ardupilot.org/dev/docs/mavlink-nongps-position-estimation.html) · [Vicon simulator source](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/SITL/SIM_Vicon.cpp)
