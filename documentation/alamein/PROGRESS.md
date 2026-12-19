# New Alamein · Research checkpoint 01

[الخطة ومعايير القبول](Blaze_Alamein_Final_Plan.md) · [Baseline tools](../../scripts/alamein/baseline/README.md) · [Frame contract](../../simulation-engine/alamein-contract/README.md) · [Unreal handoff](../../scripts/alamein/unreal/README.md)

## جرّبها من الصفر

1. استخدم نسخة المصدر من `main`. ثبّت متطلبات التطوير في [دليل المشروع](../../README.md) وشغّل `npm ci` في جذر المشروع.
2. لمعاينة سريعة شغّل `node scripts/alamein/viewer/build.mjs Blaze_Alamein_3D.html`. افتح الملف في متصفح يدعم WebGL 2. اختار **Campus** للحرم و**Engineering** للمبنى و**Cutaway** للدور الأرضي. اضغط على المحطات السبع من البسطة لحد بهو الطيارة. الخط بيوصل نقاط مرجعية، ولسه ما طيّرناش عليه درون ذاتي.
3. لتجربة المحاكي نفسه شغّل `npm run dev` بعد تثبيت Rust. افتح مشروع رباعي جاهز للطيران. من **Flight → Setup → World** اختار **AAST New Alamein**. نقطة البداية التجريبية في الساحة على بُعد 10 متر من أول درج هندسة. جرّب التحويم بالتحكم الداخلي قبل تشغيل أي طيار آلي.
4. المجسّمات الملوّنة بتمثل حدود التصادم. العارض بيستخدم نفس بيانات V8. خامات Blender تحت الدراسة وتشغيل خريطة Unreal الكاملة لسه محتاج استيراد وتجربة.

![Ground floor cutaway and seven nominal study stations](evidence/Engineering-cutaway.jpg)

## Implementation and evidence

Reference `b7077ef` · baseline tools `326e6dc` · engine and app `e687091`. The plan is a set of acceptance criteria. The entries below track partial work and leave the phase gates open.

| Phase | Verified in this batch | Outstanding acceptance work |
| --- | --- | --- |
| P00 | V8 preflight and deliberate missing-texture failure. Matched 20 s hover across two release builds. Two identical 1,000-step synthetic open-loop motor replays diverge at tick 501 when one throttle changes for one tick. | Record reference vehicle provenance, rest, landing and link-loss scenarios. Rebuild on the supported Windows target. |
| P01 | Campus-only ENU/FLU to NED/FRD conversion in engine-host. Tests cover the first Engineering stair, rotation, velocity, home override, pause/reset and stale packets. Integer scheduler emitted 1,800 deadlines in 60,000 ticks. | Wire scheduler and independent seeds into live sensor capture. Verify motion in Unreal and both SITL stacks. Confirm vertical datum. |
| P02 | Rigid-body integration, spin, synthetic skid and four-pad drops, a 2 cm obstacle, doorway tests and V8 range checks in Rapier. | Check mass and inertia against a measured vehicle, restitution and contact energy, loaded landing gear and rotor contacts. Repeat with calibrated parameters. |
| P09 | Selectable world, 1,075 oriented boxes and 165 cylinders. Real sidecar registered contact with Engineering roof 415 from the TypeScript export. Unreal source accepts the optional level and has a collision fallback. | Build, import, cook and launch Unreal 5.6. Measure seven camera registrations and latency. The authored assets are separate. |
| P11 | One matched ENG7 still pair from the original V8 scene. | Verify all seven views, glass, signs, stair and landscaping geometry with references and new collision checks. |
| P03–08, P10, P12–15 | No completed phase in this batch. | Follow the plan in order. P16 and P17 remain optional. |

### P00 · State comparison

![Measured reference and candidate traces](evidence/P00.png)

Both autopilot-enabled binaries ran the built-in balanced-hover controller twice. The two builds matched across 1,001 rows and 118 channels using the same input. Final state hash `a9e5e5fc53fd27b9`. The separate open-loop test uses synthetic rotor commands and a free-space self-check quad. Its nominal final state hash was `6a776876a664bead`. Matching results here establish repeatability on this machine.

### P01 · Engineering location

![Counterfactual legacy conversion and current anchor](evidence/P01.png)

The old build had no Alamein option. The left panel demonstrates the error **if** campus ENU were interpreted as the legacy world frame. First stair ENU (429.1924, 105.1165, 0) becomes NED (105.1165, 429.1924, 0) in metres. The ground launch point (437.76407, 99.96612) uses an estimated façade normal. The V8 origin (30.828385, 28.880146) is approximate. Zero altitude is a placeholder. Set a consistent origin in the selected flight stack before interpreting global positions.

### P02 · Controlled configuration comparisons

![Free-fall integration and landing results](evidence/P02.png)

At 1 kHz the simulated free-fall position error after one second was 1.226 mm. The rate sweep changes the integration step within one build. In the atrium at local Z = 1.79 m, the closest of 720 horizontal beams was 2.612 m away. An extra left beam pitched down 4° hit the wing proxy at 0.898 m. Include this height in the future 3D sensor tests. A horizontal-only scan can miss the wing. These are measurements of simplified simulation geometry.

### P11 · Engineering study

| Before · V8 | After · lighting and surface study |
| --- | --- |
| ![ENG7 before](evidence/ENG7-before.jpg) | ![ENG7 after](evidence/ENG7-after.jpg) |

[Rebuild in Blender](../../scripts/alamein/engineering/README.md) · [Camera, lighting and original PNG hashes](evidence/ENG7-settings.json). Both JPEG previews use the same ENG7 camera. Landscaping and illumination remain provisional. The additions are local to the offline Blender render.

## Test record

Linux x86-64, Node 24, Rust 1.100.1, Rapier 0.36.1, Blender 4.3.2. The Windows application and Unreal runtime were unavailable in this run.

| Check | Result |
| --- | --- |
| Production build, TypeScript, ESLint on the changes | Passed |
| Python preflight and comparison suite with V8 kit | 9 passed |
| Offline WebGL 2 smoke test | Three views, seven stations, hall and reset coordinates, phone layout passed |
| Rust workspace including autopilot | 362 passed, 2 failed, 6 ignored |
| Vitest | 1,235 passed, 2 failed |
| Repository-wide ESLint | 25 existing errors in the original documentation scripts |

The same failures were reproduced before the changes. Rust failed the two vertical 4.7 conformance hashes. Vitest failed the `com_offset` catalogue hash and a third-party notice for `unescaper@0.1.10`. Their causes remain open. Do not replace the reference hashes to make a run pass.

### Reproduce from the repository root

Use a second checkout at `b7077ef` as `$BASE`. Build both with `npm run engine:build` after installing dependencies. Use a fresh output directory for each run. Install Matplotlib for the plots. Run [the kit checks](../../scripts/alamein/baseline/README.md) separately with the extracted V8 kit.

```sh
npm run typecheck
npm run build
npm test
cargo test --manifest-path simulation-engine/Cargo.toml --workspace --features engine-host/autopilot --locked --no-fail-fast
node scripts/alamein/viewer/build.mjs ../Blaze_Alamein_3D.html
node scripts/alamein/viewer/test.mjs ../Blaze_Alamein_3D.html
python3 -B scripts/alamein/baseline/capture_pair.py --repo "$BASE" --out ../before
python3 -B scripts/alamein/baseline/capture_pair.py --repo . --out ../after
python3 -B scripts/alamein/benchmarks/p00_p01.py ../before ../after
python3 -B scripts/alamein/benchmarks/p02.py
```

## Next supervised batch

1. Reproduce the four upstream failures on the reference and current commits under the supported toolchain. Keep evidence for platform differences and review the drift before changing any fixture.
2. Add reset, touchdown, loss of command, recovery and repeatability tests on the production flight path. Record mass, rotor configuration, density, seed, tick and firmware provenance. Check bounded terminal states.
3. Connect scheduler events to a real sensor stream, test timestamps under a changed display rate and reject stale frames across a reset. Keep real-world calibration, UE and SITL gates open until measured.
4. For each phase, save the baseline before editing, publish a matched camera pair or measured plots, test commands, raw data provenance, remaining failures and a link to the verified commit. Keep simulated and real measurements distinct.
