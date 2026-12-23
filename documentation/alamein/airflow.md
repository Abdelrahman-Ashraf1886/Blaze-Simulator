# P04 · Airflow at Engineering

The core checks T04.1–T04.4 pass on the Linux desktop solver. The field is experimental and off by default. Its coefficients are assumptions. Independent aerodynamic validation is open under T04.5 and P08.

## تجربة داخل المحاكي

1. افتح مشروع Quad X جاهز للطيران. من **Flight → Setup → World** اختار **AAST New Alamein**.
2. اختار رياح ثابتة بسرعة `6 m/s` واتجاه `31°` من محور العالم `+X` مع عقارب الساعة. عطّل الهبة المنفردة وDryden عشان تعزل تأثير التجربة. فعّل **Ground effect** لو عايز تقيس تأثير الأسطح.
3. شغّل مرة بالإعدادات دي، وبعد إيقاف الرحلة فعّل **Local airflow (experimental)**. اكتب `42` في **Extra gust seed**. سيب الخانة فاضية لو عايز طبقات الارتفاع وظل المبنى بس. الإعداد تجريبي للجلسة الحالية.
4. راقب الرياح والدفع الإضافي في **Debug**. نقطة البداية في الساحة. مسار الباب في الرسم اختبار بحركة مفروضة داخل المحرك، والوصول للبهو تلقائيًا لسه ضمن P12.

## What runs in the flight step

- The optional environment entry is `"airflow": {"profile": "alamein-v1", "gustSeed": 42}`. Omit the whole entry for the original flight model. Omit the seed to remove the extra gusts. The seed is an unsigned 32-bit integer. Wind and ground effect keep their existing independent switches. No wind means no extra gusts.
- The [field file](wind-field.yaml) uses the JSON subset of YAML and is compiled into Rust. Rebuild the engine after changing it. The runner checks the footprint against V8 floor `alm-B1-346`. One rotated rectangle represents Engineering. Its height uses roof 415. In `alamein-v1` no other building shelters the wind; see `alamein-v2` below.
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

## Campus shelter: `alamein-v2`

`"airflow": {"profile": "alamein-v2"}` keeps the v1 field and adds 32 boxes of 18 buildings. In the app, tick **Shelter behind the other campus buildings too** under Local airflow. [`wind_shelters.py`](../../scripts/alamein/world/wind_shelters.py) derives [wind-field-campus.yaml](wind-field-campus.yaml) from the V8 colliders: box colliders of registered buildings and unconfirmed structures with shorter plan side at least 5 m, height at least 4 m and base at most 5 m. Netting and construction frames do not qualify. A Rust test re-derives the footprints. Engineering keeps its one v1 entry. All flow coefficients are copied from it and are assumptions, including the 24 m wake length, whatever the building height.

Parts of one building take the smallest fraction, so overlapping colliders do not compound. Separate buildings multiply, so the hall can be calmer than in v1 where a neighbour's wake reaches it. Each box shelters from the ground to its roof, also where the real block is raised. On seven transects at eight bearings the largest change was 0.44 per metre; the test limit is 1.5 per metre. A lookup costs under 1 µs against about 0.1 µs for v1, with up to five lookups per step ([record](evidence/P04-round2.json)). The sensor building distance still uses the v1 footprint.

## Rotor aerodynamics: `rotorAero`

An optional environment entry, engine only (no app control yet). Each key is its own switch. Equations, sources and limits are in [`rotor_aero.rs`](../../simulation-engine/engine-core/src/rotor_aero.rs).

| Key | Effect | Source | Range |
| --- | --- | --- | --- |
| `advanceRatio: "apc-sf-10x4.7"` | thrust and motor load follow C_T(J), C_P(J) | UIUC measurements | J 0 to 0.782, last row held; reverse flow keeps static; radiusM 0.127 |
| `rotorDragNsPerMRad` | in-plane force −cωv at each hub | Mahony, Kumar, Corke 2012 | user coefficient, no default |
| `dynamicInflow` | first-order induced velocity | Pitt and Peters; Leishman | needs `blade` |
| `descent` | vortex ring state mean inflow | Leishman quartic | −2 ≤ V/v_h ≤ 0, held beyond |
| `coaxial` | wake of an upper rotor on a lower one | momentum theory | same axis direction, at least one radius apart |
| `ceiling` | thrust gain under a fixed surface | Hsiao and Chirarattananon 2018 | distance held at 0.25R or more |

`radiusM` is required. `blade` is `{"solidity", "liftSlopePerRad"}`. Effects that need air density are skipped when the run gives none, as ground effect is. Do not add these to a `neurobem` replay: its fitted axial force already contains inflow and drag. Body drag excludes propeller shapes, so rotor drag does not repeat it.

### Comparisons with published numbers

These are not validation of the aircraft.

- **Advance ratio (T04.5).** The acceptance was [frozen](evidence/P04-t045-protocol.json) before scoring: on every held-out run, C_T RMSE at most 0.008 and at most half the static law's. The table comes from the 5000 rpm runs; 85 points at 4014, 6020, 6023, 6512 and 6513 rpm were held out. All five runs passed. Pooled RMSE fell from 0.0815 to 0.0041; the worst run was 0.0062 ([scores](evidence/P04-t045.json), [points](evidence/P04-t045-heldout.csv)). The raw files had been displayed before the freeze. The held-out rows are copied from the UIUC files in [Parser_UIUC_AeroData](https://github.com/pfreitas97/Parser_UIUC_AeroData) at commit e95db202.
- **Blade element sensitivity** (used by descent, coaxial and dynamic inflow). Against the same propeller in axial flow, momentum plus blade element gives −3, −9, −21 and −43 % thrust error at J 0.115, 0.231, 0.349 and 0.460. It is poor above about 1.3 v_h.
- **Ceiling.** For a 23 mm propeller 5 mm under a ceiling, [Hsiao and Chirarattananon](https://ris.bme.cityu.edu.hk/wp-content/papercite-data/pdf/hsiao2018ceiling.pdf) measured about 0.17 N against 0.12 N free (1.4×, same voltage). The model gives 1.28× at equal power. Closer in, they measured more and fitted a correction factor of 2; we use the momentum value 1.
- **Coaxial.** At equal thrust the assumed wake gives a lower-rotor induced power factor of 1.62 and a system factor of 1.31. A [measured pair](https://sites.utexas.edu/sirohi/files/2017/07/031_cameron16_joa.pdf) gave 1.49 and 1.33; momentum theory quoted there gives 1.28 for the system. These are hand derivations, not engine runs.

| Before | After |
| --- | --- |
| [![Before](evidence/P04-round2-before.png)](evidence/P04-round2-before.png) | [![After](evidence/P04-round2-after.png)](evidence/P04-round2-after.png) |

```sh
npm run engine:build
python3 -B scripts/alamein/benchmarks/phase4_aero.py
cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-core --lib -- airflow rotor_aero
```

## Open validation

- Shelter and ground-effect coefficients are uncalibrated. No effect on this page is validated on the project's aircraft, and none is on by default.
- Rotor drag has no coefficient for any propeller here. Dynamic inflow has no transient measurement. The descent thrust change at fixed speed is a derivation.
- Near-wall effect and interaction between coplanar rotors are not implemented: no citable equation with measurements was found for them.
- T04.5 passed for the advance-ratio curve only, on the same propeller, rig and facility at other rotor speeds. Transfer to another propeller or to flight is untested.
