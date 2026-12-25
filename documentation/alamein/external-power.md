# P08 · Measured pack discharge vs Blaze

**All 13 evaluation flights met the T08.4 charge target of 10% on this public dataset.** The mean absolute percentage error across flights was 2.976%. The signed range was −4.027% to +7.561%. Mean per-flight voltage RMSE was 0.503 V and mean current RMSE was 1.898 A. Integrating over a full flight can hide substantial instantaneous errors.

[Per-flight charge, energy, errors, fitted parameters and file hashes](evidence/P08/neurobem-power.json) · [Earlier speed-to-force study](sim-to-real.md) · [Independent TI converter comparison](board-bench.md)

![Measured and simulated voltage for the 13 evaluation flights](evidence/P08/neurobem-voltage.svg)

## Test design

The source is [NeuroBEM](https://rpg.ifi.uzh.ch/neuro_bem/Readme.html) from the University of Zurich. The existing split gives 37 complete calibration logs from 3 and 5 February and 13 different flights from 18 and 23 February 2021. Each author-designated evaluation segment identifies its enclosing Blackbox flight. We evaluate the **entire** corresponding log once. The 13 logs contain 771,340 samples over 735.345 seconds. All 50 raw hashes are pinned before decoding. The earlier two-log audit included one of these 13 flights. This is a retrospective evaluation.

1. Decode DShot motor outputs, time, raw centivolts and centiamps. Reject nonmonotone clocks and gaps over 5 ms. Interpret each motor code divided by 2047 as effective duty, including idle. The command-to-duty transfer is unmeasured.
2. On calibration flights only, average complete 100 ms bins. Estimate the pack slope from voltage and current differences about each log's means. Use robust bounded least squares on the steady back-EMF equation to estimate winding resistance, no-load current and the torque coefficient. Use a fixed speed scale of 240 rad/s/V and 20 ms no-load time constant. These effective coefficients absorb sensor, auxiliary-load and motor-model errors. They must not populate the hardware catalogue.
3. For evaluation pass only the first terminal voltage as an open-circuit estimate, logged timestamps and four commands to the Rust electrical integrator. Start rotors at rest. Hold each command to the next logged instant with RK4 substeps at most 1 ms. The fixture supplies part IDs. Its geometry, thrust and capacity play no role in this electrical replay. There is no fitted PCB resistance or feedback from the measured current or later measured voltage.
4. Compare integrated simulated coulombs with trapezoidal integration of measured current on the same interval. Use predicted minus measured divided by measured for signed charge error. Report energy from simultaneous voltage and current samples. Only the chart averages into 160 bins per flight.

A fitted pack model can satisfy the charge criterion while missing transients. The logs lack traceable current and voltage calibration, pack identification, board path resistance and synchronized temperature. The model holds its initial open-circuit voltage fixed. No conclusion follows about another aircraft, PCB heating, cell safety or closed-loop trajectory accuracy. No production coefficients changed.

## Reproduction

Use the [pinned decoder and Python versions](../../scripts/alamein/benchmarks/neurobem_raw.py) with the [raw archive](https://download.ifi.uzh.ch/rpg/NeuroBEM/raw_data.zip) and [evaluation list](https://download.ifi.uzh.ch/rpg/NeuroBEM/testset.txt). Only the 50 named Blackbox members are read. Use the reference decoder revision `1ceaf145fdbb279e44936747210e4f94a716730f`.

```sh
cargo build --locked --manifest-path simulation-engine/Cargo.toml -p engine-core --example p08_pack
OPENBLAS_NUM_THREADS=1 python3 -B scripts/alamein/benchmarks/neurobem_power.py \
  --archive ../raw_data.zip --testset ../testset.txt --decoder ../blackbox-tools/obj/blackbox_decode \
  --binary simulation-engine/target/debug/examples/p08_pack --out ../power.json --plot ../voltage.svg
python3 -B scripts/alamein/benchmarks/test_neurobem_power.py -v
```

Two independent passes reproduced the JSON exactly on Linux. Future reproductions should compare the fitted coefficients and per-flight results numerically across platforms.
