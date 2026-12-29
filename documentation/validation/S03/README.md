# S03 · Propulsion and airflow

**Status: open.** The software screens and bench voltage comparison ran on Windows x64 on 2026-12-28. The 13 public NeuroBEM flights were replayed on 2026-12-29. The aircraft gates B01 and F02 remain open.

| Field | Value |
| --- | --- |
| Owner | not assigned |
| Reviewer | not assigned |
| Commit | `ac4cd02` plus the S03 changes in this worktree |
| Environment | Windows x64 build 26300, Rust 1.100.1, Python 3.14.5, Node 26.14.0 |
| Configuration | Stock Rapier. Workspace tests enable `engine-host/autopilot`. Measurements use the debug example, with Rust's monotonic clock. |
| Seeds | No random input in the numerical screens or voltage transfer. NeuroBEM uses the frozen 10,000 whole-flight draws with seed 8. |
| Inputs and thresholds | [Coefficient register](coefficients.json), [frozen S03 protocol](protocol.json), [P08 split and score](../../alamein/evidence/P08/neurobem-protocol.json) |

## Commands

Run from the worktree root. The Python tools use the standard library. Builds share Cargo output, so run them in sequence.

```sh
cargo test --workspace --locked --offline -j 4 --features engine-host/autopilot --manifest-path simulation-engine/Cargo.toml --no-fail-fast
cargo build --offline --locked -j 4 --manifest-path simulation-engine/Cargo.toml -p engine-core --examples
python -B scripts/validation/s03_coefficients.py
python -B scripts/alamein/benchmarks/test_s03.py -v
python -B scripts/validation/s03_airflow.py --out documentation/validation/S03/screen
python -B scripts/alamein/benchmarks/s03_voltage.py --out documentation/validation/S03/voltage
python -B scripts/alamein/benchmarks/s03_neurobem.py --archive processed_data.zip --testset testset.txt --out documentation/validation/S03/neurobem-real
npm run regression
cargo clippy --workspace --locked --offline -j 4 --features engine-host/autopilot --manifest-path simulation-engine/Cargo.toml --lib --bins --examples
```

## Operating ranges

The register marks quantities as measured, fitted or assumed from their cited source. A null value means the engine receives that coefficient from the caller. Installed-aircraft ranges and validation are unknown. The checker verifies constants, tables, model expressions and runtime input declarations against their referenced definitions.

In Rust, call `Flight::set_strict_ranges(true)` and use `Flight::try_step`. The error reports the effect, input value, interval, units and distance beyond the interval. The attempted tick is counted. The flight freezes at the prior tick and repeats the same error on later calls. `Flight::range_counts()` also works with strict mode off and gives one count per effect per tick, plus the worst observed departure. A run may encounter several effects on one tick. For a measured-shaft sample, `replay_rotors` uses the same physical rotor-load path.

The counter covers advance ratio, descent, dynamic inflow, close coaxial spacing, neighbour height, close ground/wall/ceiling, throttle and the fitted duty map, shear, Dryden and campus layers. Geometric ray reach and neighbour overlap determine where those effects apply. Open space does not trigger a range departure. Descent replaces the reverse-flow thrust fallback when configured and keeps static shaft torque. The ground law has no general crosswind limit, and the rotor drag coefficient has no measured speed envelope. Motor and voltage fit limits depend on the supplied data, and the engine's current propulsion payload does not carry those metadata. ESC slew is commanded behaviour and its setup bounds are checked when the ESC is configured.

## Ablation and screening

The analytical fixture uses the propulsion and blade values already in the engine tests. The comparison turns on one effect at a time. The wall, ground, ceiling, coupling and axial flow probes prescribe shaft speed and geometry. The voltage and ESC screens step the motor and rigid body. ESC delay is three ticks at 1 kHz and rounded up when the physical delay falls between ticks. Power is aerodynamic shaft load times angular speed. Electrical regeneration is a different quantity.

The 500 and 1,000 Hz traces were compared against matched 2,000 Hz samples. The preset limits are 2% maximum rate difference and 0.1% maximum jump across each tested boundary, normalized by the plain trace peak magnitude or one unit, whichever is larger. The sign screen requires nonnegative thrust and shaft power. Runtime covers the engine step or load replay and excludes process start, rig setup and output. Each matched-rate trace covers 0.5 s. The ceiling sweep begins at 0.2 R so the fixture clears the slab. The reported debug timings share a machine with other work and have no acceptance limit.

| Effect | Finding | Worst rate difference | Engine time at 1 kHz (µs/step) | Detail |
| --- | --- | ---: | ---: | --- |
| [Dynamic inflow](screen/dynamicInflow.svg) | pass | 0.072% | 10.88 | Peak thrust change 0.0495 N against static inflow |
| [Voltage dependence](screen/voltage.svg) | pass | 0.756% | 208.45 | Command-to-load screen. Bench errors below. |
| [ESC delay and slew](screen/esc.svg) | pass | 0.788% | 210.61 | Peak thrust difference 2.91 N |
| [Coaxial](screen/coaxial.svg) | pass | 0% | 5.19 | Developed wake reduced thrust by 1.36 N |
| [Neighbour load](screen/interaction.svg) | pass | 0% | 18.80 | Added 1.01 W at prescribed speed |
| [Descent](screen/descent.svg) | outside its valid range | 0% | 9.52 | Finite and continuous across `-2 v_h`. The hold starts below it. |
| [Crosswind and ground](screen/crosswind.svg) | outside its valid range | 0% | 11.41 | Through `2 v_h` at `0.88 R`. The engine misses the documented adverse regime above about `v_h` at that height. |
| [Advance ratio](screen/advanceRatio.svg) | fail | 0% | 17.35 | Negative thrust in the measured table above the zero crossing, positive shaft power. The engine holds the final row beyond J = 0.782. |
| [Ground](screen/ground.svg) | outside its valid range | 0% | 9.65 | Lower clearance held below `0.5 R` |
| [Wall](screen/wall.svg) | outside its valid range | 0% | 32.54 | Near hold at `1.2 R`. The 4R ray cutoff showed a 0.069% jump by this fixture's normalization. |
| [Ceiling](screen/ceiling.svg) | outside its valid range | 0% | 75.97 | Near hold at `0.25 R`. The 10R ray cutoff showed a 0.021% jump. |

[Results, range extents and runtime](screen/screen.json). Each plot has a companion CSV holding the time traces and operating points. No nonfinite loads or negative aerodynamic shaft power occurred. The advance-ratio result fails the positive-lift screen because the measured curve crosses zero between J = 0.636 and 0.661. Rotor drag remains without an installed coefficient. The analytic tests exercise the configured wind layer boundaries. Campus wind and airframe drag lack aircraft validation.

## Cost of the range counters

Release builds, the same Balanced hover through the engine protocol, strict mode off, runs alternating with main at `ac4cd02`. Replies matched in all 12 detailed-physics flights compared.

| Physics | Time against main | Runs |
| --- | ---: | ---: |
| Plain | 0.92 | 47 pairs |
| Detailed, 13-inch survey quad | 1.06, then 1.01 to 1.02 in a second session | 28 pairs, 20 rounds |
| Detailed, 15-inch endurance quad | 1.01 to 1.02 | 33 rounds |

In the second session main measured against itself gave 0.97, so differences under about 3% are noise. The detailed physics is between equal and 6% slower. The aim of 1% is not confirmed. A detailed 13-inch hover took about 0.45 s to compute.

## Different-voltage bench pair

The MN3110 and T-MOTOR12*4CF fits use the five 11.1 V points. The voltage path uses engine winding, effective duty and the steady rotor solution. Shaft torque is inferred from supplied current with the ideal ESC model. The 14.8 V points are used only for scoring.

| 14.8 V predictions | RMSE (N) | Largest signed error | Maximum absolute error |
| --- | ---: | ---: | ---: |
| Published quadratic at measured RPM | 0.943 | +33.23% | 33.23% |
| Current model at bench command and 14.8 V | 1.382 | +30.29% | 30.29% |
| Command model with supply held at 11.1 V | 3.148 | −24.15% | 37.64% |

Using measured RPM in the engine reproduces the published thrust errors because there is no direct voltage term in thrust at a fixed speed. Predicting RPM at 14.8 V improves the largest positive error by 2.94 percentage points while raising RMSE by 0.440 N. The 50% command gives the largest positive error in both cases. Four of five absolute errors increased with command-based prediction. [Paired points](voltage/voltage-transfer.csv), [plot](voltage/voltage-transfer.svg), [fit and source hash](voltage/voltage-transfer.json).

## The 13 NeuroBEM flights

**Replayed on 2026-12-29. The plain rotor model passes 3 of 13 flights.** The history baseline passes 7. A flight passes with RMSE up to 0.10 g and absolute bias up to 0.05 g.

| # | Segment | Top speed (m/s) | Plain RMSE (g) | Plain bias (g) | Plain | History RMSE (g) | History bias (g) | History | Plain samples out of range | History samples out of range |
| ---: | --- | ---: | ---: | ---: | --- | ---: | ---: | --- | ---: | ---: |
| 1 | `2021-02-18-13-44-23_seg_2` | 9.7 | 0.108 | -0.017 | fail | 0.029 | -0.000 | pass | 0 | 0 |
| 2 | `2021-02-18-16-53-35_seg_2` | 15.1 | 0.306 | -0.010 | fail | 0.126 | -0.001 | fail | 0 | 25 |
| 3 | `2021-02-18-17-03-20_seg_2` | 6.5 | 0.044 | -0.014 | pass | 0.029 | -0.022 | pass | 0 | 0 |
| 4 | `2021-02-18-17-19-08_seg_2` | 11.3 | 0.164 | -0.035 | fail | 0.069 | -0.028 | pass | 0 | 0 |
| 5 | `2021-02-18-17-26-00_seg_1` | 14.3 | 0.241 | -0.030 | fail | 0.085 | -0.015 | pass | 0 | 166 |
| 6 | `2021-02-18-18-08-45_seg_1` | 11.8 | 0.150 | -0.079 | fail | 0.050 | -0.032 | pass | 0 | 0 |
| 7 | `2021-02-23-10-48-03_seg_2` | 3.5 | 0.037 | -0.035 | pass | 0.051 | -0.050 | pass | 0 | 0 |
| 8 | `2021-02-23-11-41-38_seg_3` | 6.8 | 0.072 | -0.030 | pass | 0.049 | -0.043 | pass | 0 | 0 |
| 9 | `2021-02-23-14-21-48_seg_3` | 13.6 | 0.310 | -0.064 | fail | 0.114 | -0.048 | fail | 0 | 50 |
| 10 | `2021-02-23-17-27-24_seg_2` | 17.7 | 0.530 | -0.118 | fail | 0.288 | -0.059 | fail | 0 | 876 |
| 11 | `2021-02-23-19-45-06_seg_2` | 12.1 | 0.250 | -0.161 | fail | 0.130 | -0.107 | fail | 0 | 16 |
| 12 | `2021-02-23-22-26-25_seg_2` | 8.8 | 0.109 | -0.029 | fail | 0.087 | -0.056 | fail | 0 | 496 |
| 13 | `2021-02-23-22-54-17_seg_1` | 16.5 | 0.346 | -0.211 | fail | 0.141 | -0.111 | fail | 38 | 1,634 |

[Plot](neurobem-real/neurobem.svg), [per-flight errors and runtime](neurobem-real/neurobem.csv), [full results](neurobem-real/neurobem.json).

- Mean RMSE is 0.205 g for the plain model (95% interval 0.135 to 0.282) and 0.096 g for the history baseline (0.064 to 0.135). Mean bias is -0.064 g and -0.044 g. Both models give less thrust than measured on average.
- The engine's plain rotor path gives the same errors as the fitted quadratic on every flight. This confirms the engine calculation. It is not an improvement over that baseline.
- The plain model passes the three flights with top speeds up to 6.8 m/s and fails the ten from 8.8 m/s up. That pattern fits missing airflow effects but does not identify which one.
- Both stored P08 baseline scores were reproduced within the scorer's 1e-8 tolerance. A second run gave the same results apart from timing. A separate NumPy calculation gave the same plain-model errors to six decimals.
- No airflow effect was on in this replay. The next section compares them.

The [status record](neurobem-status.json) gives both release hashes. The scorer checks them before opening the archive, fits the physical thrust-to-mass scale on February 3 and 5 only, and keeps every row of the 13 pinned February 18 and 23 segments. It checks the existing quadratic and causal-history baseline scores, compares per-flight RMSE and signed bias in g, counts samples leaving the calibration or model range, reports predictor runtimes with their measurement scopes, and plots both errors. It uses the original 0.10 g RMSE and 0.05 g absolute bias limits and equal-flight bootstrap.

The measured inputs are the four shaft speeds, FLU velocity and body rates. They bypass the electrical and ESC dynamics. The normalized plain rotor model needs no choice between the two published aircraft masses. `--configuration` accepts a sourced JSON object with `source`, `mass_kg`, `air_density_kg_m3`, `hubs_body_m` in logged motor order and `aero` using engine `rotorAero` keys. When aerodynamic inputs are supplied the scorer tests them together and removes them one at a time. The flight archive alone leaves the installed blade coefficients, density and hub geometry unresolved. The authors' code supplies them. Surface ablations also require registered per-sample clearances. The scorer records unsupported and bypassed effects explicitly.

The synthetic tests replay a generated archive with known calibration and held-out forces, then check a known descent case with and without the effect. The tests also refuse a wrong hash. Synthetic results provide software coverage only.

### Airflow effects on the 13 flights

**Engine version.** Every score below with the descent effect on, here and in the forward-flight section, is for an engine before commit `91fc05c`, which changed that effect. The scores stay valid for the engines they name and do not describe later ones. The 13 flights have not been scored again.

**With all three applicable effects on and the thrust scale refitted, 5 of 13 flights pass instead of 3.** The history baseline still passes more (7). Settings are in [neurobem-aero.json](neurobem-aero.json). They come from the authors' released code and were written down before any airflow result on the test flights was seen. The plain result on those flights was already known.

| Effects on | Passing, plain scale | Passing, refitted scale | Mean RMSE (g) | Mean bias (g) | Samples outside an effect's range |
| --- | ---: | ---: | ---: | ---: | ---: |
| plain | 3 of 13 | 3 of 13 | 0.205 | -0.064 | 0 |
| all | 2 of 13 | 5 of 13 | 0.148 | -0.065 | 242 |
| advance ratio only | 2 of 13 | 5 of 13 | 0.168 | -0.073 | 95,008 |
| dynamic inflow only | 3 of 13 | 3 of 13 | 0.204 | -0.064 | 95,008 |
| descent only | 3 of 13 | 3 of 13 | 0.184 | -0.056 | 261 |
| all minus advance ratio | 3 of 13 | 3 of 13 | 0.183 | -0.056 | 260 |
| all minus dynamic inflow | 2 of 13 | 5 of 13 | 0.148 | -0.066 | 242 |
| all minus descent | 2 of 13 | 5 of 13 | 0.168 | -0.073 | 95,008 |
| authors' BEM+NN | n/a | 13 of 13 | 0.049 | -0.011 | 0 |

RMSE, bias and range counts use the refitted scale where there is one. Refitting uses the February 3 and 5 calibration flights only. The test flights contain 215,829 samples. With the descent effect off, the engine counts reverse axial flow as out of range, which explains the 95,008. [Plot](neurobem-aero/aero.svg), [per-flight errors](neurobem-aero/aero.csv), [full results](neurobem-aero/aero.json).

- Without refitting, all effects together pass only 2 flights. The plain scale already contains part of the average airflow loss, so adding the effects counts it twice. An aircraft whose thrust figure was fitted in flight would have the same problem.
- Advance ratio gives the two extra passes. Descent lowers the mean error but adds no pass. Dynamic inflow changes almost nothing here.
- Bias improves in no combination except descent, and it gets worse on the fastest flights.
- On the calibration flights, with all effects on, the measured force exceeds the model by 0.020 g at 6 to 9 m/s sideways, 0.064 g at 9 to 12 and 0.109 g above 12. At low speed the model is 0.041 g too high. The engine used for this table had no term for extra thrust from sideways airflow (translational lift), which is a likely cause. The next section tests one.
- The authors' published model combines blade-element physics with a trained network and passes all 13. It is a reference for what the data allows. It is not an engine result.
- Changing the uncertain inputs does not change the conclusion: lift slope 7.43 or 8.96, pitch ratio 0.47 or 0.70 and mass 0.772 kg each pass 4 or 5 flights with mean RMSE from 0.148 to 0.153 g.
- A separate calculation of the advance-ratio effect matched the engine on every test sample to 1e-13 m/s².

The advance-ratio curve belongs to an APC 10x4.7 and is scaled to this propeller by pitch, so that part is an estimate. Neighbouring rotors change only shaft power in the engine, so that effect was left out. Ground, wall and ceiling need clearances that were not recorded. Rotor drag acts sideways and is not scored here.

```sh
python -B scripts/alamein/benchmarks/s03_neurobem_aero.py --archive processed_data.zip --testset testset.txt --predictions predictions.tar.xz --out documentation/validation/S03/neurobem-aero
python -B scripts/alamein/benchmarks/test_s03_neurobem_aero.py
```

Both commands need NumPy. `--predictions` is optional.

### Forward-flight lift on the 13 flights

**Follow-up run on 2026-12-29. With forward-flight lift, 3 of 13 flights pass instead of 5. Mean RMSE falls from 0.148 g to 0.138 g.** So the lift reduces the average error and does not improve the pass count. The scale is refitted on the calibration flights in both cases, as agreed before scoring.

The engine is commit `efd6556` on `claude/forward-flight-lift`, which includes the fade of the rear-rotor wake loss in descents. The earlier sections used an engine without this effect. The wake length comes from NASA data. The form of the fade was chosen on the February 3 and 5 calibration flights. The 13 flights had already been scored without the lift, and nothing was changed after this score.

| # | Segment | Top speed (m/s) | Without RMSE (g) | Without bias (g) | Without | With RMSE (g) | With bias (g) | With |
| ---: | --- | ---: | ---: | ---: | --- | ---: | ---: | --- |
| 1 | `2021-02-18-13-44-23_seg_2` | 9.7 | 0.092 | -0.015 | pass | 0.075 | -0.017 | pass |
| 2 | `2021-02-18-16-53-35_seg_2` | 15.1 | 0.175 | +0.001 | fail | 0.173 | -0.030 | fail |
| 3 | `2021-02-18-17-03-20_seg_2` | 6.5 | 0.041 | +0.006 | pass | 0.049 | -0.030 | pass |
| 4 | `2021-02-18-17-19-08_seg_2` | 11.3 | 0.118 | -0.033 | fail | 0.101 | -0.034 | fail |
| 5 | `2021-02-18-17-26-00_seg_1` | 14.3 | 0.158 | -0.040 | fail | 0.143 | -0.035 | fail |
| 6 | `2021-02-18-18-08-45_seg_1` | 11.8 | 0.148 | -0.077 | fail | 0.118 | -0.054 | fail |
| 7 | `2021-02-23-10-48-03_seg_2` | 3.5 | 0.015 | -0.007 | pass | 0.053 | -0.051 | fail |
| 8 | `2021-02-23-11-41-38_seg_3` | 6.8 | 0.053 | -0.014 | pass | 0.066 | -0.040 | pass |
| 9 | `2021-02-23-14-21-48_seg_3` | 13.6 | 0.162 | -0.075 | fail | 0.162 | -0.076 | fail |
| 10 | `2021-02-23-17-27-24_seg_2` | 17.7 | 0.270 | -0.156 | fail | 0.261 | -0.133 | fail |
| 11 | `2021-02-23-19-45-06_seg_2` | 12.1 | 0.229 | -0.161 | fail | 0.209 | -0.139 | fail |
| 12 | `2021-02-23-22-26-25_seg_2` | 8.8 | 0.096 | -0.007 | pass | 0.122 | -0.054 | fail |
| 13 | `2021-02-23-22-54-17_seg_1` | 16.5 | 0.364 | -0.271 | fail | 0.260 | -0.172 | fail |

[Plot](neurobem-forward/aero.svg), [per-flight errors](neurobem-forward/aero.csv), [full results](neurobem-forward/aero.json).

- RMSE falls on 8 of 13 flights. The fastest ones still fail with the lift on.
- Two flights that passed now fail. Flight 7 misses the 0.05 g bias limit by 0.001 g. Flight 12 misses the RMSE and bias limits.
- Mean bias stays about the same, -0.065 g without and -0.067 g with. The refit lowers the thrust scale by 5.6%, which leaves low-speed thrust too small.
- With the plain model's scale and no refit, the lift passes 5 of 13 with mean RMSE 0.121 g and bias -0.029 g, against 2 of 13 without the lift. The refitted scale was the agreed comparison, so this is reported and not used as the result.
- The history baseline still passes more flights (7) with lower mean RMSE (0.096 g).
- An engine built separately from the same commit gave the same results to rounding. The rows without the lift match the earlier run exactly.

```sh
python -B scripts/alamein/benchmarks/s03_neurobem_aero.py --archive processed_data.zip --testset testset.txt --predictions predictions.tar.xz --forward-flight --binary <s03_airflow built from efd6556> --out documentation/validation/S03/neurobem-forward
```

## AI-IO public-flight replay

The [AI-IO evidence](ai-io/README.md) adds six day-held-out manual flights with a separate six-flight calibration set and ten low-speed extras. The engine's plain rotor path reproduces the fitted quadratic. Airflow effects remain untested by this replay. It does not replace the 13 NeuroBEM flights above.

## Verification and open issues

| Suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Rust workspace, including doc tests | 523 | 0 | 12 |
| New S03 Python tests | 7 | 0 | 0 |
| Existing P08 static and quadratic Python tests | 9 | 0 | 0 |
| Regression against the release engine | 9 | 0 | 3 |

The register checker verified 116 entries. All 15 cases in the current engine's golden fixture matched exactly. Both stored golden files and the lockfiles match the checkout.

On this worktree PowerShell refused `npm.ps1`. `npm.cmd run regression` built the locked offline release and reached Vitest. The sandbox blocked Vitest writing its bundled config through the shared `node_modules` junction. The same regression config passed with the in-memory loader and caches disabled.

```powershell
$s03_test_tmp = (Resolve-Path simulation-engine/target).Path
$env:TMP = $s03_test_tmp
$env:TEMP = $s03_test_tmp
node node_modules/vitest/vitest.mjs run --config tests/regression/vitest.config.mts --configLoader runner --no-cache --no-fsModuleCache
```

- Clippy's default approximate-constant lint rejects the existing measured APC sample J = 0.318. With `-A clippy::approx_constant` the check completed with warnings. The published value is preserved.
- The app currently enables the advance-ratio, dynamic inflow, descent, coaxial, wall, ceiling and neighbour effects on supported builds by owner request. The S03 roadmap says to keep them opt-in until B01 and F02 pass. That conflict remains open.
- Measurements of the project's aircraft, installed coefficient transfer and an independent review are pending.
