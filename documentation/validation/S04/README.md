# S04 - Sensors and estimator faults

**Status open.** Revision 2 passed the reference filter false-alarm limit in both operational modes. Consistency and fault-detection failures keep S04 open. New PX4 runs need Linux with PX4 v1.16.0. Hardware distributions await B02.

| Field | Value |
| --- | --- |
| Owner or reviewer | Unassigned |
| Code | Worktree changes based on `51929d1` |
| Environment | Windows x64, Rust 1.100.1, Python 3.14.5, Node 26.14.0 |
| Configuration | 1 kHz Rapier rigid-body simulation, 250 Hz IMU, 80 ms GNSS delay |
| Seeds | Tune 41000 to 41063. Evaluate faults on 52000 to 52019 and false alarms on 63000 to 63099. Named cases 42, 7 and 1234. Seed 42 for representative traces. |
| Inputs | [Frozen protocol](protocol.json), [threshold selection](tuning.json), [sensor profiles](../../alamein/sensors.md) |

## Commands

Run from the worktree root. The evidence runner builds the release example using offline Cargo. It uses four replay threads by default and accepts up to six. Its Python dependencies are in the standard library. The single revision 2 run took 82 s including the build and tuning.

```powershell
python -B scripts/validation/s04_sensors.py --threads 6
cargo test --workspace --locked --offline -j 4 --features engine-host/autopilot --manifest-path simulation-engine/Cargo.toml --no-fail-fast
cargo test --release --locked --offline -j 4 --manifest-path simulation-engine/Cargo.toml -p engine-core --example s04_sensors
python -B scripts/validation/test_s04.py -v
python -B scripts/alamein/ros2/test_sensor_bridge.py -v
npm.cmd run regression
```

The existing workspace regression loader fallback also applies here. [S03 verification commands](../S03/README.md)

## Reference filter method and limits

The plant hovers for 10 s, follows the 96 s square timing from `px4_square.reference`, then runs for 5 s. A controller uses truth to apply thrust and torque. Peak position tracking error was 0.020 m. This is an open-loop estimator evaluation. Only the truth-driven controller flies the aircraft.

The evaluation-only 15-state reference ESKF estimates attitude, velocity, position and two three-axis IMU biases. It receives events in delivery order with receipt times. Stationary accelerometer and gyro samples seed tilt and bias. The first GNSS position seeds the location. The magnetometer seeds yaw and estimates a stationary motor-field offset from inclination. Profile mounts account for the position and velocity of the GNSS antenna. The filter fuses on an 80 ms horizon. Its inputs are events, receipt time and profile constants. Truth enters the scorer after fusion. PX4 EKF2 and ArduPilot EKF3 are separate estimators.

The filter records normalized innovation squared (NIS) for GNSS position and velocity, barometer height and magnetometer yaw. A 99% chi-square gate and a 20-update upper-tail consistency check reject sustained disagreement. Aiding rejection leaves the filter propagating with any healthy sensors. IMU saturation, excess vibration and missing IMU data trigger constant-velocity coasting. The filter checks timestamp repetition, device clock drift and timeout on receipt. During a coast, the filter separates position and velocity covariance from attitude and biases. It suppresses magnetic updates and removes mount sensitivity to orientation and bias. When the IMU returns, the filter uses gravity and the latest magnetic field to realign and renews attitude uncertainty. Acceleration during realignment can bias tilt.

The magnetic variance includes 0.12 µT noise and 0.1 µT quantisation. Dividing their combined standard deviation by the 21.5 µT horizontal field gives 0.00574 rad. Only disjoint 20-sample blocks count toward persistent window rejection. The rolling statistic remains in the trace. Single observations over the chi-square gate are withheld immediately.

The reference filter suspends GNSS fusion above 1.1 HDOP. The geometry check is specific to this simulated open-sky route. When GNSS is missing or geometry is poor, it propagates attitude inertially and confines barometer corrections to vertical position and velocity. The P05 geometry ramp precedes loss of fix. Its early warning and the transport loss are logged separately.

A rejected GNSS channel can trigger a navigation reset after 1 s of consecutive, timely, good-geometry fixes. Velocity changes must stay below 0.65 m/s and displacement must agree with the preceding velocity to within 0.30 m per 100 ms. The reset replaces position and velocity, corrects for antenna offset, sets their covariance from the fix and clears their cross terms. These checks can accept a smooth multipath bias. The scorer matches each reset to the acquisition time on the 80 ms horizon. It counts resets on the affected sensor during the scheduled fault, including both outage ramps.

Detection requires a new rejection or coast on the affected sensor between onset and 300 ms after the window. An alarm at the same receipt time on the same sensor in the paired nominal run earns no credit. Latency uses the receipt clock. The gates are 90% detection, 2 s p95 latency and at most four fault-free alarm episodes per hour. Recovery needs three continuous seconds under the mode's position, velocity and yaw limits, starting within 10 s of the end. The receiver limits are 4 m, 0.40 m/s and 8 degrees. Fixed RTK uses 0.30 m, 0.25 m/s and 6 degrees. A failed recovery is blank in the per-seed CSV. The fault tables count undetected cases separately. Error scoring uses 10 Hz samples through 111 s. Each group reports the worst peak within the window, worst peak afterwards and worst final error across seeds for position, velocity and yaw. A run counts as diverged if any post-window position error exceeds 10 m, even if it later recovers.

## Why revision 1 was superseded

The original peaks stopped at the end of each fault. After high clipping on seed 42, the receiver error grew to about 860 m near 62 s (837 m at 62.0 s and 939 m at 62.8 s). RTK reached 586 m at 62.0 s. At 47.3 s the receiver had 49 degrees of pitch error. Its accelerometer bias changed by less than 0.001 m/s² while coasting. Aiding updates could still rotate the attitude through mount Jacobians and cross-covariance. Gravity then projected into horizontal acceleration and the filter rejected healthy GNSS. After the RTK outage the error was 11.3 m at 43 s and 81.2 m at 58 s. A residual over 6 m prevented even the old capped correction. [Original protocol](revision-1/protocol.json), [scores](revision-1/summary.json), [consistency](revision-1/consistency.json)

Four tuning flights per mode gave only 0.1212 h. Replaying the old nominal seeds gave 10 height alarms, five GNSS alarms and two heading alarms across the operational modes. Fault runs repeat many of the same nominal alarms. At 50 Hz, each 20-sample heading window shared 19 samples with the next. The lag-one correlation was 0.948 for the window statistic and about -0.006 for signed innovations. Neither mode had seven consecutive individual heading gate violations. Each had one seven-update streak when the rolling statistic and individual gate were combined. [Revision 1 diagnostics](revision-1/diagnostics.json)

## Reference filter consistency and false alarms

All limits below apply to the S04 reference filter. The separate PX4 results come from stored logs. The consistency screen used 100 fresh flights per mode and 5,000 samples per metric. The expected mean per degree of freedom was 0.65 to 1.35. At least 85% of samples had to lie inside the corresponding 95% chi-square interval.

| Sensor mode | Kinematic NEES per degree of freedom | NEES coverage | GNSS position NIS per degree of freedom | Checks passed |
| --- | ---: | ---: | ---: | ---: |
| Precision reference | 1.49 | 75.62% | 1.01 | 4/5 |
| Ordinary GPS | 48.65 | 1.64% | 0.26 | 3/5 |
| Fixed RTK | 3.25 | 35.50% | 0.10 | 3/5 |

The nine-state kinematic error failed in all modes. Velocity, height and heading innovations passed. Only the precision reference passed the GNSS position innovation check. In receiver mode slow horizontal wander is unobservable without another absolute reference. Correlated fixes can yield small innovations and a severely overconfident position estimate. RTK also has coloured error. [Consistency and alarm breakdown](consistency.json)

Each tuning candidate ran on 64 fault-free flights per mode. Both missed the ordinary GPS alarm gate in tuning. The frozen rule selected three disjoint high blocks over two. The evaluation rate is the episode count divided by exposure. Intervals are exact two-sided 95% Poisson intervals. The limit of four per hour applies to the point rate.

| Phase | Mode | Episodes | Hours | Alarms/h | 95% interval per hour |
| --- | --- | ---: | ---: | ---: | ---: |
| Selected tuning candidate | Ordinary GPS | 10 | 1.9392 | 5.16 | 2.47 to 9.48 |
| Selected tuning candidate | Fixed RTK | 3 | 1.9392 | 1.55 | 0.32 to 4.52 |
| Held out | Ordinary GPS | 3 | 3.0300 | 0.99 | 0.20 to 2.89 |
| Held out | Fixed RTK | 3 | 3.0300 | 0.99 | 0.20 to 2.89 |

All three held-out alarms in each mode came from the saturation check. The modes share IMU inputs across corresponding seeds. Ordinary GPS tuning also produced seven GNSS position alarms. The 20 paired control flights per mode are outside the rate trials.

## Reference filter and receiver bench, ordinary GPS

The 1.9527 m limit uses the three-sigma 96 s wander formula from P05. The static sensor run followed 3,000 seeds, or 6,000 horizontal axes. The 96 s endpoint exceeded on 15 axes (0.25%) with 0.654 m RMS. The peak since the first fix exceeded on 31 axes (0.52%). P05 documented 38 of 6,000 axes (0.63%). The seven-axis difference is within chance for independent streams. At the pooled rate, the standard deviation of the difference is about 8.3 axes. The named filter cases use the peak change in truth-minus-estimate since the route began on each horizontal axis. [P05 definition and original comparison](../../alamein/sensors.md)

| Seed | Peak wander (m) | 1.95 m limit |
| --- | ---: | --- |
| 42 | 0.976 | Pass |
| 7 | 0.360 | Pass |
| 1234 | 2.042 | **Fail** |

## Reference filter and receiver bench, fixed RTK

The fixed-RTK sensor run covered the same 3,000 seeds. Zero axes exceeded 0.20 m at the endpoint or at any fix during the 96 s interval. Endpoint RMS was 0.0054 m.

| Seed | Peak wander (m) | 0.20 m limit |
| --- | ---: | --- |
| 42 | 0.010 | Pass |
| 7 | 0.009 | Pass |
| 1234 | 0.016 | Pass |

## Reference filter fault results

Each group contains twenty held-out seeds. Ordinary GPS passed 11 of 20 groups and detected 280 of 400 faults. Fixed RTK passed 13 groups and detected 332 of 400 faults. There were zero coincident nominal alarms in the detection windows. The paired-control exclusion has a dedicated test. [Ordinary GPS table](receiver-faults.csv), [RTK table](rtk-faults.csv), [per-seed scores](runs.csv), [actions](actions.csv)

All 800 runs met the three-second recovery condition within 10 s. Four ordinary GPS runs exceeded 10 m after high multipath with enlarged reported variance. These were seeds 52002, 52006, 52016 and 52017. The worst peak was 10.61 m. All four later recovered. Three ordinary GPS pressure runs exceeded 4 m again at the final sample. RTK had zero divergences.

| Reference filter case | During peak (m) | Post-window peak (m) | Worst final (m) | Diverged | Recovered within 10 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Ordinary GPS, high clipping | 2.869 | 2.839 | 2.746 | 0 | 20/20 |
| Ordinary GPS, high vibration | 2.868 | 2.849 | 2.746 | 0 | 20/20 |
| Ordinary GPS, high multipath with larger variance | 9.027 | 10.610 | 2.751 | 4 | 20/20 |
| Ordinary GPS, P05 outage | 5.091 | 6.282 | 2.642 | 0 | 20/20 |
| Fixed RTK, high clipping | 0.042 | 0.034 | 0.026 | 0 | 20/20 |
| Fixed RTK, high vibration | 0.042 | 0.036 | 0.026 | 0 | 20/20 |
| Fixed RTK, high multipath with larger variance | 5.585 | 7.120 | 0.026 | 0 | 20/20 |
| Fixed RTK, P05 outage | 2.576 | 3.551 | 0.027 | 0 | 20/20 |

The P05 no-fix event was detected at 80 ms in both modes. Both missed the p95 latency limit on low clock skew and partial dropout. Both missed weak vibration, weak magnetic interference and the high multipath case with larger reported variance. Ordinary GPS also missed low correlated noise, low pressure disturbance and slow multipath. Its high correlated noise p95 was 6.98 s. RTK detected 12 of 20 slow multipath cases and took 5.44 s at p95 on the low pressure ramp.

**Resets onto faulty data.** The reference filter made 60 GNSS resets with ordinary GPS and 245 with RTK. Zero ordinary GPS resets and 145 RTK resets used faulted acquisitions. Those 145 resets affected 32 RTK flights. Low correlated noise accounted for 133 and slow multipath for 12. The affected runs had already rejected GNSS. A smooth bias can satisfy the continuity checks and pull the estimate onto the fault. The remaining 160 resets across the two modes were IMU realignments after the fault. The frozen group gates score detection, latency, false alarms and recovery. Reset exposure and divergence are reported separately.

| Plot | Ordinary GPS | Fixed RTK |
| --- | --- | --- |
| Innovations divided by gate | [Ordinary GPS](receiver-innovations.svg) | [RTK](rtk-innovations.svg) |
| Detection latency and misses | [Ordinary GPS](receiver-latency.svg) | [RTK](rtk-latency.svg) |
| Position error | [Ordinary GPS](receiver-position-error.svg) | [RTK](rtk-position-error.svg) |
| Velocity error | [Ordinary GPS](receiver-velocity-error.svg) | [RTK](rtk-velocity-error.svg) |
| Yaw error | [Ordinary GPS](receiver-yaw-error.svg) | [RTK](rtk-yaw-error.svg) |

The error plots extend to 111 s. The representative error traces use 0.5 s spacing and 0.1 s around the return. Peak and final scores use the full 10 Hz series. The innovation trace retains the plotted channel plus one sample per second of the other available channels. Residuals use m, m/s or radians. The transport traces keep expected GNSS slot times with blank sample and value fields for drops. Held packets retain their acquisition timestamp and are marked separately in the trace. Plots break where an innovation is absent. PX4's wire writer sends held packets at the original acquisition timestamp. The ROS bridge suppresses them. No fault labels enter the consumer event schema. [Innovations](innovations.csv), [errors](errors.csv), [GNSS slots](gnss-slots.csv), [summary](summary.json)

## Stored PX4 logs

The four stored logs include PX4's own innovations, aggregate estimator status test ratios and fault flags. Loss latency runs from the first logged no-fix packet to GNSS position or velocity aiding stopping. Commander failsafe can occur earlier. Recovery here is the logged return of both GNSS aiding flags. [Innovations](px4-innovations.csv), [test ratios](px4-test-ratios.csv), [fault flags](px4-fault-flags.csv), [sources and hashes](px4-archives.json)

| Archive | Aiding-loss latency (s) | Failsafe latency (s) | Outcome |
| --- | ---: | ---: | --- |
| Ordinary GPS outage | 5.668 | 3.608 | Aiding returned 2.572 s after the fix, 0.104 s before touchdown |
| Precision reference outage | 5.672 | 3.676 | Landed without recovery |

The ordinary GPS outage archive contains one 8 ms ULog dropout. Forty-six new PX4 cases remain blocked. On the pinned Linux host the receiver harness can take `--s04 documentation/validation/S04/protocol.json`. [Run list and status](px4-status.json)

## Verification and open work

The Windows event digest checks cover all six modes across three seed and entity pairs using events captured before fixture code changed. The legacy Linux test retains its separate digest. Fixture interaction, delivery behavior, the delayed horizon, Jacobians, and CSV and SVG gaps have dedicated tests.

| Check | Result |
| --- | --- |
| Revision 1 Rust workspace with autopilot | 529 passed, 12 ignored |
| Revision 2 estimator example | 5 passed |
| Revision 2 S04 Python | 8 passed |
| ROS bridge | 10 passed |
| Revision 1 stored engine regression | 9 passed, 3 skipped across 2 test files. All 15 golden cases matched. |

`npm.cmd run regression` built the locked offline release. The sandbox denied the bundled Vitest config write through the shared `node_modules` junction. The stored-engine checks passed with the S03 runner command and caches disabled.

ROADMAP should keep S04 open and list the frozen failures and blocked PX4 cases. DEVLOG should record the fixture replay, reference ESKF, and archived PX4 extraction. Known issues should retain the ordinary GPS seed 1234 wander failure, correlated-error overconfidence, resets onto faulty GNSS, and weak-fault detection and post-recovery errors. B02 is required for the hardware distribution work.
