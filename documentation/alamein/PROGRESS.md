# New Alamein · Research checkpoint 08

[الخطة ومعايير القبول](Blaze_Alamein_Final_Plan.md) · [Quad X and flight test](baseline.md) · [Baseline tools](../../scripts/alamein/baseline/README.md) · [Frame contract](../../simulation-engine/alamein-contract/README.md) · [Unreal handoff](../../scripts/alamein/unreal/README.md)

## جرّبها من الصفر

1. استخدم نسخة المصدر من `main`. ثبّت متطلبات التطوير في [دليل المشروع](../../README.md) وشغّل `npm ci` في جذر المشروع.
2. لمعاينة سريعة شغّل `node scripts/alamein/viewer/build.mjs Blaze_Alamein_3D.html`. افتح الملف في متصفح يدعم WebGL 2. اختار **Campus** للحرم و**Engineering** للمبنى و**Cutaway** للدور الأرضي. اضغط على المحطات السبع من البسطة لحد بهو الطيارة. الخط بيوصل نقاط مرجعية، ولسه ما طيّرناش عليه درون ذاتي.
3. لتجربة المحاكي نفسه شغّل `npm run dev` بعد تثبيت Rust. افتح مشروع رباعي جاهز للطيران. من **Flight → Setup → World** اختار **AAST New Alamein**. نقطة البداية التجريبية في الساحة على بُعد 10 متر من أول درج هندسة. جرّب التحويم بالتحكم الداخلي قبل تشغيل أي طيار آلي.
4. لتجربة محرك الهبوط البحثي شغّل `cargo fetch --locked --manifest-path simulation-engine/Cargo.toml` ثم `npm run engine:research` مع Python 3.12+. [التشغيل وقراءة النتائج](rigid-body.md).
5. المجسّمات الملوّنة بتمثل حدود التصادم. العارض بيستخدم نفس بيانات V8. خامات Blender تحت الدراسة وتشغيل خريطة Unreal الكاملة لسه محتاج استيراد وتجربة.

![Ground floor cutaway and seven nominal study stations](evidence/Engineering-cutaway.jpg)

## Implementation and evidence

Reference `b7077ef` · baseline tools `326e6dc` · engine and app `e687091`. Checkpoint 08 builds on `327f2c5`. The checked-in dependency pins and default contact solver remain unchanged.

| Phase | Verified so far | Outstanding acceptance work |
| --- | --- | --- |
| P00 | Clean Linux rebuild and hover match, V8 preflight, motor replay, room flight through rest, command gap and touchdown. [Parameters and reproduction](baseline.md) | Confirm supported Windows build and investigate three trajectory hashes. |
| P01 | Acquisition and delivery ticks, per-channel cursor, delayed and reordered sidecar GPS across resets. | Adopt the cursor in external clients. Test camera synchronization, SITL and vertical datum. |
| P02 | **Passed for the 1 kHz research profile on Linux.** [Run and inspect A02.1–5 and T02.1–5](rigid-body.md). | Stock K4, off-rate landing failures, measured airframe data, Windows and desktop launch remain outside this qualification. |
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

### P02 · Rigid bodies and landing

| Before · stock | After · research |
| --- | --- |
| [![Stock landing measurements](evidence/P02-before.png)](evidence/P02-before.png) | [![Research landing measurements](evidence/P02-after.png)](evidence/P02-after.png) |

[Acceptance report](evidence/rigid-body.csv) · [Rate and pass sweep](evidence/P02-rates.csv) · [Cost and error](evidence/P02-convergence.png) · [Friction and pad order audit](contact-audit.md) · [Earlier controls](landings.md)

- The 32-pass last-substep solver passed all four reference landings and 24/24 pad orders. Box rebound went from 65.69 to 119.26 mm against a 120 mm target. Upright pad drift was at most 4.50 mm. The pitched drop peaked at 9.06° and drifted 59.40 mm. Earlier CPU cost was 1.92× stock.
- Loaded and unloaded gear settled on four synthetic surfaces. The rigid rotor envelope detected the offset doorway strike at 1, 5 and 10 m/s and cleared the centred doorway. [Point impulses](evidence/P02-hits.csv) · [CCD control](evidence/P02-ccd.csv).
- Outside 1 kHz, three upright drops missed the height bound at 250 Hz and the pitched drop overturned at 2000 Hz. The standard engine retains its [stock K4 findings](evidence/P02-rebound.csv). Keep the 4° downward Engineering beam from the [geometry study](evidence/P02.png) for P05. It hit the wing at 0.898 m where the horizontal scan missed it.

### P11 · Engineering study

| Before · V8 | After · lighting and surface study |
| --- | --- |
| ![ENG7 before](evidence/ENG7-before.jpg) | ![ENG7 after](evidence/ENG7-after.jpg) |

[Rebuild in Blender](../../scripts/alamein/engineering/README.md) · [Camera, lighting and original PNG hashes](evidence/ENG7-settings.json). Both JPEG previews use the same ENG7 camera. Landscaping and illumination remain provisional. The additions are local to the offline Blender render.

## Test record

Linux x86-64, Node 24, Rust 1.100.1, Rapier 0.36.1. Windows and Unreal runtime checks remain open. Visual evidence and frontend build checks below carry over from checkpoint 02.

| Check | Result |
| --- | --- |
| Production build (checkpoint 02), current TypeScript and ESLint on new JS | Passed |
| Python preflight and comparison suite with V8 kit | 13 passed |
| Offline WebGL 2 smoke test | Three views, seven stations, hall and reset coordinates, phone layout passed |
| Rust workspace including autopilot | 383 passed, 2 pre-existing failures, 9 ignored on the default engine. The three opt-in P02 tests ran separately in release mode. |
| P02 qualification | 59 passed rows and 12 off-rate rows disclosed. All 112 sweep cases reproduced. The comparison pair matched byte-for-byte. Seven corrupted inputs were rejected. |
| Research executable | Repeated drop and hover matched. The app self-checks for balanced hover, sensor log and roll step matched all three references on both engines. |
| Vitest (checkpoint 08) | 1,236 passed, 2 failed with two workers. |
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
python3 -B scripts/alamein/benchmarks/contact_audit.py --out ../contacts
npm run test:rigid-body -- --out ../rigid-run
# Optional on Unix
python3 -B scripts/alamein/benchmarks/contact_cost.py --out ../contacts
```

## Next supervised batch

1. P03 A03.1 · Export one reference Quad X in SI with rotor arms, axes, spin signs, channel order, command and RPM limits, payload and value sources. Verify against the workshop and engine before fitting motor curves.
2. Keep P00 and P01 cross-platform hashes, sensor clients, camera timing and closed-loop tests open. Expand contact support only after investigating off-rate failures.
