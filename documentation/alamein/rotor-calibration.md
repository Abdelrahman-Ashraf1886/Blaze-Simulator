# P08 · Rotor speed, airflow and body-Z load

**Seven of thirteen flights met both limits with the causal history model.** The mean flight RMSE fell by 53.2%. Six individual flights missed at least one limit. This opt-in profile applies to the [NeuroBEM research quadrotor](https://rpg.ifi.uzh.ch/neuro_bem/Readme.html). The motor catalogue and flight presets are unchanged.

| Prediction | Passing flights | Mean flight RMSE | Mean signed bias | 95% bootstrap interval on mean RMSE |
| --- | ---: | ---: | ---: | ---: |
| [Original quadratic](evidence/P08/neurobem.json) | 3/13 | 0.20518 g | −0.06411 g | 0.13474–0.28168 g |
| [Airflow and shaft slew](evidence/P08/neurobem-force.json) | 6/13 | 0.11217 g | −0.04133 g | 0.07042–0.16481 g |
| [Airflow with rotor and rate history](evidence/P08/neurobem-history.json) | 7/13 | 0.09603 g | −0.04398 g | 0.06401–0.13526 g |

Both new models reuse the [quadratic protocol's](evidence/P08/neurobem-protocol.json) split and thresholds. Each flight must achieve RMSE ≤ 0.10 g and absolute bias ≤ 0.05 g. Bias means prediction minus observation. The summary uses g = 9.80665 m/s², equal flight weights and 10,000 whole-flight bootstrap draws with seed 8. Intervals are conditional on these fits and two dates. They omit instrument uncertainty.

## Where it still fails

| Evaluation segment | Causal RMSE (g) | Signed bias (g) | Samples beyond fitted ranges |
| --- | ---: | ---: | ---: |
| 18 Feb 16:53:35 / 2 | 0.12553 | −0.00123 | 25 |
| 23 Feb 14:21:48 / 3 | 0.11391 | −0.04827 | 50 |
| 23 Feb 17:27:24 / 2 | 0.28828 | −0.05875 | 876 |
| 23 Feb 19:45:06 / 2 | 0.13048 | −0.10682 | 16 |
| 23 Feb 22:26:25 / 2 | 0.08715 | −0.05629 | 496 |
| 23 Feb 22:54:17 / 1 | 0.14137 | −0.11147 | 1,634 |

The worst error was on a wide, fast figure eight according to the [flight list](https://download.ifi.uzh.ch/rpg/NeuroBEM/Flights.txt). The satellite and ellipse segments have the largest negative biases. All 215,829 evaluation rows were retained, including 3,263 outside at least one marginal calibration range. The guards cover shaft speed, body velocity, angular rate and mean shaft slew. Checking each variable independently cannot detect every unfamiliar combination. Transfer to faster manoeuvres, another vehicle or measured wind remains unverified.

## Calibration

The [fitter](../../scripts/alamein/benchmarks/neurobem_force.py) uses all 576,359 rows from 37 flights and 106 segments on 3 and 5 February 2021. It fits a linear combination of nonlinear features with zero intercept and a ridge of 0.0001 times each Gram diagonal. The standardized regularized condition numbers are about 13,098 and 16,886. Terms are correlated, so the coefficients should be used together.

- The 19-term profile uses four shaft rates in krad/s, front-left-up air-relative velocity in m/s, body rates in rad/s and the backward difference of mean shaft speed. Zero wind is assumed indoors. It includes quadratic and cubic thrust terms, shaft variance, longitudinal and lateral contributions, axial inflow, drag and angular-rate effects. The speed scale is the square root of airspeed squared plus 36 times mean squared shaft rate in krad/s. The factor 6 m/s per krad/s is a basis scale.
- The history profile refits those terms jointly with 14 additions. Roll and pitch mixtures depend on the specified motor order. Two exponential means track shaft speed, squared speed, shaft mixtures and roll and pitch rates through the preceding sample. Their update gains at 400 Hz are 2/5 and 2/61. Reset to the first measurement of each segment. The tuple named `HISTORY` gives the coefficient order.
- On 3 and 5 February respectively, training on the opposite date yielded pooled RMSE of 0.4944 and 0.4904 m/s² for the first profile and 0.4527 and 0.4524 m/s² with history. The 13 author-designated test segments on 18 and 23 February and their siblings were excluded from fitting. The original quadratic and first model results informed subsequent model development. Treat this as a retrospective comparison. Independent validation requires fresh flights.

Measured acceleration, position, future samples, flight identifiers and velocity differences never enter the predictor. The publisher already filtered the logged velocity and body rates. This conditional replay bypasses the controller, ESC, battery and command-to-speed dynamics. It cannot identify torque, resolve the published mass discrepancy or close field acceptance.

## Use in a custom simulation loop

The [engine](../../simulation-engine/engine-core/src/neurobem.rs) exposes `NeuroBem::calibrated()` and `RotorHistory::calibrated()`. Construct one per continuous flight. For a matching free-flight airframe, call `model.apply_body_z(&sim, omega, wind_world_mps, &mut loads)?` immediately before `sim.step(&loads)`. Supply shaft speeds in rad/s ordered back-right, front-right, back-left, front-left. Wind is a world-frame `math::Vec3`. The helper uses simulation mass, attitude, velocity, body rates and timestep. It replaces the through-centre axial component of `sim::BodyInput`, leaving transverse forces and torques to the caller. Avoid counting axial thrust or drag twice.

Out-of-range input returns an error without altering the loads or filter. Use the existing physical model for fallback and reset history before resuming. Startup from rest, damage and impact recovery require a separate model. Only the 400 Hz measured-input path was validated. Other timesteps preserve the filter time constants but need independent testing.

## Reproduction

Use the [published archive and test list](https://download.ifi.uzh.ch/rpg/NeuroBEM/) in the parent directory, Python 3.12, NumPy 2.3.5 and SciPy 1.17.0. The scorer verifies release hashes, refits using calibration data alone and verifies the frozen profile before reading test targets. For both fits each Rust prediction must match the NumPy reference to 10⁻⁸ m/s² and agree on range membership.

```sh
export OPENBLAS_NUM_THREADS=1
cargo build --locked --manifest-path simulation-engine/Cargo.toml -p engine-core --example p08_force
cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-core --lib neurobem::
python3 -B scripts/alamein/benchmarks/test_neurobem_force.py -v
python3 -B scripts/alamein/benchmarks/neurobem_force.py \
  --archive ../processed_data.zip --testset ../testset.txt \
  --binary simulation-engine/target/debug/examples/p08_force > ../neurobem-force.json
python3 -B scripts/alamein/benchmarks/neurobem_force.py --history \
  --archive ../processed_data.zip --testset ../testset.txt \
  --binary simulation-engine/target/debug/examples/p08_force > ../neurobem-history.json
```

For an intentional refit replace the `--binary` pair with `--write-profile` and rebuild the Rust example before replaying. BLAS implementations may differ in the last digits.
