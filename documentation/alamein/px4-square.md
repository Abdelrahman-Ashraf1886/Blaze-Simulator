# P06 · Quad X flight and loss of GNSS

[Results](evidence/px4/metrics.json) · [PX4 configuration](../../scripts/alamein/firmware/px4_square/start.pxh) · [Mission](../../scripts/alamein/benchmarks/px4_square.py) · [Scorer](../../scripts/alamein/benchmarks/px4_score.py) · [Other stacks](firmware-support.md)

![Measured and estimated square with tracking error and the separate GNSS-loss flight](evidence/px4/flight.png)

## What flew

PX4 v1.16.0 SITL ran the stock multicopter control modules and EKF2 against the Blaze desktop physics engine on Linux. The synthetic open world uses Alamein ENU, the one-kilogram Quad X fixture, seed 42, flat ground and calm air. Home altitude is the unsurveyed zero datum. No board or external GCS was connected.

The simulator runs four 1 ms steps per 4 ms IMU sample. The PX4 TCP endpoint is 4560. A separate localhost MAVLink client uses ports 14580 and 14540 to send a fixed Offboard position and velocity schedule. In the stock run it reads the local position message's **clock only**. Mode, arming and landing requests go to the launched SITL child's console. The pilot receives no Blaze evaluation stream. The clock establishes a common time base for the ULog and truth file.

The path climbs 3 m in 8 s, holds for 20 s, then follows four 10 m legs. Each leg has a 12 s half-cosine profile and 5 s of hold. Automatic landing starts after 96 s. The route score starts at the climb and ends before landing. Hold scores omit the first 2 s of each plateau. Position is relative to the settled starting point in north, east, down coordinates.

| Run | Result | Data |
|---|---|---|
| Square | Route RMSE 0.15285 m. Hold and corner RMSE 0.057–0.149 m. EKF2 relative position RMSE 0.03372 m. Landed and disarmed. | [10 Hz trace](evidence/px4/square.csv) · [ULog](evidence/px4/square.ulg.xz) |
| Receiver outage | Quality ramp at 22 s. First logged no-fix at 25.076 s. Failsafe at 28.752 s. Blind landing detected at 38.828 s, **4.87 m horizontally from the start**. | [10 Hz trace](evidence/px4/outage.csv) · [ULog](evidence/px4/outage.ulg.xz) |

Both logs have zero reported dropouts. Horizontal and vertical reset counters stayed constant from route start to touchdown. The single heading reset at 18.632 s on the square coincided with the in-flight magnetometer alignment flag at 18.62 s. PX4's [height-based alignment request](https://github.com/PX4/PX4-Autopilot/blob/v1.16.0/src/modules/ekf2/EKF/aid_sources/magnetometer/mag_control.cpp#L358-L374) explains why the scorer checks the flag and rejects extra resets.

The outage was a separate flight. The model removed the fix over the half-open sample interval 25–43 s, then restored reception with the P05 recovery curve. PX4 had already landed and stopped logging by restoration. No claim of in-flight re-acquisition, visual aiding or obstacle clearance follows from the landing. The CSV leaves estimator cells empty after logging ends. GNSS innovation RMS covers the mission up to the earlier of loss and touchdown. Raw innovations before origin initialization or during an invalid zero-coordinate fix can be extremely large and have no position-error interpretation.

## Sensor and timing limits

- **Update:** the desktop bench now uses `receiver` instead of **reference**. The later [`receiver` mode](sensors.md#time-correlated-gnss-and-stock-px4) flies this square with every GNSS check at its stock value.
- P05's existing calibrated profile produced excessive GPS drift during the stationary preflight check. PX4 refused the flight. An ideal trial produced stale readings from constant instruments. The opt-in **reference** mode uses calibrated IMU, magnetometer, pressure and range with a synthetic precision GNSS receiver. Its per-axis horizontal, vertical and speed standard deviations are 0.05 m, 0.08 m and 0.02 m/s. This qualification does not cover measured hardware or the original calibrated GNSS. The existing profiles and PX4 preflight checks remain available.
- P05 sends HIL_SENSOR, HIL_GPS and valid DISTANCE_SENSOR measurements. PX4 requests HIL_STATE_QUATERNION and has [ground-truth publishers](https://github.com/PX4/PX4-Autopilot/blob/v1.16.0/src/modules/simulation/simulator_mavlink/SimulatorMavlink.cpp#L527-L615). The P05 path omits this message. The legacy simulator path is separate.
- The unpaced host occasionally stopped receiving actuator messages during startup. The runner and desktop bench enable `--pace-px4` to cap acceleration at 4×. The nominal recorded 32,225 accepted controls with a median host interval of 1.073 ms. The 4 ms period refers to simulated time. The two-second actuator watchdog remains enabled. A terminal EOF or reset after the runner shuts down PX4 is expected. An early exit fails the run.
- The [link check](../../scripts/alamein/benchmarks/px4_link.py) uses a controlled peer. Two fresh starts, rejected duplicate, old and foreign controls, 100 ms delay, watchdog shutdown, disarmed outputs and identical IMU samples with and without tracing are checked separately. These are protocol checks. SITL measurements do not qualify real-time hardware.

## Reproduce on Linux

Use a trusted PX4 v1.16.0 SITL build with simulator_mavlink, EKF2 and the standard multicopter modules. The recorded host build used the release archive and its pinned MAVLink submodule `5bfd76d8`, with the optional uXRCE-DDS client omitted. Local archive build metadata in the ULog identifies a local build. The host does not permit the PX4 Unix-domain daemon socket. The runner uses the built-in pxh console with an explicit startup file and a private temporary root for each process. No shell driver or telemetry connection to hardware is used.

From the Blaze repository root, build the desktop engine and set PX4_BUILD to the absolute path of the PX4 build directory containing bin/px4 and etc. Choose new output directories. The runner requires the listed loopback ports to be free.

```sh
npm ci
npm run engine:build
python3 -m pip install pymavlink==2.4.50 pyulog==1.4.0 numpy matplotlib
python3 -B scripts/alamein/benchmarks/px4_link.py
python3 -B scripts/alamein/benchmarks/px4_square.py --px4 "$PX4_BUILD" --out ../square
python3 -B scripts/alamein/benchmarks/px4_square.py --px4 "$PX4_BUILD" --out ../outage --loss
python3 -B scripts/alamein/benchmarks/px4_score.py --square ../square --outage ../outage --out ../scored
```

The scorer stores original ULogs losslessly. Use `xz -dk square.ulg.xz` and `xz -dk outage.ulg.xz` from the output folder. SHA-256 digests in metrics.json apply to the decompressed bytes. Each source run also retains its complete per-step truth file, model, console output and timestamps. Scheduling varies between runs. Use the acceptance checks instead of comparing file hashes across flights.

## Offboard position comparison

For A06.6, each fresh PX4 SITL process flew the same 96 s reference schedule with the same vehicle, sensor configuration, seed and calm environment. A separate Python process read EKF2 position and velocity over MAVLink and sent velocity targets. PX4 retained its velocity, attitude and rate loops. The three [experimental laws](../../scripts/alamein/benchmarks/position_trials.py) run outside the firmware. The stock position and velocity reference above is a separate experiment.

![Tracking error of PID, SMC and ST-SMC during climb, hover and four legs. Shaded bands show the holds.](evidence/position/comparison.png)

| Outer loop | 3D route RMSE vs simulation truth | Largest hold RMSE | Trace | Original ULog |
|---|---:|---:|---|---|
| PID | 0.15820 m | 0.16301 m | [CSV](evidence/position/pid/square.csv) | [XZ](evidence/position/pid/square.ulg.xz) |
| SMC | 0.13785 m | 0.11830 m | [CSV](evidence/position/smc/square.csv) | [XZ](evidence/position/smc/square.ulg.xz) |
| ST-SMC | 0.15279 m | 0.14701 m | [CSV](evidence/position/stsmc/square.csv) | [XZ](evidence/position/stsmc/square.ulg.xz) |

SMC had the lowest route RMSE in this scenario. The [scores](evidence/position/metrics.json) cover one accepted flight per law. The first SMC ULog had an 8 ms dropout and failed the log integrity check. The rerun kept the same settings. All three accepted logs had one heading reset coincident with in-flight magnetometer alignment, no horizontal or vertical position resets and zero dropouts. Further runs across seeds, disturbances and sensor profiles are needed to assess repeatability.

Per NED axis, define `e = target - estimate`, feedforward speed `v`, estimated speed `dx` and `s = clip(e / 0.20, -1, 1)`. The output adds a correction limited to ±0.60 m/s to `v`. Each integral contribution is accumulated from zero with the observed time step and clamped to ±0.25 m/s.

| Law | Correction before limiting |
|---|---|
| PID | `1.10 e + 0.08 integral(e) + 0.12 (v - dx)` |
| SMC | `0.65 e + 0.20 s` |
| ST-SMC | `0.60 sqrt(abs(e)) s + 0.12 integral(s)` |

Use the same build and dependencies as above with a fresh runs directory. The [comparison script](../../scripts/alamein/benchmarks/compare_position.py) checks the controller labels and matching model files before scoring. Omit `--px4` to rescore the complete local run folders. The published CSV files are sampled for inspection, so preserve the full local runs for rescoring.

```bash
python3 -B scripts/alamein/benchmarks/test_position_trials.py
python3 -B scripts/alamein/benchmarks/compare_position.py --px4 "$PX4_BUILD" --runs ../trials --out ../compared
```
