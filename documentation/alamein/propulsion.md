# P03 · Quad X propulsion and energy

[Reference vehicle](quad_x.yaml) · [Tests and criteria](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/ad35d57eecd8be1f91b923d670dafafc668dc1a3/documentation/alamein/Blaze_Alamein_Final_Plan.md#p03) · [Runner](../../scripts/alamein/benchmarks/phase3.py)

## جرّب بنفسك

محرك التلامس بتاع P02 بقى افتراضي في بناء التطبيق. تجارب P03 بتشتغل على منصة اختبار افتراضية في Rust، بسلوك محدد في كل تجربة. فتح مشروع عادي في Electron مش بيشغّل أعطال تلقائية ولا بيغيّر إعدادات البطارية المحفوظة.

من جذر المشروع على Linux استخدم Node 24 وRust وPython 3.12 أو أحدث. لو عملت التثبيت قبل كده، شغّل آخر أمر في بيئة فيها Matplotlib. أول تشغيل محتاج تنزيل الاعتماديات.

```sh
npm ci
python3 -m venv ../blaze-env
. ../blaze-env/bin/activate
python3 -m pip install matplotlib==3.10.8
npm run engine:build
npm run test:propulsion -- --out ../quad-run
```

الأمر الأخير بيشغّل كل تجربة مرتين ويقف لو القياسات اختلفت. افتح الصورتين من مجلد النتائج. الصف الأول بيقارن استجابة موتور واحد لنفس الأمر. الصف التاني بيقارن تأثير تفريغ البطارية على أربع مراوح بأمر كامل. كل صف تجربة مستقلة. لو عايز تشوف لحظة العطل، افتح `P03-stand.csv` وقارن الخطوتين ٥٠٠ و٥٠١.

| Before · direct throttle and constant open-circuit voltage | After · ESC conditioning and charge-dependent voltage |
| --- | --- |
| [![Before](evidence/P03-before.png)](evidence/P03-before.png) | [![After](evidence/P03-after.png)](evidence/P03-after.png) |

## How to read the measurements

The runner checks the UI catalog and executes five Rust integration targets against the 32-pass contact build. Each run has 605 propulsion records plus nine impact checks. The vehicle is the 1 kg synthetic P00 quad. The reference file uses the JSON subset of YAML 1.2. The workshop mount directions and spin signs are checked in the TypeScript implementation, and Rust verifies the SI values against the original release fixture. Times start at tick zero and one tick is 1 ms.

| Test | What was held fixed | Result and raw data |
| --- | --- | --- |
| T03.1 | Body fixed, one motor at 50%, other three off | Each produces 4.456 N upward. Reaction yaw signs are −, −, +, + in channel order. [Roll, pitch and yaw](evidence/P03-channel.csv) |
| T03.2 | One motor, 8 V and 10 V, same electrical model with or without input conditioning | At 10 V, RPM rise from 10% to 90% of the change takes 41 → 49 ms. Fall takes 42 → 45 ms. [Step samples](evidence/P03-esc.csv) · [Crossing times](evidence/P03-response.csv) · [Settled up/down curves](evidence/P03-sweep.csv) |
| T03.3 | One second under gravity, pre-trimmed rotor speeds, calm air | Total thrust is 9.80665 N at 1 kg and 12.25831 N with 250 g centred payload. Both runs have zero net torque. [Hover trim](evidence/P03-hover.csv) |
| T03.4 | Fixed 4 A on an 8 C pack. Separate sag test with a 9 V trip point | 8 C consumed in 2 s with a 40 mV drop across 0.01 Ω. Empty and undervoltage both latch and reset. [Cutoff log](evidence/P03-cutoff.csv) · [Powered discharge](evidence/P03-energy.csv) |
| T03.5 | One disturbance at tick 100 per run, constant shaft speeds | Channel 3 thrust changes from 4.468 N to 2.681 N at 60% efficiency, or to zero on loss. [Five isolated perturbations](evidence/P03-fault.csv) |

### Which assumptions matter

- [ESC](../../simulation-engine/engine-core/src/esc.rs) uses an assumed 3-tick delay, 6% idle, a [0, 1] command range and slew limits of +20 and −35 per second. Disarm clears the queue. The independent first-order reference is tested separately. The actual motor retains its electrical equations and rotor inertia. Negative supply current on deceleration indicates modeled braking. Regeneration on a physical ESC has not been verified.
- [Battery](../../simulation-engine/engine-core/src/energy.rs) feeds the open-circuit voltage back into the electrical integrator. Both comparison runs include internal resistance and use a reduced 400 C capacity to expose discharge in 10 s. Here C denotes coulombs. The reference pack is 18,720 C. The linear profile spans 10 to 7.5 V with a 6.8 V trip. Full-command thrust at 10 s is 62.47 N with fixed open-circuit voltage and 43.63 N with the linear profile. Temperature uses tick-average current, ohmic heating, ambient 25 °C, thermal capacity 250 J/K and cooling 1 W/K. It is an experimental diagnostic.
- [Faults](../../simulation-engine/engine-core/src/propulsion_fault.rs) use zero-based indices internally and one-based channel labels in CSV. Channel 0 in the CSV denotes the whole vehicle. Blade damage retains 70% thrust and 90% drag torque. Imbalance uses 10⁻⁶ kg·m eccentricity. Payload shift moves the moment reference by 20 mm without changing inertia. These are isolated mechanical perturbations at fixed speed.
- The [combined test](../../simulation-engine/engine-core/tests/alamein_power.rs) disconnects channel 3 electrically and mechanically at tick 501 using the full reference pack. Both runs agree through tick 500. At tick 501 the failed rotor contributes zero thrust, the supply current falls from 5.421 to 4.158 A, and yaw torque becomes −0.0221 N·m. [Paired measurements](evidence/P03-stand.csv). This fixed stand excludes controller recovery and spin-up reaction.

### Calibration and limits

[Catalog fits](evidence/P03-fit.json) use two propeller pairs from the repository's MN3110 KV470 manufacturer table at 14.8 V. The three workshop presets share these two pairs. Convert RPM to ω with 2π/60. Fit each positive magnitude against ω² by least squares through zero. For the 13 and 15 inch pairs, relative thrust RMS errors are 1.97% and 3.85%. Torque is inferred from supply current under an ideal ESC and constant no-load current assumption. Its corresponding errors are 6.89% and 5.58%. These residuals use the fit rows themselves. No catalog coefficient overwrites the unrelated synthetic quad.

For a separate static data set use an existing CSV with the header `rpm,thrust_n,torque_nm` and at least three distinct positive speeds. Use a single propeller and condition per file. Keep the output separate from the original.

```sh
python3 -B scripts/alamein/benchmarks/fit_motor.py --csv samples.csv --source "Pair ID and conditions" --out ../quad-run/custom-fit.json
```

The [impact check](evidence/P03-balance.csv) is a build control. A stock one-pass build would produce different lateral speeds. The [P02 notes](rigid-body.md) explain the two stock-only test assumptions. Independent thrust, torque, thermal, timing and flight validation remain open for P08. These traces do not establish real-world controller performance.

## ESC conditioning in a live flight

On by default in the app since 24 December 2026 (**Setup → Detailed physics → ESC delay and ramp**) for flights, scenarios and step tests. The app sends the stand values below, which are assumptions and not measurements of your ESC. A run that starts in the air begins with the ESC already holding its first command.

`flight.session.start` accepts an optional `esc` object with `delayTicks`, `idle`, `risePerS` and `fallPerS`. The same [ESC](../../simulation-engine/engine-core/src/esc.rs) used on the stand then sits once between the controller and the motor model, one per motor. The pending commands are part of the state hash. A [session test](../../simulation-engine/engine-host/tests/flight_session.rs) checks the three-tick delay, the 0.02 per tick rise and that open limits change nothing. External autopilots own their idle and delay, so the option is refused there. The stand values (3 ticks, 6%, +20 and −35 per second) are assumptions for any real ESC. The app does not send this option yet.
