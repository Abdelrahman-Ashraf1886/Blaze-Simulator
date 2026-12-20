# P04 · Airflow at Engineering

The core checks T04.1–T04.4 pass on the Linux desktop solver. The field is experimental and off by default. Its coefficients are assumptions. Independent aerodynamic validation is open under T04.5 and P08.

## تجربة داخل المحاكي

1. افتح مشروع Quad X جاهز للطيران. من **Flight → Setup → World** اختار **AAST New Alamein**.
2. اختار رياح ثابتة بسرعة `6 m/s` واتجاه `31°` من محور العالم `+X` مع عقارب الساعة. عطّل الهبة المنفردة وDryden عشان تعزل تأثير التجربة. فعّل **Ground effect** لو عايز تقيس تأثير الأسطح.
3. شغّل مرة بالإعدادات دي، وبعد إيقاف الرحلة فعّل **Local airflow (experimental)**. اكتب `42` في **Extra gust seed**. سيب الخانة فاضية لو عايز طبقات الارتفاع وظل المبنى بس. الإعداد تجريبي للجلسة الحالية.
4. راقب الرياح والدفع الإضافي في **Debug**. نقطة البداية في الساحة. مسار الباب في الرسم اختبار بحركة مفروضة داخل المحرك، والوصول للبهو تلقائيًا لسه ضمن P12.

## What runs in the flight step

- The optional environment entry is `"airflow": {"profile": "alamein-v1", "gustSeed": 42}`. Omit the whole entry for the original flight model. Omit the seed to remove the extra gusts. The seed is an unsigned 32-bit integer. Wind and ground effect keep their existing independent switches. No wind means no extra gusts.
- The [field file](wind-field.yaml) uses the JSON subset of YAML and is compiled into Rust. Rebuild the engine after changing it. The runner checks the footprint against V8 floor `alm-B1-346`. One rotated rectangle represents Engineering. Its height uses roof 415. Other buildings do not yet provide wind shelter.
- The field interpolates the tabulated multipliers with a cubic smoothstep and holds the end values. It multiplies the chosen constant or shear profile. The shelter uses a 3 m transition, a 12% indoor wind fraction and a directional lee region extending 24 m. At full wake strength the retained fraction is 55%. These are synthetic flow parameters. The wake direction follows the configured wind bearing.
- The optional gust multiplier interpolates deterministic knots every 1.5 s within ±15% of the local base wind including the discrete gust. The same time is used at the centre and all hubs. Dryden uses the local mean-relative travel distance, with one state update per tick and exposure applied to the output. At zero travel the filter output holds. Its low-altitude warning remains active below 3.048 m. The tests cover numerical behaviour near zero speed, without establishing physical accuracy there.
- Body drag retains the existing per-axis law. The hub velocity uses the rotated body-frame cross product `R(ω × r)` plus world translation minus wind sampled at the hub. Wind shear continues to use terrain height. A raised floor changes rotor clearance independently.
- The fixed-obstacle bounding volume hierarchy is built before the first step. Downward queries combine the terrain with collision faces whose upward normal component is at least `1/√2`. Aircraft, detached parts, inside hits and overhead faces are excluded. The centre ray reports hub clearance. Four equal-area rings with eight samples each approximate a horizontal wake footprint. The force uses the average of the [existing gain law](../../simulation-engine/engine-core/src/ground_effect.rs) over the disc. Uncovered samples contribute a ratio of one. No surface under the disc leaves thrust unchanged. This approximation can miss features smaller than the sample spacing and does not model a tilted wake.

## Recorded comparisons

| Reference profile | Local profile |
| --- | --- |
| [![Before](evidence/P04-before.png)](evidence/P04-before.png) | [![After](evidence/P04-after.png)](evidence/P04-after.png) |

Both plots use the same scales. The tests isolate three experiments. Drag is measured at a unity layer outside the shelter. The entrance trace uses a prescribed velocity and position at each tick. The thrust sweep uses stationary probes at different elevations above a slab.

| Check | Observation | Records |
| --- | --- | --- |
| T04.1 | At 1.225 kg/m³, Cd 1 and area 0.01 m², relative speeds −10, 0 and +10 m/s give +0.6125, 0 and −0.6125 N. A common 4 m/s change in wind and velocity preserves drag. Pure yaw, crosswind and their combined roll moment match direct hub calculations. | [41 speed samples](evidence/P04-drag.csv) |
| T04.2 | A hub at 1.000 m over the V8 hall measured 0.213 m clearance. For four 0.10 m radius rotors at 350 rad/s, the model adds 0.00613 N using the terrain and 0.13689 N using the floor. The geometric check is independent of the predicted thrust. | [Surface probes](evidence/P04-surface.csv) · [82 thrust samples](evidence/P04-gain.csv) |
| T04.3 | At the edge of V8 stairs 319 and 320, 16 rays returned 0.770 m and 16 returned 0.630 m. A separate platform test isolates partial support with open space, a ceiling, a lower shelf and the vehicle over the ray origin. Two covered hubs produced half the full increment. Two half-covered discs produced one quarter. | [V8 test](../../simulation-engine/engine-core/tests/alamein_contacts.rs) · [Force tests](../../simulation-engine/engine-core/src/flight/tests/p04.rs) |
| T04.4 | At 4 m/s along the entrance normal and 1.79 m elevation, seed 42 produced 5.375 m/s at −8 m, 3.602 m/s at the door and 0.601 m/s at +8 m. All 4,001 ticks matched on repeat. Seed 43 changed the trace. Both changed by less than 0.015 m/s per 1 ms tick. | [Every 20th tick](evidence/P04-pass.csv) |

The [desktop sidecar check](evidence/P04-sidecar.json) uses all 1,240 V8 obstacles, the 1 kg self-check quad and equal fixed throttle. It recovers the first-tick thrust increment from vertical velocity over the hall and compares 250 ms of free motion in the courtyard. Matching seeds gave identical replies, changing the seed affected the windy run and left calm air unchanged. With local airflow disabled, both reference replies matched the prior P03 executable byte for byte. No closed-loop entrance crossing or external autopilot was used.

## Reproduce on a development checkout

Install the [development dependencies](../../README.md), Python 3.12+ and Matplotlib. From the repository root run the following commands.

```sh
npm ci
npm run engine:build
npm run test:airflow -- --out ../airflow-run
npx vitest run tests/unit/scenario-protocol.test.ts -t Alamein
```

The [runner](../../scripts/alamein/benchmarks/phase4.py) uses the locked desktop solver, checks 730 rows twice, exercises eight sidecar runs and rejects four malformed profiles. It writes CSV, JSON and PNG files. A separate live-session test passes the catalogue assembly through the Electron handler, checks seeds 42 and 43, then restores uniform wind.

## Open validation

The three [seed catalogue](../../database/seed/components.v1.json) performance tables contain 61 rows at zero advance ratio. They cannot establish a thrust curve away from static conditions. A04.4 needs nonzero advance-ratio data and independent checks of rotor drag and dynamic inflow. A04.5 and T04.5 remain open for rotor interaction, downwash, wall and ceiling effects, descent and held-out flight data. The added ground-effect thrust and shelter coefficients remain uncalibrated.
