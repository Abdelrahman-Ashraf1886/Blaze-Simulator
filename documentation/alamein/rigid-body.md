# P02 · Rigid bodies and landings at 1 kHz

[Phase criteria](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/ad35d57eecd8be1f91b923d670dafafc668dc1a3/documentation/alamein/Blaze_Alamein_Final_Plan.md#p02) · [Results](evidence/rigid-body.csv) · [Experiment source](../../scripts/alamein/benchmarks/phase2.py)

**Scope.** New desktop builds now use the 32-pass solver qualified at 1 kHz on Linux x86-64. Existing installations stay unchanged until rebuilt or updated. The catalog masses, geometry and surface coefficients still need independent physical measurements.

## أول تجربة من الصفر

من جذر المشروع استخدم Node 24 وأدوات بناء Rust وPython 3.12 أو أحدث. وقت أول تثبيت هتحتاج إنترنت عشان تنزل الاعتماديات. بعد كده البناء البحثي بيشتغل من النسخ المحلية.

```sh
npm ci
cargo fetch --locked --manifest-path simulation-engine/Cargo.toml
npm run engine:build
```

آخر أمر بيبني المحرّك وبيسقط صندوق من ارتفاع ٤٨ سم. استنى لحد ما يظهر مسار الملف ونتيجة الاختبار. القيمة `height_at_469ms_m` هي الارتفاع فوق وضع الراحة بالمتر بعد ٤٦٩ ملّي ثانية. المفروض تلاقيها قريبة من `0.11926` و`repeat_equal` تساوي `true`. لو ظهر خطأ في تحميل Rapier راجع أمر `cargo fetch` واتأكد إنك بتستخدم نفس `CARGO_HOME`.

- لو عندك سطح مكتب شغّل `npm run dev` واختار مشروع Quad X جاهز. استخدم التحكم الداخلي في المحاكي. الأمر بيختبر محرك الهبوط الجديد قبل فتح التطبيق. للتجربة المنفصلة من غير مكوّن الطيار الآلي استخدم `npm run dev:research`.
- لو عايز تقارن الأرقام من غير واجهة، استخدم الأوامر الجاية. اختار مجلد جديد لكل تجربة. الاختبار بيبني كذا نسخة بالتتابع فممكن يستغرق دقايق. متشغّلش بناءين بحثيين في نفس المجلد في وقت واحد.

```sh
python3 -m venv ../blaze-p02-env
. ../blaze-p02-env/bin/activate
python3 -m pip install matplotlib==3.10.8
npm run test:rigid-body -- --out ../rigid-run
python3 -B scripts/alamein/baseline/capture_pair.py --binary simulation-engine/target/app/drone-engine --out ../research-hover
```

افتح `rigid-body.csv` الأول. صفوف `sensitivity` بتختبر معدلات إضافية بنفس حدود العيّنة. معدل التطبيق الأساسي لسه ١٠٠٠ هرتز. بعد كده قارن الصورتين. الإطار الأخضر بيحدد تردد ١٠٠٠ هرتز. عمود الحركة بيحسب الوقت اللي الكاشف أعلن فيه هبوط والجسم لسه بيتحرك.

| Before · stock | After · research |
| --- | --- |
| [![Stock landing sweep](evidence/P02-before.png)](evidence/P02-before.png) | [![Research landing sweep](evidence/P02-after.png)](evidence/P02-after.png) |

## Which engine runs

[The desktop builder](../../scripts/alamein/benchmarks/app_engine.py) checks the locked Rapier 0.36.1 archive and applies the [last-substep correction](contact-audit.md) to a temporary workspace. Each bouncing island gets 32 restitution passes with twist friction. Integration stays at 1 ms. A locked Cargo fetch populates the cache, then compilation runs offline. The repository lockfile and registry copy stay intact. The existing desktop feature set is preserved. No external controller is needed.

Electron development and the Windows and Linux packaging recipes read `simulation-engine/target/app/drone-engine` (with `.exe` on Windows). The build replaces it only after a successful repeated protocol v2 drop. Cargo and the existing protocol tests still use `target/release`. The separate copy protects the app if `npm run engine:stock` or raw Cargo rebuilds that path for historical comparisons. Rebuild with `npm run engine:build` before comparing the two paths. The explicit development override `BLAZE_UAV_ENGINE` takes precedence. Packaged apps ignore it.

The [isolated research build](../../scripts/alamein/benchmarks/research_engine.py) uses the same correction without the autopilot feature and writes to `target/p02`. The original [sidecar measurements](evidence/P02-sidecar.csv) were repeated on the Linux desktop binary. Windows, GUI launch and installer execution remain unverified.

### Reading the two test suites

Run `npm run engine:test -- --no-fail-fast` for unmodified Rapier and `npm run engine:test:app` for the desktop solver. The two K4 diagnostics and both vertical controller profiles now pass on Linux x86-64 with each solver.

- `k4_iterative_matrix` checks velocity, spin and individual corner impulses against an independent replay of the configured solver. The desktop test script identifies its 32 coupled passes at compile time. Stock retains single-pass checks, including unchanged horizontal velocity. The sweep still compares each 32-pass apex to the isolated one-pass result.
- `k4_normal_impulses_match_momentum_through_rest` checks vertical impulse through rest. At first impact it also includes the moment of the friction impulse at the patch centre. The change in horizontal momentum relative to the inelastic twin gives that impulse. It vanishes for stock. Omitting this term in the desktop solver previously gave a 5.9184 rad/s discrepancy in the 480 mm case.
- The vertical profiles feed identical samples into both current paths and a frozen scalar version of the [4.7 controller](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/c49e1eb/simulation-engine/engine-core/src/controller.rs#L723-L747). All 10,000 explicit commands per profile must match the reference bits. The full position path has a 1e-12 absolute limit. This removes the dependence of a precomputed trace hash on host trigonometric rounding.

The additional [balance test](../../simulation-engine/engine-core/tests/alamein_contacts/impulses.rs) differences each first impact against its inelastic twin. The horizontal change in momentum gives the friction impulse. Its moment about the mass centre is added to the moments of all four normal impulses. At three heights and three restitution values, the [desktop results](evidence/P03-balance.csv) show an angular-speed residual below 4 × 10⁻¹⁴ rad/s. The P03 runner also requires the correct outgoing vertical velocity and negligible horizontal speed and spin for these level drops.

## Evidence by acceptance test

| Task | Observed result with the 1 ms step | Evidence |
| --- | --- | --- |
| A02.1 | The workshop generated 27, 25 and 26 parts for the survey, endurance and light Quad X presets. Recomputing their tensors in Rust and reconstructing them from Rapier gave relative errors below 3 × 10⁻¹⁵. Invalid masses, unphysical tensors and overflows are rejected. | [Body-frame mass, centre and inertia](evidence/P02-inertia.csv) |
| A02.2, T02.1 | A force applied away from the centre adds one moment. The next coast step had angular velocity error below 3 × 10⁻¹⁸ rad/s. After 1 s the free-fall position error was 1.226 mm and the constant-force error was 0.468 mm. | [Checks](evidence/rigid-body.csv) |
| T02.2–3 | The 10 s torque-free run had 0.0234% peak relative momentum drift. Position error halved at each doubling of rate. Timing measures the simulation loop on this host and varies between runs. | [Values](evidence/P02-linear.csv) · [Error and time](evidence/P02-convergence.png) |
| A02.3, A02.5, T02.4 | Tile, turf, 5° ramp and stair edge all settled with and without a 280 g offset payload. Loaded mass was 1.40 kg with a 12 mm X and −6 mm Y shift. All four feet carried load. Maximum loaded penetration was 0.054 mm rounded up. | [Unloaded](evidence/P02-floors.csv) · [Loaded](evidence/P02-loaded.csv) · [First supporting impulses](evidence/P02-gear.csv) |
| A02.4, T02.5 | A 410 mm span cleared the 600 mm gap at 1, 5 and 10 m/s. Offsetting the centre by 140 mm hit the jamb with the rotor alone at each speed. The 2 mm wall, isolated frame bar and ground all produced the expected contact types. | [Cases](evidence/P02-rotor.csv) · [111 impulse records](evidence/P02-hits.csv) |

Surface inputs are synthetic. Tile, stair and ramp use friction 0.65 and restitution 0.05. Turf uses 0.9 and 0. The rotor fixture uses 0.5 and 0. Rigid swept disks are 4 mm thick. The [contact role map](../../simulation-engine/engine-core/src/rotor_contact.rs) uses explicit collider IDs. A foot on ground is a support candidate. The detector separately checks motion. Finite decks use their own obstacle IDs and supporting normals. The disk test covers first contact, excluding blade phase, subsequent damage and debris. Enabling CCD and assigning roles are explicit Rust API calls in the fixture. Ordinary workshop vehicles do not automatically get new colliders.

The [CCD control](evidence/P02-ccd.csv) deliberately uses 250 Hz at 10 m/s. With zero CCD substeps the disks tunneled through the ledges. With one substep the centre stopped at 0.7665 m on the first tick, 10 mm higher. In the event log `separation_m` is the signed solver gap, which can be positive for a predictive contact. `peak_penetration_m` in the case summary comes from an independent geometry query after steps through impact.

## Which landings qualify

The [matched sweep](evidence/P02-rates.csv) has seven solver configurations, four rates and four drops per rate. Every pair uses identical incoming state hashes for that case and rate. The [clean engine](evidence/P02-research-drops.csv) must reproduce the instrumented 1 kHz drop summaries. The zero-restitution trajectory and pre-impact traces are checked against stock. The extra sliding drop is a friction control.

- The box, skid and four pads fall 480 mm with friction and restitution both 0.5. The reference rebound is 120 mm with a 2% tolerance. Their measured heights were 119.26, 119.25 and 119.24 mm. Peak penetration across the four primary drops was 0.107 mm rounded up.
- Upright rebound energy is limited to 25% of incident energy plus one tick of impact travel divided by release height. The 5° case permits redistribution into rotation up to the incident energy with the same allowance. It reached 9.06° and drifted 59.4 mm. The upright height criterion applies only to the three level releases.
- Each run lasts 2.5 s. A landing requires support and both linear and angular speed below 0.001 in SI units whenever the flag is set. The final 500 ms must stay supported, still and flagged. All 24 upright pad orders passed. Their largest drift was 4.50 mm. The [pass sweep](evidence/P02-passes.csv) shows why 32 was chosen. The 12, 16 and 24 pass variants also passed at 1 kHz but drifted at least 36.54 mm in their worst order. The [earlier CPU study](evidence/P02-cost.csv) measured a cost of about 1.92 times stock for this workload.
- At 250 Hz all three upright rebounds formerly fell short. The pitched drop at 2,000 Hz reached 102.52° and overturned. The integration loop now uses eight solver iterations per tick at 250 Hz and six at 2,000 Hz for simulations with an environment. These settings came from a sensitivity sweep on the same releases. The 500 Hz and default 1 kHz settings remain at four. Restitution passes, external tick rates and controller inputs are unchanged.
- With the desktop solver all 16 drops pass. At 250 Hz the level drops rebound to 118.95, 119.21 and 119.11 mm. At 2,000 Hz the pitched case peaks at 23.86° and settles upright. The runner now fails on a missed off-rate check. These results cover the reference shapes and pose. The new substep counts can change motion and hashes at the two specified rates. Other airframes and rates need separate evidence.
