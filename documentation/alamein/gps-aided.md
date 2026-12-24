# P07 GPS interruption with simulated external navigation

The [recorded diagnostic](evidence/P07/aided.json) used real ArduCopter 4.7.3 SITL software on the simulated Blaze Quad X. The original [GPS-only failure trial](arducopter-square.md) still requires an autonomous EKF failsafe landing. Its roughly 10 m drift remains relevant whenever independent aiding is absent.

Here the simulated GPS receiver starts with a fix. The harness uses the original seven degradation, interruption and restoration commands. It separately monitors live MAVLink `GPS_RAW_INT` from system 1, component 1. The first post-takeoff drop below 3D after a valid fix triggers one `MAV_CMD_SET_EKF_SOURCE_SET` request for bank 2. No target trajectory or simulator position enters that decision. The second bank selects simulated Vicon for horizontal position and three-axis velocity. Barometric height and magnetic heading stay selected. ArduCopter stays on bank 2 after GPS reacquisition.

| Observed event | Seconds since startup |
| --- | ---: |
| First DataFlash GPS loss of fix | 61.289 |
| Latest 50 Hz attitude timestamp at request and acknowledgement | 61.297 |
| First logged secondary bank | 61.329 |
| First recovered GPS fix | 79.289 |
| Requested LAND after completing the full square | 146.025 |
| Inferred touchdown | 152.605 |
| Normal disarm | 154.317 |

The [XKFS source-set index](https://ardupilot.org/copter/docs/logmessages.html#xkfs) went from 0 to 1. The switch time is bounded by the logger's cadence. A successful command acknowledgement alone cannot demonstrate the switch. There were 90 no-fix GPS records. After handover and before recovery, the log contained 458 usable position messages and 458 usable velocity messages with a maximum gap of 124 ms in each stream. The default gyro drift setting remained 0.05 degrees per second per minute. The 875 pre-arm IMU samples confirm a comparable slope on each axis.

The 96 s route had 0.12257 m 3D RMSE. The worst of the five hold windows was 0.11217 m against the original 0.50 m limit. During the outage, 3D RMSE was 0.08210 m and maximum horizontal distance from the moving reference was 0.11550 m. The vehicle stayed in GUIDED until the final landing command. Replay matched 82,596 frames and the electrical check compared 1,075 battery samples. The final touchdown belongs to a different mission and landing policy from the GPS-only failsafe. Its offset cannot measure an improvement in failsafe landing accuracy.

This diagnostic is confined to a local Linux test with a known-good simulated secondary stream. The ground test harness makes the decision. The app and production firmware do not acquire an automatic fallback policy from this test. Physical receivers, external tracking accuracy, stale or degraded secondary data, loss of both sources and switch-back behavior remain unverified.

## Reproduction

Use the same pinned binary and installed dependencies as [the P07 harness](arducopter-square.md). Use a fresh run folder. Leave UDP 9002 and TCP 5761 free.

```sh
bench=scripts/alamein/benchmarks
python3 -B "$bench/test_arducopter_aided.py" -v
python3 -B "$bench/arducopter_aided.py" --copter ../arducopter --runs ../aided-flight --out ../aided.json
python3 -B "$bench/arducopter_aided.py" --runs ../aided-flight --out ../aided-replay.json
cmp ../aided.json ../aided-replay.json
```

Archive the run folder with the report. A fresh capture can differ slightly. Replay of a saved run requires the matching engine digest.

## Independent repetition

A [second capture](evidence/P07/aided-repeat.json) on the same firmware and engine supplied 456 usable position samples and 456 velocity samples during the 18 s outage. The bank change appeared at 61.429 s. The outage RMSE was 0.08536 m and the maximum horizontal error was 0.11615 m. All five holds met the square test limit. Replaying 82,592 frames reproduced the complete second report byte for byte. The 5,200 mAh profiles matched. The firmware charge difference was 0.00801% against the 10 Hz comparison and 1.02163% against 500 Hz. This test continues the square under external navigation. The default GPS-only run enters LAND, so comparing the two touchdown distances would conflate different flight commands.

## Landing in wind after GPS is lost for good

A GPS-only vehicle cannot feel that the wind carries it, so its emergency landing drifts by metres. This trial repeats that loss and never restores GPS. The harness asks for source set 2 when the live fix drops below 3D, flies on to the first corner and requests LAND. The [limits](../../scripts/alamein/benchmarks/arducopter_aided_landing.py) were committed before the first flight: 0.5 m at touchdown in every wind, 0.5 m during the outage, one second to switch, no EKF failsafe.

| Wind m/s | GPS only, touchdown error m | With external position, touchdown error m | Largest outage error m | LAND to contact s |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 0.12 (with the cold-start correction) | 0.007 | 0.119 | 6.62 |
| 3 | 2.85 | 0.007 | 0.119 | 6.62 |
| 6 | 9.73 | 0.007 | 0.120 | 6.62 |

All three passed, and a second set on an earlier engine build gave the same values within 1 mm. The mean lean at 6 m/s was 1.28° more than in calm air, which matches the drag of the simulated body, so the wind did act. [Report](evidence/P07/aided-landing.json) · [6 m/s DataFlash log](evidence/P07/aided-landing-wind6.BIN.xz).

**What this does not show.** The external sensor is the simulator's own tracker with 2.5 cm of white noise. Visual odometry from a stereo camera also drifts and can lose tracking, which is not modelled. The harness makes the switch: a real vehicle needs a switch rule in its companion computer or a mission setup that does the same. No hardware was used.

```sh
BLAZE_COPTER_SHA256=$(sha256sum ../arducopter | cut -d' ' -f1) \
python3 -B scripts/alamein/benchmarks/arducopter_aided_landing.py --copter ../arducopter --runs ../aided-landing --out ../aided-landing.json
```
