# New Alamein · Research checkpoint 02

[الخطة ومعايير القبول](Blaze_Alamein_Final_Plan.md) · [Quad X and flight test](baseline.md) · [Baseline tools](../../scripts/alamein/baseline/README.md) · [Frame contract](../../simulation-engine/alamein-contract/README.md) · [Unreal handoff](../../scripts/alamein/unreal/README.md)

## جرّبها من الصفر

1. استخدم نسخة المصدر من `main`. ثبّت متطلبات التطوير في [دليل المشروع](../../README.md) وشغّل `npm ci` في جذر المشروع.
2. لمعاينة سريعة شغّل `node scripts/alamein/viewer/build.mjs Blaze_Alamein_3D.html`. افتح الملف في متصفح يدعم WebGL 2. اختار **Campus** للحرم و**Engineering** للمبنى و**Cutaway** للدور الأرضي. اضغط على المحطات السبع من البسطة لحد بهو الطيارة. الخط بيوصل نقاط مرجعية، ولسه ما طيّرناش عليه درون ذاتي.
3. لتجربة المحاكي نفسه شغّل `npm run dev` بعد تثبيت Rust. افتح مشروع رباعي جاهز للطيران. من **Flight → Setup → World** اختار **AAST New Alamein**. نقطة البداية التجريبية في الساحة على بُعد 10 متر من أول درج هندسة. جرّب التحويم بالتحكم الداخلي قبل تشغيل أي طيار آلي.
4. المجسّمات الملوّنة بتمثل حدود التصادم. العارض بيستخدم نفس بيانات V8. خامات Blender تحت الدراسة وتشغيل خريطة Unreal الكاملة لسه محتاج استيراد وتجربة.

![Ground floor cutaway and seven nominal study stations](evidence/Engineering-cutaway.jpg)

## Implementation and evidence

Reference `b7077ef` · baseline tools `326e6dc` · engine and app `e687091`. Checkpoint 02 uses a clean rebuild of `9e14b0d` as the pre-change reference. Open gates remain explicit below.

| Phase | Verified in this batch | Outstanding acceptance work |
| --- | --- | --- |
| P00 | Clean Linux rebuild and hover match, V8 preflight, motor replay, room flight through rest, command gap and touchdown. [Parameters and reproduction](baseline.md) | Confirm supported Windows build and investigate three trajectory hashes. |
| P01 | Optional sensor acquisition and delivery ticks, hold and reset behavior, display-rate comparison and clock session guard. | Integrate the guard with an external consumer and test live camera synchronization and SITL. Verify vertical datum. |
| P02 | Rigid-body integration, spin, synthetic skid and four-pad drops, a 2 cm obstacle, doorway tests and V8 range checks in Rapier. | Check mass and inertia against a measured vehicle, restitution and contact energy, loaded landing gear and rotor contacts. Repeat with calibrated parameters. |
| P09 | Selectable world, 1,075 oriented boxes and 165 cylinders. Real sidecar registered contact with Engineering roof 415 from the TypeScript export. Unreal source accepts the optional level and has a collision fallback. | Build, import, cook and launch Unreal 5.6. Measure seven camera registrations and latency. The authored assets are separate. |
| P11 | One matched ENG7 still pair from the original V8 scene. | Verify all seven views, glass, signs, stair and landscaping geometry with references and new collision checks. |
| P03–08, P10, P12–15 | No completed phase in this batch. | Follow the plan in order. P16 and P17 remain optional. |

### P00 · Repeated flight and command gap

![Same simulated gap with last climb retained or a timed switch to Hold](evidence/P00-command-gap.png)

The benchmark lost 50 source packets over one second. Peak centre-of-mass height through recovery was 2.489 m with the last climb held and 1.947 m with a 200 ms timeout. Both landed. This tests two harness policies on the same engine. The four 27.5 s flights produced identical traces within each policy across different step batching. [Report](evidence/P00-flight.json) · [Prior hover plot](evidence/P00.png) · [Clean hover](evidence/P00-clean.json). All 1,001 × 118 hover values still matched and the synthetic rotor replay remains in `alamein_replay.rs`.

### P01 · Sensor delivery

![Logging time versus acquisition and delivery ticks](evidence/P01-sensor-timing.png)

Each flight recorded 138 distinct GPS acquisitions and 688 barometer acquisitions. The first GPS fix was taken at 1 ms, delivered at 71 ms and visible in the 100 Hz log at 80 ms. A separate one-second sidecar replay at simulated 30 and 144 Hz display schedules preserved GPS values and final hash. Session rejection was tested at the clock boundary. [Protocol and tests](baseline.md#sensor-timing--t014).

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
| Python preflight and comparison suite with V8 kit | 13 passed |
| Offline WebGL 2 smoke test | Three views, seven stations, hall and reset coordinates, phone layout passed |
| Rust workspace including autopilot | 364 passed, 2 failed, 6 ignored |
| Vitest | 1,236 passed, 2 failed |
| Repository-wide ESLint | 25 existing errors in the original documentation scripts |

Both before and after, the two vertical 4.7 Rust hashes and the Vitest `com_offset` hash failed on Linux. The fourth failure is platform-specific. In a disposable checkout, `npm run notices` included Linux `unescaper@0.1.10` and the unchanged notices suite passed 7/7. The checked-in notice file and reference hashes remain unchanged. The 25 documentation lint errors are from checkpoint 01.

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

1. Compare Windows and Linux trajectories at the first diverging tick before changing any hash. Keep generated platform notices separate.
2. Connect a simulated sensor consumer to the session guard, exercise delayed and reordered delivery across resets, then measure P02 contact energy and landing rebound.
3. Keep closed-loop firmware, measured-airframe, Unreal and real-world validation gates open. Publish matched evidence for each completed phase.
