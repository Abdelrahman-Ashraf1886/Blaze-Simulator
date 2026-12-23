# P08 · Command to shaft speed

The [raw replay](evidence/P08/neurobem-dshot.json) tests a specific question. Given an armed four-motor DShot command stream and logged terminal voltage, how accurately can Blaze reproduce the speeds reported by the ESCs? This compares the [NeuroBEM](https://rpg.ifi.uzh.ch/neuro_bem/Readme.html) aircraft alone. The [body-Z comparison](rotor-calibration.md) and [battery replay](external-power.md) are separate experiments.

## Results

**The lagged fit reduced shaft-speed RMSE on all 13 evaluation flights.** The average normalized RMSE fell from 5.072% to 3.306%. The signed bias rose slightly. Two runs of the full comparison produced identical JSON on Linux.

| Command model | Mean RMSE (rad/s) | Mean bias (rad/s) | Mean normalized RMSE | 95% interval, normalized RMSE |
| --- | ---: | ---: | ---: | ---: |
| Static | 69.56 | +8.67 | 5.072% | 4.387–5.770% |
| 25 ms response | 45.60 | +8.90 | 3.306% | 3.047–3.553% |

The 13 Blackbox recordings on 18 and 23 February contain 3,085,360 individual motor measurements. This includes all 84 measurements outside the voltage range of the training set. The highest normalized RMSE was 4.020% on 23 February at 22:54:17. The evaluation uses each entire Blackbox log. The body-Z report uses only the corresponding author-designated segment on the processed clock.

No acceptance threshold was set for this diagnostic. Error means prediction minus measured shaft speed. For each flight, RMSE pools all four rotors at every decoded timestamp. The normalized value is 100 times the Euclidean norm of the error divided by the norm of the measurement. Summary means give each flight equal weight. The 95% intervals resample whole flights 10,000 times with seed 8. They omit systematic sensor and pole-count uncertainty.

## Measurements and scale

All 50 recordings identify Betaflight 4.2.0 revision `4064a2fb5`, motor output 158–2047, protocol 7, bidirectional DShot and debug mode 45. The [debug enum](https://github.com/betaflight/betaflight/blob/4064a2fb5/src/main/build/debug.h) identifies the four [RPM telemetry slots](https://github.com/betaflight/betaflight/blob/4064a2fb5/src/main/drivers/pwm_output_dshot_shared.c). The [firmware](https://github.com/betaflight/betaflight/blob/4064a2fb5/src/main/flight/rpm_filter.c) counts 100 electrical RPM per unit. The [flight paper, §IV.B](https://rpg.ifi.uzh.ch/docs/RSS21_Bauersfeld.pdf) identifies the motor family. We use the [XRotor 2306 specification](https://www.hobbywing.com/en/products/xrotor-2306-race-pro167) of 14 rotor poles, or seven pole pairs. The exact installed hardware was unavailable for inspection. One count then corresponds to 100/7 mechanical RPM, or 1.4959965 rad/s.

The publisher's [MATLAB archive](https://download.ifi.uzh.ch/rpg/NeuroBEM/code.tar.xz) uses 14 mechanical RPM per count in `code/Matlab/OptiTrack/subroutines/log_smoother.m`, 2% lower than 100/7. It also smooths the signal. The two conventions are kept separate. The processed force study retains the published 400 Hz inputs unchanged. This diagnostic estimates shaft speed directly from unfiltered telemetry. It has no independent tachometer or calibration of telemetry latency. A stale ESC value can repeat. The decoder reports skipped controller iterations at the configured logging interval. We keep the decoded times, with no gap filling, and require adjacent samples to be at most 5 ms apart.

## Identification

The [fitter](../../scripts/alamein/benchmarks/neurobem_dshot.py) checks the original archive member hashes and split. It uses 8,130,876 individual motor samples from 37 flights on 3 and 5 February 2021. The predictors are measured voltage and each motor's code. Code 157 appears in recordings despite the nominal minimum of 158. The replay preserves these values. Voltage is the logged terminal reading in centivolts divided by 100.

For code c, let u = (c − 48) / 1999. Steady speed is V times a linear combination of 1, √u and u. The command basis follows the shape in the publisher's `Matlab/LowLevelController/BatteryModeling.m`. The recorded command serves as a proxy for the ESC drive signal. Each motor shares the same coefficients. We filter the basis with first-order dynamics before pooled least squares. No recorded speed enters the recurrence. The [frozen profile](../../simulation-engine/engine-core/profiles/p08/dshot.json) covers 12.24–16.81 V and codes 157–2047.

For each candidate time constant from 0 through 40 ms in steps of 5 ms, fit a fresh static curve. The lowest training RMSE selects 25 ms. The 30 ms candidate is within 0.001 rad/s on training data. This experiment offers little evidence to distinguish those two values. The time constant absorbs control, sampling and communication effects. It is unsuitable as a separate motor inertia measurement.

The [Rust model](../../simulation-engine/engine-core/src/neurobem_dshot.rs) starts in equilibrium at the first recorded command. At every subsequent timestamp, only the previous command and voltage have influenced the current state. The exact exponential update holds each input until the next timestamp. For each continuous recording, instantiate `DshotResponse::calibrated()` once. Calling `step(codes, terminal_v, dt_s)` returns four present shaft speeds in rad/s and advances to the end of the interval. Its state remains intact on invalid or out-of-range inputs. The separate offline path retains voltage extrapolations for scoring. The executable receives no speed targets. Its predictions must agree with an independent triangular solve to within 10⁻⁷ rad/s.

This profile is opt-in. It cannot substantiate startup from rest, disarming, control-loop accuracy, thrust, torque or field qualification. Pack and controller feedback remain untested together with this fit.

## Reproduction

Use [raw_data.zip and testset.txt](https://download.ifi.uzh.ch/rpg/NeuroBEM/), NumPy 2.3.5, SciPy 1.17.0 and [blackbox_decode](https://github.com/betaflight/blackbox-tools/tree/1ceaf145fdbb279e44936747210e4f94a716730f) built at revision `1ceaf145fdbb279e44936747210e4f94a716730f`. Run in the repository root.

```sh
cargo build --locked --manifest-path simulation-engine/Cargo.toml -p engine-core --example p08_dshot
cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-core --lib neurobem_dshot::
python3 -B scripts/alamein/benchmarks/test_neurobem_dshot.py -v
OPENBLAS_NUM_THREADS=1 python3 -B scripts/alamein/benchmarks/neurobem_dshot.py \
  --archive ../raw_data.zip --testset ../testset.txt --decoder ../blackbox-tools/obj/blackbox_decode \
  --binary simulation-engine/target/debug/examples/p08_dshot > ../neurobem-dshot.json
```

Replace the `--binary` pair with `--write-profile` for an intentional refit. Rebuild the example before scoring.
