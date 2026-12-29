# S03 AI-IO public-flight replay

**S03 remains open.** AI-IO adds evidence from a second aircraft dataset. It does not replace the 13 NeuroBEM flights, which are reported in the [S03 record](../README.md#the-13-neurobem-flights).

AI-IO v1.0 supplies 22 indoor bags across three UTC dates. The 19 August 2025 manual flights (low, medium and high, sequences 1 and 2) calibrate the models. The 21 August manual flights (sequences 3 and 4) form the six-flight hold-out. The two 19 August figure eights and the eight 20 August automatic flights are reported as separate low-speed extras. Another session inspected hold-out signal quality and explored the calibration flights before this protocol. The protocol records that prior access. [Release](https://github.com/SJTU-ViSYS-team/AI-IO/releases/tag/v1.0) · [Paper](https://arxiv.org/abs/2603.00597) · [Protocol](protocol.json)

## Run

Use the local archive and the unpacked directory that contains `datasets/`. The scorer checks the archive size and SHA-256 first. It verifies each bag and the three checked ground-truth files against the archive without extracting anything. The project repository is MIT. The data licence is unconfirmed. The evidence here contains aggregates, hashes and a thinned excerpt from one flight.

```powershell
$py = 'C:/Users/abood/Blaze-Simulator/scripts/aero-analyser/.venv/Scripts/python.exe'
$data = 'C:/Users/abood/Blaze-datasets/ai-io'
cargo build --offline --locked -j 4 --target-dir out/s03-ai-io-target --manifest-path simulation-engine/Cargo.toml -p engine-core --example s03_airflow
& $py -B scripts/alamein/benchmarks/s03_ai_io.py --archive "$data/AI-IO_dataset.tar.gz" --data "$data/data" --binary out/s03-ai-io-target/debug/examples/s03_airflow.exe
& $py -B -m unittest discover -s scripts/alamein/benchmarks -p 'test_s03*.py' -v
& $py -B -m unittest discover -s scripts/alamein/benchmarks -p 'test_neurobem*.py' -v
```

## Method

- Align on the first ESC item's header and the IMU and pose headers. Fit one ESC time offset on the six calibration flights. Use the IMU body +z accelerometer in m/s², including gravity. The residual includes sensor bias and the unknown IMU lever arm. Convert ESC RPM to rad/s with `2π/60`.
- Use world-frame odometry velocity and a body-to-world attitude quaternion. Invert that rotation to express velocity in forward-left-up body axes. The world speed norm estimates airspeed under a still-air assumption.
- Use a 400 Hz grid for the existing P08 basis and its 4- and 60-sample history spans. The native IMU and ESC run at about 98 Hz. Interpolation adds no independent information. The reduced history refit keeps 19 base terms and seven history terms. It uses P08's diagonal-scaled ridge of 0.0001 and omits seven history terms that depend on unknown motor order. The results apply to the reduced form. History recursions use past grid values. The interpolated inputs and the filtered diagnostic use future data.
- Require positive speed on all four rotors and altitude 0.30 m above the calibration ground level. Mask missing support and gaps longer than 50 ms in any of the three streams. Also mask airborne runs shorter than 100 rows. Apply the same fourth-order Butterworth filter with a 10 Hz single-pass cutoff to measurement and prediction within each scored run. Forward and backward passes make this zero-phase and noncausal. Publish unfiltered scores on those same rows, plus the body-z RMS removed by the filter.
- Score per-flight RMSE and signed bias as prediction minus measurement. The limits are 0.10 g RMSE and 0.05 g absolute bias. Count range excursions without dropping those rows. The 10,000-draw, seed-8 equal-flight bootstrap covers six hold-out flights from one day and one aircraft. It is conditional on this calibration fit.

## Data checks

All 22 bags had uncompressed MCAP chunks. The reader found 259,304 IMU messages, 259,295 ESC messages and 221,518 global odometry messages. All outer ESC headers had zero timestamps. The four RPM fields spanned 0 to 30,728 RPM across the recordings. All four voltage and current fields stayed at 1 V and 0 A. They provide no usable electrical measurements.

Across flights, the largest within-flight 95th percentile of nearest IMU-to-ESC header differences was 5.132 ms. For pose-to-IMU it was 0.195 µs. The reverse IMU-to-pose percentile reached 111.467 ms where pose was sparse. The longest pose gap was 0.765 s in `eight/spd_3` on 19 August. Bag log times gave pose-to-IMU 95th percentiles of 3.141–5.934 ms and a median log-to-header offset of up to 8,803.063 s. They were unsuitable for alignment. Calibration chose ESC lookup at grid time plus 2.5 ms.

The published `stamped_groundtruth_imu.txt` files contain resampled 100 Hz timestamps, position, xyzw attitude and linear velocity. The check uses the train, validation and test text files for `manual/high/seq_1`. There are 13,649 comparable rows out of 16,748 within the 50 ms support limit. In each split the position RMSE was below 0.90 µm, velocity RMSE below 1.14 µm/s and attitude RMSE below 0.000062°. Those files check pose decoding. The HDF5 files were unused.

World-frame twist agreed better with differentiated position in all 22 bags. The body-to-world quaternion gave the smaller gyro residual in all 22 bags. All three measured FLU accelerometer axes correlated positively with the pose-derived specific force on every flight. The six parked calibration medians for body +z were 9.762–9.783 m/s². Together these checks support positive-up specific force in m/s². RPM units come from the ESC message definition.

## Results

The engine and quadratic agree to a maximum of 7.11 × 10⁻¹⁵ m/s² across all scored rows. The fitted scale is 1.09792254 × 10⁻⁶ m. Both high-speed hold-out flights fail their RMSE limit. Both low-speed hold-out flights fail their absolute bias limit. The two medium-speed hold-out flights pass. Those decisions are the same with and without the 10 Hz filter.

| Hold-out model | Filtered pass | Unfiltered pass | Mean filtered RMSE (g), 95% interval | Mean unfiltered RMSE (g) |
| --- | ---: | ---: | ---: | ---: |
| Quadratic and plain engine | 2/6 | 2/6 | 0.1046 [0.0701, 0.1407] | 0.1077 |
| Reduced P08 history | 6/6 | 6/6 | 0.0298 [0.0230, 0.0368] | 0.0384 |
| Speed regression | Informational | Informational | 0.0545 [0.0353, 0.0742] | 0.0601 |

| Group | Flights | Used rows | Masked rows | Filtered mean quadratic RMSE (g) | Filtered mean quadratic bias (g) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 19 August manual calibration | 6 | 184,845 | 203,068 | 0.0878 | −0.0222 |
| 21 August manual hold-out | 6 | 389,885 | 8,242 | 0.1046 | −0.0253 |
| 19 August figure-eight extras | 2 | 47,418 | 309 | 0.0595 | −0.0568 |
| 20 August automatic extras | 8 | 215,868 | 7,109 | 0.0605 | −0.0579 |

Of the 8,242 masked hold-out rows, 363 lacked time support, 7,849 fell outside the airborne rule and 30 were in short runs. Another 1,846 scored hold-out rows exceeded at least one calibration range. Hold-out vibration was 0.0148–0.0313 g RMS. The speed regression reduced mean hold-out error, consistent with speed dependence. The per-flight speed bins show where errors persisted.

### Each hold-out flight

| 21 August flight | Quadratic RMSE (g) | Quadratic bias (g) | Result | Reduced history RMSE (g) |
| --- | ---: | ---: | --- | ---: |
| low 3 | 0.072 | -0.064 | fail | 0.019 |
| low 4 | 0.066 | -0.055 | fail | 0.020 |
| medium 3 | 0.067 | -0.038 | pass | 0.028 |
| medium 4 | 0.081 | -0.030 | pass | 0.030 |
| high 3 | 0.166 | +0.016 | fail | 0.041 |
| high 4 | 0.175 | +0.020 | fail | 0.041 |

### How firm this is

- **Lost pose data.** On 19 August the recorder lost much of the pose stream: 93 of 160 s in `low/seq_1`, 108 of 157 s in `low/seq_2` and 119 of 165 s in `medium/seq_2`, counting gaps over 50 ms. The mask removed 52% of the calibration rows, so the fit leans on `medium/seq_1` and the two high flights.
- **Second calculation.** Separate code with its own reader, a 100 Hz grid and no ESC offset gave a scale 0.5% higher. RMSE per flight agreed within 0.006 g. Bias moved by up to 0.007 g. `low/seq_4` then passes the bias limit by 0.0001 g. The other five results stay the same. The frozen protocol's result stands: 2 of 6.
- **History model.** It learned from the same aircraft two days earlier. Its 6 of 6 says nothing about another aircraft or about the engine.

## Scope

Plain engine replay uses the fitted thrust-to-mass scale in `Flight::replay_rotors`. The inert rig serves to execute the rotor code. Equality to the quadratic proves that the engine's plain thrust path implements the fitted law. This test does not check the engine's airflow effects. The extra speed regression fits squared speed magnitude and signed body-z velocity alongside squared rotor speeds. Its results describe speed dependence and are informational.

| Untested engine effect | Missing measurement or aircraft specification |
| --- | --- |
| Installed static thrust, shaft load and power | Aircraft mass, propeller identity, installed thrust and torque curves |
| Advance ratio, rotor drag, axial flow/descent and dynamic inflow | Propeller radius, blade coefficients, air density and air-relative inflow |
| Coaxial wake and neighbouring rotors | Rotor centres, spacing and axes in logged motor order, plus propeller radius and load coefficients |
| Ground, wall and ceiling effects | Registered room surfaces and distances from each hub, rotor radius and ambient air velocity |
| Wind layers, gusts and airframe drag | Wind field and airframe drag coefficients |
| Command-to-shaft, ESC and voltage effects | Calibrated per-motor commands, time-varying electrical telemetry, and motor/ESC and supply parameters. Measured shaft speed bypasses these models. |

[Per-flight scores and speed bins](scores.json) · [Score table](scores.csv) · [Thinned hold-out trace](holdout-example.svg)

All 14 S03 Python tests and all 19 NeuroBEM Python tests passed. Four existing S03 fixtures used a writable scratch directory because this worktree denied creation in the inherited Cargo target directory.
