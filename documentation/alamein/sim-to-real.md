# P08 · What the flight data supports

**Field qualification is open · غير متحقق ميدانيًا.** The quadratic speed-to-force baseline met both provisional limits on 3 of 13 flights. The [optional airflow and rotor history fit](rotor-calibration.md) passed 7 of 13 with measured shaft speeds, velocity and angular rates. A separate motor table showed up to 33.23% error at a different voltage. Keep the simulator defaults unchanged. A short software replay cannot establish the accuracy of a specific aircraft.

[Phase plan](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/ad35d57eecd8be1f91b923d670dafafc668dc1a3/documentation/alamein/Blaze_Alamein_Final_Plan.md#p08) · [Flight results](evidence/P08/neurobem.json) · [Raw telemetry](evidence/P08/neurobem-raw.json) · [Static bench](evidence/P08/static.json) · [Open loop](evidence/P08/sensitivity.json) · [Closed loop](evidence/P08/closed-loop.json)

## Acceptance ledger

The [P08 PCB and power distribution extension](board-power.md) adds a separate design review. T08.6 and T08.7 have digital checks. T08.8 still requires measured voltage, current and loss on the same physical board. Include the actual copper stack and calibrated uncertainty in each independent session.

| ID | Evidence obtained | What still prevents a field verdict |
| --- | --- | --- |
| T08.1 · hover ≤5% | 19 near-hover windows in two measured sessions. The comparison tool integrates normalized command over a fixed interval. | No Blaze counterpart at matched weight, voltage, controller and ESC mapping. |
| T08.2 · rise ≤10% | Ten manufacturer thrust points and a tested 10–90% interpolator. | No independent stand sessions, saturation boundary or measured transient on the chosen aircraft. |
| T08.3 · each rate NRMSE ≤10% | Six simulated rate steps and a scorer for overshoot, settling and yaw drift. | Need real and simulated responses with the same setpoints, controller build and gains. |
| T08.4 · charge ≤10% | [13 of 13 complete evaluation logs](external-power.md) met the charge target with the Rust electrical replay. Mean absolute error 2.976%. | Current calibration and pack state unknown. A different aircraft needs a new comparison. |
| T08.5 · mission limit fixed in advance | Independent Vicon data exists. The tool distinguishes an EKF comparison and reports peak times. | Need an unseen payload or wind condition, calibrated external reference, surveyed sensor offset, initial state, matched simulation and uncertainty across repeated flights. |

## Measured aircraft and independent split

The reference is the indoor quadrotor from Bauersfeld et al., [NeuroBEM, RSS 2021, §IV](https://rpg.ifi.uzh.ch/docs/RSS21_Bauersfeld.pdf). It uses an Armattan Chameleon 6-inch frame, XRotor 2306 motors, 5-inch three-blade props, a four-in-one ESC and Betaflight. The paper reports 752 g while the [dataset notes](https://rpg.ifi.uzh.ch/neuro_bem/Readme.html) report 772 g. Neither mass was silently selected. Battery model, per-flight payload, wind, measured centre of gravity, mount offsets and complete geometry remain unverified. This airframe is separate from the 1 kg P00 fixture and the MN3110 bench pair.

The [protocol](evidence/P08/neurobem-protocol.json) was set before reading the held-out measurements. For 37 flights on 3 and 5 February 2021, all 106 processed segments contributed 576,359 samples to a least-squares fit through zero. The response is body +Z specific force in front-left-up coordinates. The predictor is the sum of the four squared measured shaft speeds in rad/s. A gravity and rotating-frame cross-check on the first calibration segment gave 0.03368 m/s² RMSE. The fitted ratio kT/m was 1.9460173 × 10⁻⁶. Using observed speeds bypasses the motor, ESC, battery and controller.

Evaluation used the [13 author-designated segments](https://download.ifi.uzh.ch/rpg/NeuroBEM/testset.txt), each from a different flight on 18 or 23 February. No sibling segments went into the fit. All 215,829 held-out samples were kept. The maximum in-segment spacing was 2.5 ms. The test range was 2,709–26,241 rpm and 0.234–46.702 m/s². The fastest points exceed the calibration maximum of 25,417 rpm.

| Diagnostic | Equal-flight mean | 95% bootstrap interval | Provisional limit per flight |
| --- | ---: | ---: | ---: |
| Body Z RMSE | 0.20518 g | 0.13474 to 0.28168 g | ≤0.10 g |
| Signed bias, prediction minus observation | −0.06411 g | −0.09971 to −0.03461 g | magnitude ≤0.05 g |

Ten flights missed one or both limits. The worst RMSE was 0.53041 g on `2021-02-23-17-27-24_seg_2`. Intervals use 10,000 resamples of whole flights with seed 8 and are conditional on these two dates and the fitted parameter. They exclude instrument calibration uncertainty. These diagnostics measure one simplified law, with no inference about complete flight accuracy.

### Raw flight audit

[Two Blackbox and ROS bag pairs](evidence/P08/neurobem-raw.json) confirm a RADIX controller running Betaflight 4.2.0, DShot600, and the recorded PID settings. The script checks input digests and uses raw centivolts and centiamps to avoid a tenfold voltage scaling error with the named decoder. Timestamp spacing is measured on logged frames. The header specifies a P interval of three. The time map uses the first and last positive collective commands once for the whole session. Transport latency contributes to the apparent clock ratio.

| Flight | Near-hover windows of 1 s | Mean normalized motor code | Mean V / A in windows | Whole log mAh / Wh | Apparent drift | Max BFL / Vicon gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 03 Feb 13:43:38 | 14 | 0.239205 | 16.196 / 9.183 | 146.044 / 2.351 | 4,673 ppm | 1.556 / 4.036 ms |
| 23 Feb 17:27:24 | 5 | 0.227570 | 16.263 / 8.180 | 236.536 / 3.499 | 4,992 ppm | 1.563 / 4.575 ms |

Vicon selected windows above 0.8 m with speed under 0.25 m/s, angular speed under 0.20 rad/s and tilt up to 10°. Shifting the whole map by ±50 ms changed any window's mean code by at most 0.002002. The DShot endpoints are 158 and 2047. Converting code to physical duty requires an ESC calibration. These observations do not identify a voltage-matched duty curve. No raw data is redistributed.

## Independent motion consistency check

The [consistency report](evidence/P08/neurobem-consistency.json) compares the recorded body-Z acceleration to a central difference of body-Z velocity, including the rotational and gravity terms. It uses each interior sample and the release timestamps. The first calibration segment gives 0.033681 m/s² RMS disagreement. Across the thirteen evaluation segments the range is 0.075620–3.282658 m/s². The highest disagreement occurs in the same figure eight as the largest motor-model error. Differentiation, filtering and timing differences may contribute. This check cannot identify the cause or give a lower bound on model error. No sample was dropped from the motor evaluation and the diagnostic never feeds a prediction.

## Bench and simulation controls

- **Static transfer.** MN3110 KV700 and T-MOTOR12*4CF, one manufacturer table. Fit five points at 11.1 V and evaluate all five at 14.8 V. The 14.8 V RMSE was 0.942695 N and the largest error was +33.23% at 4,800 rpm, inside the fit range. Three points exceeded the fitted speed range. Session IDs and uncertainty are absent. The last sample is 100% command, with no proof of physical saturation.
- **Open loop.** The [Rust example](../../simulation-engine/engine-core/examples/p08_replay.rs) uses Flight, Rapier in free space, and the P03 armed ESC at 1 kHz. Start level and stationary at 1.225 kg/m³ with no ground or wind. Idle is 6%, delay 3 ticks, slew +20/−35 per second. Replay of the same 1,000 commands was identical, including after CSV reimport. A low command still requests armed idle. Do not use disarm or in-flight restarts as initial conditions.
- **Sensitivity A08.6.** For that one-second pulse sequence, change one parameter at a time. Average the low/high 3D position RMSE against nominal. The top three were mass (±5%, 100.33 mm), thrust coefficient (±5%, 99.93 mm) and lumped inertia (±5%, 5.26 mm). ESC delay (±1 ms) gave 4.79 mm. The ranking depends on the output, perturbation sizes and window. Body-rate errors are also in the evidence.
- **Wider sensitivity.** The [second study](../../scripts/alamein/benchmarks/p08_maneuvers.py) flies the ready-made survey quad closed loop with the default detailed physics and thirteen parameters ([table](evidence/P08/P08-manoeuvres.csv)). The changes are assumed bench uncertainties. Largest effect on motion: a 3 m climb depends on motor kV, thrust coefficient and mass; a ±20° roll doublet on ESC slew, inertia and winding resistance; a yaw step on torque coefficient, rotor inertia and body inertia. Battery charge depends on torque coefficient, thrust coefficient and mass in all three. Halving every change keeps the top three for climb and yaw. In roll five parameters lie within 11.3 to 16.1 mrad/s, so their order is not settled. Measure thrust, torque and kV first, then ESC timing.
- **Closed loop.** The desktop engine used its own controller and identical gains for nominal and +5% inertia. Separate roll, pitch and yaw commands stepped to 10°/s at 0.2 s. NRMSE against nominal over 1.2 s was 0.193%, 0.193% and 1.002%. Settling time uses the window origin and a ±2% band about the nominal final decile. No real Betaflight loop was reproduced here.

## Reproduction

Use Python 3.12 with NumPy, Node and Rust at the repository root. Warm the locked Cargo cache with the desktop build. Use fresh output directories. The optional flight diagnostic expects [processed_data.zip](https://download.ifi.uzh.ch/rpg/NeuroBEM/processed_data.zip) and [testset.txt](https://download.ifi.uzh.ch/rpg/NeuroBEM/testset.txt) in the parent directory. The [raw audit](../../scripts/alamein/benchmarks/neurobem_raw.py) lists the four exact raw inputs, decoder revision and optional dependencies.

```sh
npm run engine:build
bench=scripts/alamein/benchmarks
(cd "$bench" && python3 -B -m unittest test_phase8 test_neurobem test_p08_static test_p08_metrics test_p08_replay)
python3 -B "$bench/p08_static.py" --out ../static.json
python3 -B "$bench/p08_replay.py" --out ../pulse
python3 -B "$bench/p08_replay.py" --commands ../pulse/commands.csv --vehicle scripts/release/fixtures/self-check.json --out ../repeat
cmp ../pulse/replay.csv ../repeat/replay.csv
python3 -B "$bench/p08_closed_loop.py" --out ../closed
python3 -B "$bench/neurobem_consistency.py" --archive ../processed_data.zip --testset ../testset.txt > ../consistency.json
python3 -B "$bench/neurobem.py" --archive ../processed_data.zip --testset ../testset.txt --out ../flight.json
```

A custom replay requires contiguous `time_ms,m1,m2,m3,m4` from tick zero in vehicle order, normalized values in [0,1] and at most 10,000 rows. Use a matching JSON `vehicleLoad`. State is logged after each 1 ms interval. The example runs the stock locked solver without contacts. The separate desktop step test uses the desktop solver.

## Compare a new pair of logs

Record configuration, payload, atmosphere, initial conditions, measurement uncertainty and the calibration/validation split before opening a held-out log. Keep each flight or bench session entirely on one side. Commit the plan and its SHA-256 beforehand. A matching digest detects a changed plan but cannot establish when it was created or verify the identity of a session. Example for power, with illustrative event times only:

```json
{
  "test": "power", "vehicle": "serial and configuration revision",
  "firmware": "build and parameter digest", "conditions": "payload, wind, pack state and start pose",
  "uncertainty": "meter accuracy and synchronization budget",
  "calibration_sessions": ["bench-a"], "validation_session": "bench-b",
  "event": "first and last common trigger", "clock_pairs_s": [[10, 0], [11.0001, 1]],
  "reference_frame": "ENU/FLU", "max_gap_s": 0.01, "window_s": [0, 1]
}
```

Run `python3 -B scripts/alamein/benchmarks/phase8.py PLAN.json REGISTERED_SHA256 real.csv blaze.csv NEW_DIRECTORY`. Each CSV has one strictly increasing `time_s` or `time_ms` column. Pairs are [reference seconds, simulation seconds]. The events must bracket the scoring window in simulation seconds. The tool converts NED/FRD reference vectors and heading to ENU/FLU, unwraps angles, interpolates without per-channel shifts and rejects large gaps. Integrals preserve both clocks' interior samples. Other errors are equally weighted on the reference grid. The report stores inputs' digests and the aligned signals, including voltage. Exit 1 means a scored limit failed. Exit 2 indicates invalid inputs. A diagnostic with no limit can exit 0.

| Test | Required fields and declarations |
| --- | --- |
| hover | `command` in [0,1]. Require `matched_load_voltage` and `matched_controls` true for a preregistered stable window. |
| motor | `rpm` during one upward step with steady outer deciles. Static points are separate. |
| rates | `roll_radps,pitch_radps,yaw_radps,heading_rad`. Require `matched_controls` true. All reference axes must vary. The final decile must be steady for step diagnostics. |
| power | `current_a,voltage_v`, discharge positive. Integration covers the fixed duration. |
| replay | `rpm1` through `rpm4`, the three body rates and both power columns. Reorder motors before import. |
| trajectory | `x_m,y_m,z_m,vx_mps,vy_mps,vz_mps,heading_rad`. Require `matched_controls` true and `reference_point` set to `centre_of_mass` after external lever-arm correction. Specify `position_limit_m` for 3D RMSE. For `position_source` use `independent` with positive `accuracy_m`, or `ekf` for agreement only. |

A per-window threshold supplies one observation. Repeat across independent sessions before estimating uncertainty or claiming mission performance.
