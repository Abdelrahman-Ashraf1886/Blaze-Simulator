# P07 · Cold-start GPS-loss landing

**Scope** — Linux x86-64, the pinned ArduCopter 4.7.3 SITL executable, the Blaze P07 Quad X and a calm cold start. This opt-in profile leaves ordinary flights, the original acceptance cases, firmware and desktop defaults unchanged. It targets the [observed gyro ramp](evidence/P07/gyro-drift-control.json) that drove a roughly 10 m lateral error during an autonomous landing.

## Evidence

Both corrected landings passed. The offset at first contact fell from 10.08831 m in the single matched stock flight to an average of 0.14296 m across two corrected flights, a 98.583% reduction on this fixture.

| Flight in capture order | Touchdown offset | Horizontal speed at first restored fix | Mean true tilt during unassisted LAND |
| --- | ---: | ---: | ---: |
| Correction 1 | 0.12919 m | 0.02657 m/s | 0.01643° |
| Baseline | 10.08831 m | 1.41729 m/s | 0.66097° |
| Gyro compensation alone | 0.73429 m | 0.12616 m/s | 0.06157° |
| Correction 2 | 0.15673 m | 0.02746 m/s | 0.01659° |

All four trials lost the fix at 61.285 s, entered LAND at 69.025 s for EKF failsafe reason 6, and recovered the fix at 79.285 s, less than 0.4 s before touchdown. The comparison replayed 222,370 motor frames and checked 1,387 BAT samples. Corrected pre-arm gyro drift was below 0.001°/s/min on each axis. In the 96 s nominal square, 3D route RMSE was 0.13433 m. The largest of five hold RMSEs was 0.14402 m.

The engine at `8f428b9` produced these measurements. The [four-flight comparison](evidence/P07/thermal.json) uses new simulator processes and a frozen profile. Both corrected touchdowns must beat the baseline **individually** and lie within 0.50 m of launch. The limit is a regression target for this experiment. The [nominal square](evidence/P07/thermal-square.json) must separately pass all five original 0.50 m hold checks. Hashes identify the DataFlash logs, engine and traces used. Capture timing on a new host can change the results.

### Independent integration run

A [fresh warm-up and four flights](evidence/P07/thermal-repeat.json) with the multi-output board solver and landing changes compiled in reproduced the improvement. The unchanged control landed 10.08055 m from launch. Gyro compensation alone gave 0.76987 m. With the heading-only fusion setting the two flights landed 0.13640 m and 0.05612 m away, averaging **0.09626 m**. Replaying the recordings produced a byte-identical report. The [separate nominal square](evidence/P07/thermal-repeat-square.json) had 0.13588 m route RMSE and 0.14399 m worst hold RMSE with zero DataFlash drops. These values describe absolute horizontal distance at contact on a cold start. They do not establish an operational landing radius.

## What changed

1. A separate disarmed flight warms the simulated IMU. The fitter requires all 5,700 temperature and gyro records at 25 Hz from second 2 up to but excluding second 230. A previous capture lost three trailing records when DataFlash closed. Recording now runs three seconds longer to flush the log. The extra samples do not enter the fit. The checks reject missing records, motion, unhealthy sensors, disabled gyro drift and changes to the warm-up profile.
2. A per-axis cubic fit uses temperature relative to 35 °C and coefficients scaled by 10⁶ for ArduPilot's [native gyro compensation](https://github.com/ArduPilot/ardupilot/blob/d9c5097c/libraries/AP_InertialSensor/AP_InertialSensor_tempcal.cpp). The constant cancels against the 25 °C calibration reference. The fit uses no airborne data or pose. The thermal-only control retains the default magnetometer mode. Both corrected flights use heading-only fusion (`EK3_MAG_CAL=2`), selected in earlier exploratory simulations.
3. The [runner and scorer](../../scripts/alamein/benchmarks/arducopter_thermal.py) preserve `SIM_DRIFT_SPEED=0.05`, GPS degradation and autonomous EKF LAND. The evaluator compares recorded IMU, simulator, estimator and failsafe settings with the disarmed run. It checks landing and disarm, replays every motor command and verifies the simulated battery readings. No Vicon data, pilot LAND command, real hardware or position truth are used for navigation.
4. In an earlier comparison, the baseline saw an extra 200 ms without a fix. The paired runs now use 4× wall-clock speed to allow more host scheduling time for MAVLink. The sensor clock and command epochs are unchanged. All four flights must have 90 consecutive invalid GPS readings at 5 Hz and exactly 18 seconds from the first missing fix to recovery. An invalid run fails the comparison.

## Wind and a warm restart

[The runner](../../scripts/alamein/benchmarks/arducopter_conditions.py) repeats the 18 s outage in wind, after a warm restart and with a faster warm-up. The limits were committed before the scored flights. With no position source, wind carries a level vehicle, so the limit is 0.5 m plus ½ a t² for the drag of that wind over the landing.

| Condition | Corrected | Not corrected | Limit | Result |
| --- | ---: | ---: | ---: | --- |
| Cold start, calm | 0.163 m | 10.096 m | 0.50 m | Pass |
| Warm restart at 31 °C | 0.222 m | 10.091 m | 0.50 m | Pass |
| Temperature error, cold start | 0.121 m | 10.109 m | 0.50 m | Pass |
| Temperature error, warm restart | 0.241 m | 10.162 m | 0.50 m | Pass |
| Temperature error, warming twice as fast | 0.225 m | 20.084 m | 0.50 m | Pass |
| Cold start, wind 3 m/s | 2.850 m | 8.157 m | 3.63 m | Pass |
| Temperature error, warm restart, wind 3 m/s | 2.892 m | 8.204 m | 3.63 m | Pass |
| Cold start, wind 6 m/s | **9.729 m** | 7.955 m | 13.02 m | Pass, but no benefit |

- **Temperature error** rows replace ArduPilot's clock-driven ramp with the same size of error as a function of IMU temperature, as in a real gyro. The correction was fitted on a separate 230 s warm-up at the slower rate.
- **Wind defeats this method.** The correction removes the gyro part only. At 6 m/s the drone lands almost 10 m away, and the uncorrected flight was nearer because its two errors happened to oppose each other. Landing accurately in wind without GPS needs another position source, as in the [aided study](gps-aided.md).
- The nominal square with GPS passed every 0.5 m hold at 3 and 6 m/s. The worst hold was 0.145 m.
- The pinned executable could not be downloaded here. These flights use a build of the same commit, `d9c5097c`, named by its own hash in the [report](evidence/P07/conditions.json). Its calm pair repeats the recorded result above within 0.03 m.

| Before | After |
| --- | --- |
| [![Before](evidence/P07-round3-before.png)](evidence/P07-round3-before.png) | [![After](evidence/P07-round3-after.png)](evidence/P07-round3-after.png) |

## Limitations

[SITL gyro bias](https://github.com/ArduPilot/ardupilot/blob/d9c5097c/libraries/AP_InertialSensor/AP_InertialSensor_SITL.cpp) varies with time. Rising simulated temperature is a proxy for the first part of that drift cycle. The fit can break on a long flight, outside 25 to 35.5 °C, in changing magnetic fields or on a hardware IMU. Wind adds an error it cannot remove. This profile has no compass-fault qualification. Do not transfer these values to a real aircraft. The separate [aided-navigation study](gps-aided.md) uses a different estimator configuration.

## Reproduce

Build the desktop engine and use the [pinned firmware and Python dependencies](arducopter-square.md) plus NumPy. Keep TCP 5761 and UDP 9002 free on loopback. Use fresh directories and retain the exact engine binary for replay. Run from the repository root.

```sh
npm run engine:build
bench=scripts/alamein/benchmarks
python3 -B -m unittest discover -s "$bench" -p 'test_arducopter*'
python3 -B "$bench/arducopter_thermal.py" --copter ../arducopter --runs ../cold --out ../cold.json
python3 -B "$bench/arducopter_thermal.py" --runs ../cold --out ../rescore.json
cmp ../cold.json ../rescore.json
python3 -B "$bench/arducopter_square.py" --copter ../arducopter --runs ../nominal \
  --case square --imu-warmup ../cold/stationary-imu
python3 -B "$bench/arducopter_thermal.py" --runs ../cold --square ../nominal/square --out ../nominal.json
```
