# New Alamein · Research checkpoint 06

[الخطة ومعايير القبول](Blaze_Alamein_Final_Plan.md) · [Quad X and flight test](baseline.md) · [Baseline tools](../../scripts/alamein/baseline/README.md) · [Frame contract](../../simulation-engine/alamein-contract/README.md) · [Unreal handoff](../../scripts/alamein/unreal/README.md)

## جرّبها من الصفر

1. استخدم نسخة المصدر من `main`. ثبّت متطلبات التطوير في [دليل المشروع](../../README.md) وشغّل `npm ci` في جذر المشروع.
2. لمعاينة سريعة شغّل `node scripts/alamein/viewer/build.mjs Blaze_Alamein_3D.html`. افتح الملف في متصفح يدعم WebGL 2. اختار **Campus** للحرم و**Engineering** للمبنى و**Cutaway** للدور الأرضي. اضغط على المحطات السبع من البسطة لحد بهو الطيارة. الخط بيوصل نقاط مرجعية، ولسه ما طيّرناش عليه درون ذاتي.
3. لتجربة المحاكي نفسه شغّل `npm run dev` بعد تثبيت Rust. افتح مشروع رباعي جاهز للطيران. من **Flight → Setup → World** اختار **AAST New Alamein**. نقطة البداية التجريبية في الساحة على بُعد 10 متر من أول درج هندسة. جرّب التحويم بالتحكم الداخلي قبل تشغيل أي طيار آلي.
4. المجسّمات الملوّنة بتمثل حدود التصادم. العارض بيستخدم نفس بيانات V8. خامات Blender تحت الدراسة وتشغيل خريطة Unreal الكاملة لسه محتاج استيراد وتجربة.

![Ground floor cutaway and seven nominal study stations](evidence/Engineering-cutaway.jpg)

## Implementation and evidence

Reference `b7077ef` · baseline tools `326e6dc` · engine and app `e687091`. Checkpoint 06 builds on `1dbe673`. The simulator and its locked dependencies are unchanged.

| Phase | Verified so far | Outstanding acceptance work |
| --- | --- | --- |
| P00 | Clean Linux rebuild and hover match, V8 preflight, motor replay, room flight through rest, command gap and touchdown. [Parameters and reproduction](baseline.md) | Confirm supported Windows build and investigate three trajectory hashes. |
| P01 | Acquisition and delivery ticks, per-channel cursor, delayed and reordered sidecar GPS across resets. | Adopt the cursor in external clients. Test camera synchronization, SITL and vertical datum. |
| P02 | Integration, spin, per-point impulses, four rigid landing surfaces, skid and four-pad drops, thin wall, doorway and V8 rays. | Production K4 rebound, mixed contacts, measured inertia, loaded gear, rotor contacts and consolidated `rigid-body.csv`. |
| P09 | Selectable world, 1,075 oriented boxes and 165 cylinders. Real sidecar registered contact with Engineering roof 415 from the TypeScript export. Unreal source accepts the optional level and has a collision fallback. | Build, import, cook and launch Unreal 5.6. Measure seven camera registrations and latency. The authored assets are separate. |
| P11 | One matched ENG7 still pair from the original V8 scene. | Verify all seven views, glass, signs, stair and landscaping geometry with references and new collision checks. |
| P03–08, P10, P12–15 | No completed phase yet. | Follow the plan in order. P16 and P17 remain optional. |

### P00 · Repeated flight and command gap

![Same simulated gap with last climb retained or a timed switch to Hold](evidence/P00-command-gap.png)

The benchmark lost 50 source packets over one second. Peak centre-of-mass height through recovery was 2.489 m with the last climb held and 1.947 m with a 200 ms timeout. Both landed. This tests two harness policies on the same engine. The four 27.5 s flights produced identical traces within each policy across different step batching. [Report](evidence/P00-flight.json) · [Prior hover plot](evidence/P00.png) · [Clean hover](evidence/P00-clean.json). All 1,001 × 118 hover values still matched and the synthetic rotor replay remains in `alamein_replay.rs`.

### P01 · Sensor delivery

![Logging time versus acquisition and delivery ticks](evidence/P01-sensor-timing.png)

Each 27.5 s flight recorded 138 GPS and 688 barometer acquisitions. The first fix was taken at 1 ms, delivered at 71 ms and visible at 80 ms. [Protocol](baseline.md#sensor-timing--t014).

![Before and after enabling the GPS cursor on the same queue](evidence/P01-queue.png)

In separate one-second host tests at 30 and 144 Hz batching, each run kept 5 fixes and skipped 925 held rows. Full GPS altitude traces and final hashes matched. At tick 1,000 a second test client drained [seven deliberately reordered packets](evidence/P01-queue.csv). The cursor applied ticks 201, 401 and 801, skipped two older fixes and one duplicate, and rejected the old session. The before panel applies every arrival in the harness. No firmware or application defaults changed.

### P01 · Engineering location

![Counterfactual legacy conversion and current anchor](evidence/P01.png)

The old build had no Alamein option. The left panel demonstrates the error **if** campus ENU were interpreted as the legacy world frame. First stair ENU (429.1924, 105.1165, 0) becomes NED (105.1165, 429.1924, 0) in metres. The ground launch point (437.76407, 99.96612) uses an estimated façade normal. The V8 origin (30.828385, 28.880146) is approximate. Zero altitude is a placeholder. Set a consistent origin in the selected flight stack before interpreting global positions.

### P02 · Controlled configuration comparisons

![Free-fall integration and landing results](evidence/P02.png)

At 1 kHz the simulated free-fall position error after one second was 1.226 mm. The rate sweep changes the integration step within one build. In the atrium at local Z = 1.79 m, the closest of 720 horizontal beams was 2.612 m away. An extra left beam pitched down 4° hit the wing proxy at 0.898 m. Include this height in the future 3D sensor tests. A horizontal-only scan can miss the wing. These are measurements of simplified simulation geometry.

### P02 · Rebound remains open

![Matched stock and experimental solver drops through rest](evidence/P02-landings.png)

[Reproduce the landings](landings.md) · [Ten trajectories](evidence/P02-landings.csv) · [First-impact replay](k4-sweep.md) · [Impulses and surfaces](contact-trace.md) · [K4 diagnosis](../validation/k4-rebound.md)

- **Stock** fails [four original checks](evidence/P02-rebound.csv). The box and skid miss 120 mm ±2%, the skid moves during 194 landed ticks and the pads return 25.75% of incident energy against a 25.64% limit. The box, skid and pitched assembly also tilt through 90°.
- **Isolated build** runs 32 coupled passes at successive impacts. Vertical first apices are 119.24–119.26 mm. All five cases including the slide and pitched drop have zero moving or unsupported landed ticks. Four-pad drift drops from 3.11 to 2.80 mm at [64 passes](evidence/P02-landings-64.csv), but slide rest starts 55 ms later. No production rollout or phase closure.
- **Controls** include the ordinary K4 drop test, matching pre-impact trajectories and 1,000 identical zero-restitution state hashes. Two runs produced byte-identical motion CSVs, summary CSVs and plots. The separate [floor tests](evidence/P02-surfaces.csv) remain synthetic rigid surfaces.

### P11 · Engineering study

| Before · V8 | After · lighting and surface study |
| --- | --- |
| ![ENG7 before](evidence/ENG7-before.jpg) | ![ENG7 after](evidence/ENG7-after.jpg) |

[Rebuild in Blender](../../scripts/alamein/engineering/README.md) · [Camera, lighting and original PNG hashes](evidence/ENG7-settings.json). Both JPEG previews use the same ENG7 camera. Landscaping and illumination remain provisional. The additions are local to the offline Blender render.

## Test record

Linux x86-64, Node 24, Rust 1.100.1, Rapier 0.36.1. Windows and Unreal runtime checks remain open. Visual evidence and frontend build checks below carry over from checkpoint 02.

| Check | Result |
| --- | --- |
| Production build, TypeScript, ESLint on the changes | Passed |
| Python preflight and comparison suite with V8 kit | 13 passed |
| Offline WebGL 2 smoke test | Three views, seven stations, hall and reset coordinates, phone layout passed |
| Rust workspace including autopilot | 375 passed, 2 pre-existing failures, 6 ignored. All 9 stock contact tests passed. |
| Repeated landings | 32 and 64 passes met the strict candidate checks. 25,000 motion samples per comparison. Six malformed or mismatched inputs rejected. |
| Vitest (checkpoint 04) | 1,236 passed, 2 failed with two workers. |
| Repository-wide ESLint | 25 existing errors in the original documentation scripts |

Both before and after, the two vertical 4.7 Rust hashes and the Vitest `com_offset` hash failed on Linux. The fourth failure is platform-specific. In a disposable checkout, `npm run notices` included Linux `unescaper@0.1.10` and the unchanged notices suite passed 7/7. The checked-in notice file and reference hashes remain unchanged. The 25 documentation lint errors are from checkpoint 01.

### Reproduce from the repository root

Use a second checkout at `b7077ef` as `$BASE`. Build both with `npm run engine:build` after installing dependencies. Use a fresh output directory for each run. Use Python 3.10+ and Matplotlib for the plots. The landing experiment requires Python 3.12+ and the locked Rapier crate cached by Cargo. Add `--strict` to `queue_rebound.py` to exit 1 on any open rebound check. Run [the kit checks](../../scripts/alamein/baseline/README.md) separately with the extracted V8 kit.

```sh
npm run typecheck
npm run build
npm test -- --maxWorkers=2
cargo test --manifest-path simulation-engine/Cargo.toml --workspace --features engine-host/autopilot --locked --no-fail-fast
node scripts/alamein/viewer/build.mjs ../Blaze_Alamein_3D.html
node scripts/alamein/viewer/test.mjs ../Blaze_Alamein_3D.html
python3 -B scripts/alamein/baseline/capture_pair.py --repo "$BASE" --out ../before
python3 -B scripts/alamein/baseline/capture_pair.py --repo . --out ../after
python3 -B scripts/alamein/benchmarks/p00_p01.py ../before ../after
python3 -B scripts/alamein/benchmarks/p02.py
python3 -B scripts/alamein/benchmarks/queue_rebound.py --out ../measurements
python3 -B scripts/alamein/benchmarks/contact_trace.py --out ../contact-study
python3 -B scripts/alamein/benchmarks/k4_sweep.py --out ../k4
python3 -B scripts/alamein/benchmarks/landing_study.py --out ../landings --strict
```

## Next supervised batch

1. Check resting and bouncing contacts in the same SIMD batch and verify tangential warm-start limits. Vary pad order to isolate drift, then measure timestep sensitivity and CPU cost.
2. Compare Windows and Linux trajectories at the first diverging tick before changing any hash. Keep platform notices separate.
3. Verify external camera timing, closed-loop simulation and measured-airframe parameters before phase closure.
