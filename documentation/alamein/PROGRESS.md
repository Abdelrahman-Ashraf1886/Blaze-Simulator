# New Alamein · Research checkpoint 31

[الخطة ومعايير القبول](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/ad35d57eecd8be1f91b923d670dafafc668dc1a3/documentation/alamein/Blaze_Alamein_Final_Plan.md) · [Quad X and flight test](baseline.md) · [Baseline tools](../../scripts/alamein/baseline/README.md) · [Frame contract](../../simulation-engine/alamein-contract/README.md) · [Unreal handoff](../../scripts/alamein/unreal/README.md)

<a id="checkpoint-31"></a>
## Checkpoint 31 · Campus kit, moving buses and students · 24 December 2026

- [Campus kit](../../scripts/alamein/world/v9/kit/README.md): 44 repeated parts from facade photos, and the V9 campus built from them in Blender. Not connected to flights, and no Unreal work.
- [Campus traffic](movers.md#campus-traffic): three repeatable levels with up to 4 buses and 44 students, solid in the engine and seen by range and LiDAR. Shown in the lightweight preview only.
- Ground truth, scoring and a 40-case benchmark for avoidance. The best built-in policy still collides in 16 of 40, 8 of them with the 10 bus conflicts.

<a id="checkpoint-30"></a>
## Checkpoint 30 · What software could still close in P00 to P08 · 24 December 2026

| Phase | Added and verified | Still open, and what it needs |
| --- | --- | --- |
| P00 | [Windows installer built and its engine tested](known-issues.md) on GitHub. | T00.2, `A00.2` and `A00.3`: the V8 authoring kit. |
| P01 | [Camera schedule, height reference and noise per vehicle](frames-and-time.md). `A01.2`, `A01.4` and `A01.5` ticked. | A survey for exact height. |
| P05 | Camera triggers on the live ROS 2 graph, 300 of 300. `A05.2` and `A05.6` ticked. | An ordinary GPS receiver still fails one seed. RTK passes. A physical sensor log. |
| P06 | Regression only. | Boards for `A06.8` to `A06.11`. |
| P07 | [Landing within 0.01 m in 6 m/s wind](gps-aided.md#landing-in-wind-after-gps-is-lost-for-good) after GPS is lost, with an external position sensor. | Without such a sensor it still drifts 9.7 m. Hardware handover. |
| P08 | Regression only. | T08.1 to T08.5: one real aircraft and a bench. T08.8: a manufactured board. |

The [component library](../component-library.md) reads current prices from the shops, and a stereo camera is drawn with two lenses at its real spacing.

Verification on Linux x86-64: 511 tests passed in each of the stock and desktop Rust suites, with nine optional ones ignored. Vitest passed 1,391 tests. The Python benchmark, baseline and ROS suites and the sensor and firmware replays passed, with the V8 kit test skipped. The ten desktop component and workshop tests passed with a 40 s wait per check; the other desktop tests were not repeated. The live shop pages could not be reached from the test host, so the price refresh was tested on recorded formats. Unreal was not run. The Windows installer and the Linux AppImage were built from `44192e8` on GitHub.

<a id="checkpoint-29"></a>
## Checkpoint 29 · New physics on by default, P00 to P08 follow-up · 24 December 2026

The app now flies with ESC timing, rotor airflow, campus airflow and PCB heating on. **Flight → Setup** has a switch for each. A raw engine request without these fields is unchanged, bit for bit.

| Phase | Added and verified | Still open |
| --- | --- | --- |
| P03 | ESC delay and ramp in flights, scenarios and step tests. All three ready-made drones pass every scenario they can run. | Values are assumed. Bench calibration. |
| P04 | [Wall pull and neighbouring rotors](airflow.md#walls-and-neighbouring-rotors). Propeller curve scaled to the fitted propeller. | No effect is validated on the aircraft. |
| P05 | [RTK receiver and correct GPS accuracy for PX4](sensors.md#time-correlated-gnss-and-stock-px4). The failed seed drifts 0.11 m with RTK, limit 0.20 m. | With an ordinary receiver that seed still fails, 2.25 m against 1.95 m. No physical sensor log. |
| P07 | [Wind, warm restart and a faster warm-up](gps-cold-start.md#wind-and-a-warm-restart). | Landing without GPS in 6 m/s wind is still 9.7 m away. Hardware handover. |
| P08 | [Sensitivity on three closed-loop manoeuvres and thirteen parameters](sim-to-real.md). | T08.1 to T08.5 and T08.8 need the aircraft, a bench and a manufactured board. |

Verification on Linux x86-64: 509 tests passed in each of the stock and desktop Rust suites, with nine optional ones ignored. Vitest passed 1,366 tests. The Python suites passed. The desktop flight and scenario tests pass when each check may wait 40 s, because the software renderer here is slow. At the normal 5 s wait some fail, also on the previous revision. Windows and Unreal were not run.

| Before | After |
| --- | --- |
| ![P05 before](evidence/P05-round3-before.png) | ![P05 after](evidence/P05-round3-after.png) |
| ![P04 before](evidence/P04-round3-before.png) | ![P04 after](evidence/P04-round3-after.png) |
| ![P07 before](evidence/P07-round3-before.png) | ![P07 after](evidence/P07-round3-after.png) |

<a id="checkpoint-28"></a>
## Checkpoint 28 · P00 to P08 on 24 December 2026

Software work that needs no hardware. Every new effect is opt-in and existing defaults keep their traces. P09 was not touched.

| Phase | Added and verified | Still open |
| --- | --- | --- |
| P00 | Fresh-clone rebuild. Hover and command-gap traces match the previous revision bit for bit. [Version manifest](evidence/P00-round2-manifest.json) and [known issues](known-issues.md). | T00.2 needs the V8 authoring kit. Supported Windows build. |
| P01 | [Frames, time and replay](frames-and-time.md). 60,000 steps gave 1,800 capture requests within 0.667 ms on the real session. Late requests of a replaced flight are refused in the desktop. | Site elevation survey. No component schedules captures yet. |
| P02 | Regression only. | None in software. |
| P03 | [ESC delay, slew and idle](propulsion.md#esc-conditioning-in-a-live-flight) in a live flight session. | App control. Bench calibration. |
| P04 | [Wind shelter for 18 buildings](airflow.md) and thrust against airspeed from published propeller data. Held-out C_T error fell from 0.0815 to 0.0041 on the same propeller. | Wall and rotor interaction. No effect is validated on the aircraft. |
| P05 | [Time-correlated GNSS](sensors.md#time-correlated-gnss-and-stock-px4). PX4 with stock GNSS checks refused the old model and flies the new one. [Live ROS 2 graph](sensors.md#live-graph-check) with record and replay. | One of three seeds exceeded the frozen wander limit. No physical sensor log. |
| P06 | [Betaflight and INAV fly closed loop](firmware-support.md) on five seeds. A wrong pitch gyro sign in the older stand test was corrected. A C/C++ stabiliser and ESP32 images on an emulated chip. | All tests on physical boards. |
| P07 | Regression only. | Hardware handover. Wind and hot restart with the thermal profile. |
| P08 | [Copper heating in flight](board-power.md#copper-heating-in-flight) and a [field kit](field-kit.md). | T08.1 to T08.5 and T08.8 need the aircraft, a bench and a manufactured board. |

Verification on Linux x86-64: 502 tests passed in each of the stock and desktop Rust suites, with nine optional ones ignored. Vitest passed 1,346 tests. The 79 benchmark tests and the ROS bridge, baseline and firmware Python suites passed, with the V8 kit test skipped. TypeScript and lint passed. Electron end-to-end tests, Windows and Unreal were not run.

| Before | After |
| --- | --- |
| ![P05 before](evidence/P05-round2-before.png) | ![P05 after](evidence/P05-round2-after.png) |
| ![P06 before](evidence/P06-round2-before.png) | ![P06 after](evidence/P06-round2-after.png) |
| ![P04 before](evidence/P04-round2-before.png) | ![P04 after](evidence/P04-round2-after.png) |
| ![P08 before](evidence/P08-round2-before.png) | ![P08 after](evidence/P08-round2-after.png) |

<a id="checkpoint-27"></a>
## Checkpoint 27 · Independent checks on 23 December 2026

| Phase | Evidence from this revision | Limits that still apply |
| --- | --- | --- |
| P07 | [Four drift controls and an aided repeat](gps-aided.md) on ArduCopter 4.7.3. Simulated Vicon held 0.08536 m RMS error during an 18 s GPS interruption. | Linux SITL scope only. Default GPS-only touchdown remained 10.10 m off on average. The harness switches source. Hardware handover is unverified. |
| P08 | [Live PCB losses](board-power.md) on one shared ESC feed. [Measured charge comparison](external-power.md) passed 13 of 13 evaluation flights. [Six TI measurements](board-bench.md) tested the constant-efficiency converter. | Only 3 of 13 flights passed both [speed-to-force limits](sim-to-real.md). Matched airframe, manufactured board, temperature and uncertainty evidence remain open. |
| P09 | [Windows qualification runner](ue-qualification.md), 63 FBX round trips and verified 1,240-obstacle identity. Blender and the desktop use the same wing revision. | Linux preflight stopped before the UE build. No cooked UE map, camera capture, frame-time or streaming result. Rust/Rapier still owns physics. |
| P11 | [Eight surface discrepancies corrected](engineering-probes.md). Seven flights passed at a 0.8 m/s limit. [Photo studies](photo-check.md) and [46 exposure pairs](lighting-pass.md) reproduced. | Faster wing stop failed at 1.5 m/s. ENG2 and ENG4 exceed 3% on withheld points. Intrinsics and physical dimensions remain estimates. |
| P13 | [1,041.134 m desktop flight](campus-flight.md), 29 arrivals, zero obstacle contacts and 12 fence checks. | Truth feedback with all geometry loaded. Portal stations are estimates until the V8 CSV is available. [Survey control](campus-survey.md) and real net returns remain missing. |

### Verification

The two standard Rust suites each passed 454 tests with nine optional diagnostics excluded by default. All nine passed in a separate stock release run, including the 24 pad orderings, 16 landing cases and Workshop inertia export. The optional stock results do not qualify the patched desktop solver. Vitest passed 1,335 tests. TypeScript and lint passed. Independent Python runs passed 55 benchmark tests, 33 campus tests and 21 Unreal integration tests outside the editor. The opt-in Windows viewer test skipped on Linux.

To repeat the optional stock checks, install the Node dependencies and run the following in the repository root.

```sh
cargo test --locked --release --manifest-path simulation-engine/Cargo.toml -p engine-core \
  --lib --test alamein_inertia --test alamein_contacts -- --ignored --nocapture --test-threads=1
```

Three Electron PCB workflows passed under Xvfb, including an Altium HiFive1 board. The test host blocked the single-instance socket, so the temporary bundle returned success for that lock in the isolated test profile. The original bundle was restored and compared byte for byte. This run does not qualify the lock itself.

## جرّبها من الصفر

1. استخدم نسخة المصدر اللي فيها التعديلات المطلوبة. ثبّت متطلبات التطوير في [دليل المشروع](../../README.md) وشغّل `npm ci` في جذر المشروع.
2. لمعاينة سريعة شغّل `node scripts/alamein/viewer/build.mjs Blaze_Alamein_3D.html`. افتح الملف في متصفح يدعم WebGL 2. اختار **Campus** للحرم و**Engineering** للمبنى و**Cutaway** للدور الأرضي. اضغط على المحطات السبع من البسطة لحد بهو الطيارة. الخط بيوصل نقاط مرجعية، ولسه ما طيّرناش عليه درون ذاتي.
3. لتجربة المحاكي نفسه شغّل `npm run dev` بعد تثبيت Rust وPython 3.12+. افتح مشروع رباعي جاهز للطيران. من **Flight → Setup → World** اختار **AAST New Alamein**. نقطة البداية التجريبية في الساحة على بُعد 10 متر من أول درج هندسة. جرّب التحويم بالتحكم الداخلي قبل تشغيل أي طيار آلي.
4. لاختبار المحرك من غير واجهة استخدم `npm run engine:build`. بعد تثبيت Matplotlib شغّل `npm run test:propulsion` لإنتاج قياسات الدفع والبطارية. [الدليل](propulsion.md).
5. لتجربة P04 **Campus airflow** شغّال تلقائيًا في عالم العلمين. حدّد الرياح وفعّل **Ground effect** عند اختبار الأسطح. [طريقة التجربة والقياسات](airflow.md).
6. لتجربة الحساسات شغّل `npm run test:sensors` بعد بناء المحرك. [الملفات والتشغيل والنتائج](sensors.md).
7. لتجربة متحكم مستقل شغّل `npm run test:firmware` بوجود مترجم C++11. [مصفوفة الأنظمة](firmware-support.md) · [دليل التوصيل](../../scripts/alamein/firmware/README.md).
8. على ويندوز، اتبع [خطوات بناء خريطة Unreal](../../unreal-renderer/README.md#build-the-aast-new-alamein-campus) واختار **High** في **Graphics** مع كاميرا **Follow** أو **Onboard**. للمراجعة السريعة من غير نسخة Unreal اختار **Low**. لسه محتاجين نجرب الخريطة بعد تجهيزها في المحرر.

![Ground floor cutaway and seven nominal study stations](evidence/Engineering-cutaway.jpg)

## Checkpoint 26 · A separate Unreal scene for New Alamein

[Scene, sources, measurements and remaining checks](unreal-campus.md) · [UE build](../../unreal-renderer/README.md#build-the-aast-new-alamein-campus) · [PCB study](board-power.md) · [ArduCopter](arducopter-square.md)

Blender generated 63 visual mesh groups from the registered V8 layout and nine new Engineering reference photos. Reopening every FBX checked the unit conversion, material slots and route sightlines. The new editor commandlet builds the level requested by the Windows viewer. We still need a UE 5.6 build, cook, GPU captures and surface registration. The older Three.js view remains available for preview and replay.

![Engineering in Blender, from the entrance to the aircraft hall](evidence/P11-engineering.jpg)

On Linux the stock and desktop engine suites each passed 446 tests with nine ignored diagnostics. The two K4 failures below refer to earlier checkpoints. Corrected conformance tests compare each solver with its own independent formulation. All 1,333 Vitest tests, the TypeScript checks, ESLint and the production build passed. Seven live ArduCopter SITL trials included battery-triggered LAND. Three Electron board tests ran under a virtual display with the single-instance lock result simulated in the test bundle. No production lock change was needed.

## Checkpoint 25 · A recognisable campus

The Flight page and recording replay now draw the Alamein world as buildings, coaches and people instead of plain boxes. The geometry is generated by [alamein-look.ts](../../src/domain/alamein-look.ts) from the V8 colliders and the details stated in the plan and in the ENG7 render. All 1,240 colliders keep their position, size and yaw, and added detail stands out by at most 3 cm. Physics is unchanged.

| Part | Source |
|---|---|
| Positions, sizes and headings, 22 coaches | V8 colliders |
| Engineering: five glazed rows 3.90 m apart, 25.86 m tower, stairs | Plan and ENG7 render |
| Colours, trim, coach design, people, and windows on every other building | Estimates, listed in `ALAMEIN_ESTIMATED` |

Construction zones have no windows. Roads, signs and trees are not drawn because no measurements for them are in the repository. Replay uses this look only if the recording holds the unchanged campus.

The V8 authoring kit (`AAST_Alamein_V8.zip`) and `Blaze_Alamein_Starter.zip` are named in the plan but are not in the repository, so none of their models, textures or photos are used. **P11 and P13 stay open.**

![Six views of the campus](evidence/P13-campus-look.png)

## Checkpoint 24 · Moving out of the way

The drone can now [move out of the way](navigation.md#evasion-in-declared-pose-replay) when stopping is not enough, using LiDAR only. On [12 unseen cases](scenarios.md#evasive-moves-on-unseen-cases) on the engine, collisions fell from 6 with early braking to 1. The policy is selected with `--motion evade` and is not the default.

**T14.2 and T14.5 still fail.** The reversing bus and the sudden runner still hit the drone. An offline bound shows neither was avoidable from the first usable track. A head-on person on the reversed route also hits it. Three escapes passed within 0.14 m. Compared with early braking, one library case now stops safely instead of finishing.

![Smallest gap in the 12 unseen cases](evidence/P14-evasive-gaps.png)

## Checkpoint 23 · Moving bus in the app, GPS drift and a ten-minute run

The Flight page can now show [a moving bus and two walkers](movers.md#flight-page) in the Alamein world. They act on the drone through the engine. Recording replay shows them too.

![The bus and walkers at about 5 s and 9 s of one flight](evidence/P14-flight-movers.png)

The P07 logs point to a likely cause for the [GPS-loss landing drift](arducopter-square.md#where-the-drift-comes-from), a gyro drift that SITL adds by default. A repeat flight with that setting at zero is still needed.

![Tilt error and distance from the hover point after GPS loss](evidence/P07/gps/drift-cause.png)

The headless engine completed [ten simulated minutes](release-matrix.md#ten-simulated-minutes) with the 16-channel LiDAR and no memory growth. T15.2 also needs real-time pacing and cameras, so it stays open.

![Memory and speed over ten simulated minutes](evidence/P15-ten-minutes.png)

## Checkpoint 22 · Predicting moving obstacles

A tracker estimates mover speed from LiDAR returns only. The drone can then brake early, wait, continue or back up along its checked path. Six extra cases were written after the method was frozen. On the engine, collisions in the 16 cases fell from 9 to 3. There were no false stops in 228 static and weather sweeps. Repeat runs gave identical hashes.

**T14.2 and T14.5 still fail.** The reversing bus, a sudden runner and a box moving along the route still hit the drone, twice after it had stopped. One paused crossing now ends in a safe stop where the older method finished.

![Smallest gap with and without prediction](evidence/P14-prediction-gaps.png)

![Drone progress for a steady walker and a sudden runner](evidence/P14-prediction-timeline.png)

## Checkpoint 21 · Moving obstacles, scenarios and headless speed

[Timed movers](movers.md) act on contacts, rotor loads, range and LiDAR in the engine. The desktop suite has 444 passes, 9 ignored and the two known K4 failures.

![LiDAR hits on a bus as it leaves its parking place](evidence/P14-moving-bus.png)

The [scenario library](scenarios.md) replays ten cases with exact poses. **T14.2 and T14.5 fail.** Four mover cases end in a collision. The LiDAR sees every mover early, but the planner does not predict motion and brakes only when a mover touches the remaining path.

![Times from first LiDAR hit to braking and contact](evidence/P14-reaction-times.png)

The [headless benchmark](release-matrix.md) runs at 3.15 times real time with the 16-channel LiDAR and 35 times without LiDAR. Motors are idle and no viewer is included.

![Headless engine speed and memory](evidence/P15-headless-speed.png)

## Checkpoint 20 · Offline navigation and building register

The [P12 tools](navigation.md) build a 0.10 m voxel map from recorded scans, plan with unknown space blocked and judge clearance on the true colliders. With `scan-16` surveys declared on both sides of the Engineering wing, the path goes over it with 0.316 m judged clearance. With scans on one side only, the crossing is refused because the goal was never seen. The single-ring profile certifies no path. Poses are declared, nothing flew, and the guard is not connected to an autopilot.

The [P13 register](../../scripts/alamein/world/register.json) lists 28 buildings and accounts for all 36 collider zones. 19 buildings have no stated use, none has a review date, and `S4` and `Y` have no collision shape. The link between `Medical_1` to `Medical_4` and the medical complex is unconfirmed.

22 navigation tests and 6 register tests pass.

![Planned path over the Engineering wing](evidence/P12-wing-path.png)

![Building register on the campus model](evidence/P13-register-map.png)

## Checkpoint 19 · P10 scanning LiDAR and stereo calibration

[LiDAR format, results and ROS 2 use](lidar.md) · [Stereo rig](../../scripts/alamein/vision/rig-640.json) · [Control protocol 2](../../unreal-renderer/PROTOCOL.md)

![One LiDAR scan over the Engineering hall](evidence/P10-lidar-plan.png)

Rapier now produces a 16-channel scan on the simulation clock without a viewer. Each column uses the pose at its own time, and a beam without a return is kept apart from free space. The ROS 2 bridge converts scans to `PointCloud2` and can publish `/clock` and the LiDAR transform. An ideal 640 × 360 stereo rig with a 12 cm baseline has calibration, depth conversion and a check that both images share a step, session and calibration. The viewer opened for ArduCopter SITL now performs the P09 version and world check.

| Check on Windows x64 | Result |
| --- | --- |
| Vitest | 1,298 passed |
| Desktop engine | 6 new LiDAR tests and 2 new host tests passed, including all seven V8 stations. Two K4 tests failed with [the documented values](rigid-body.md) of the revised solver |
| ROS 2 conversion and stereo calibration | 5 and 7 Python tests passed. A real engine scan of the hall was decoded and plotted |
| Manifest and viewer protocol core | 14 Python tests passed, including the SITL session cases under MSVC |

No ROS 2 graph, Unreal build or live SITL viewer was run. Stereo has only been checked mathematically, without rendered images. T10.1 to T10.6 remain open as end-to-end tests.

## Checkpoint 18 · P09 renderer handshake and stable IDs

[Control protocol 2](../../unreal-renderer/PROTOCOL.md) · [Stable entity IDs](../../scripts/alamein/unreal/README.md#stable-runtime-ids)

The desktop and the local Unreal viewer now agree on a protocol version, project, session and collision revision before any pose is sent. A reconnecting viewer repeats the check and receives the full latest state first. The Alamein export uses the 64-character entity IDs from the manifest. Contact lists still show the V8 names. Both V8 digests below are unchanged.

| Check on Windows x64 | Result |
| --- | --- |
| Vitest | 1,293 passed, including loopback handshake, refusal, timeout and reconnect cases and Rapier contact on Engineering roof 415 by its new ID |
| Manifest | 11 Python tests passed, including legacy and entity IDs in a flight model |
| Viewer protocol core | 13 C++ groups passed under MSVC 14.44 with `/W4 /WX`. Digest text and SHA-1 match the desktop on a shared vector |

The Unreal code around that core was **not compiled or run**. This machine has no Unreal Engine and no V8 authoring kit. The desktop was tested against a scripted viewer. At this checkpoint the SITL viewer still used UDP version 1 without verification. T09.1 to T09.4 remain open.

## Checkpoint 17 · P09 collision manifest

[Reproduce the manifest and compare a flight model](../../scripts/alamein/unreal/README.md#check-the-collision-revision-before-import)

The V8 preview has 307 shared shapes across 1,240 placements. Nine tests passed, including a comparison with every obstacle from the TypeScript physics exporter and a rejected 3 cm roof displacement. Eight selected app tests passed, including real Rapier contact on Engineering roof 415. The baseline suite passed 12 checks and skipped the authoring-kit test. No Unreal Editor or V8 authoring kit was available for this verification.

| V8 digest | SHA-256 |
| --- | --- |
| Collision placements | `3f7ab87f048ac81613b63c109b7d676cb1db639a3a623105a305bafef233773e` |
| Preview world | `c92a0d1b8696bd0652d71eea7c6ef279de206b809066b6edb104a6623b550263` |

## Checkpoint 16 · Board design and power distribution

[Import, 3D assembly, operating points and limits](board-power.md)

Blaze opened the 40 × 20 mm example and the 68.58 × 53.34 mm Altium QA board in Electron. The first delivered a calculated 15.8522 V at 10 A from a 16 V feed. The second retained 152 silkscreen texts and disclosed missing geometry and rule errors. Assessment stopped before assigning any efficiency to that board. Four Blender tests, ten importer tests and 114 targeted application tests passed. Two Electron cases used native KiCad and Blender, scripted file selections and a simulated single-instance lock in a disposable build because this Linux environment denies the lock socket. Installed builds and physical measurements remain open.

## Checkpoint 15 · Sim-to-real comparison

[Flight data, stand measurements and reproduction](sim-to-real.md) · [P07 rerun](arducopter-square.md#independent-rerun--21-december-2026)

All six P07 cases passed again on Linux. GPS-loss touchdown drift remained 10.10 m. For P08, the speed-only diagnostic missed one or both limits on ten of thirteen held-out flights. The two raw sessions and the separate manufacturer sweep identify gaps in the available hardware data. Real-flight accuracy for the complete model remains open.

## Checkpoint 14 · ArduCopter SITL

[Flight report](arducopter-square.md) · [Measurements](evidence/P07/metrics.json) · [Support matrix](firmware-support.md#arducopter-json)

P07 passed for ArduCopter 4.7.3 on Linux x86-64. The GPS square recorded 0.14127 m route RMSE. The GPS-disabled run using simulated Vicon recorded 0.14365 m. The largest hold RMSE across both runs was 0.151 m. A separate loss of GPS triggered automatic LAND with 10.10 m drift before contact. The compass interruption registered an error and recovery. Stalled JSON stopped the engine after 2.021 s and a fresh session started with zero motor output.

The engine-host suite passed all 50 tests. The P07 audit verified the compressed DataFlash logs and rejection cases. The P06 PX4 link, native packet, position-law and auxiliary sensor checks also passed on the rebuilt engine. Historical workspace-wide failures below remain outside this result.

## Checkpoint 13 · Multi-stack SITL

[PX4 square, EKF2 and GNSS loss](px4-square.md) · [Native firmware responses](evidence/P06-native.json) · [Bench and board guide](firmware-support.md)

PX4 v1.16.0 flew the reference square at 0.153 m route RMSE and landed in a separate outage run. Betaflight and INAV exchanged 250 disarmed replies each and passed [12 signed mixer checks per stack](firmware-support.md#native-mixer). The bench gate cut virtual commands after 100 ms of missing RC. Raw INAV outputs were still nonzero at the end. The Alamein Autopilot panel can start and stop a local PX4 or custom listener. The ESP-IDF 5.4.2 probe built for ESP32. The auxiliary stream, external position controllers and ArduCopter JSON link have separate results. Physical boards and closed-loop rate qualification remain open. Checkpoint 14 covers the ArduCopter mission.

The 21 focused IPC and firmware tests passed, including real exclusive listener startup and port reuse. Type checking, changed-file lint, Electron renderer build, both Linux PTY modes and the PX4 fault harness passed. The first Vitest run had 1,242 passes and two existing failures. Regenerating platform notices locally with `npm run notices` removed the Linux notice mismatch (1,243 passes in that run). The checked-in Windows notices were preserved. The historical com_offset catalogue comparison and two Rust vertical conformance tests remain red. The stock Rust run had 420 passes and nine ignored. The auxiliary update also passed all 12 targeted Rust autopilot tests.

## Implementation and evidence

Reference `b7077ef` · baseline tools `326e6dc` · engine and app `e687091`. Checkpoint 12 builds on [P05 at 2dac245](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/commit/2dac245f33582ea35b94a29e204d6c537e71bd13). Desktop builds now use the P02 correction at 1 kHz. Dependency pins and stock Cargo baselines are preserved.

| Phase | Verified so far | Outstanding acceptance work |
| --- | --- | --- |
| P00 | Clean Linux rebuild and hover match, V8 preflight, motor replay, room flight through rest, command gap and touchdown. [Parameters and reproduction](baseline.md) | Confirm supported Windows build and investigate three trajectory hashes. |
| P01 | Acquisition and delivery ticks, per-channel cursor, delayed and reordered sidecar GPS across resets. | Adopt the cursor in external clients. Test camera synchronization, SITL and vertical datum. |
| P02 | [Default desktop solver at 1 kHz](rigid-body.md). Drop, hover and desktop build verified on Linux. | Off-rate landings, two stock-only test assumptions, measured airframe data, GUI and Windows packaging. |
| P03 | [All five simulated stand criteria](propulsion.md) and [Quad X reference](quad_x.yaml). | Independent torque, timing and thermal calibration in P08. The new propulsion options run on the stand. Existing project defaults are unchanged. |
| P04 | [Core T04.1–T04.4](airflow.md) in the engine, desktop sidecar and live flight session. | Field off by default. A04.4, A04.5 and T04.5 require additional data. Wind shelter currently covers Engineering only. |
| P05 | [T05.1–T05.5 at sensor output](sensors.md). Five device profiles, shared events, loopback MAVLink and ROS field mappings. | Opt in through the external model. Validate inside PX4 and ArduPilot, run ROS 2 with TF and simulation clock, fit physical logs. |
| P06 | [PX4 reference](px4-square.md), [bench and auxiliary sensors](firmware-support.md), native host builds and ESP-IDF compilation. | Physical HITL, active native control, independent firmware qualification. |
| P07 | [Seven ArduCopter 4.7.3 cases](arducopter-square.md), battery LAND, matched capacity and BAT replay on Linux. | GPS-loss touchdown drifted 10.085 m. Confirm gyro drift in a controlled run and check real hardware. |
| P08 | [Flight metrics](sim-to-real.md), [PCB imports, Blender, multilayer DC, thermal and switching estimates](board-power.md). | Same-board bench data, aircraft hold-out trials, live board load feedback and EMI validation. |
| P09 | [UE level generator and Windows routing](unreal-campus.md), source guard, 1,240 registered anchors, motion and protocol checks. | Compile, cook and launch the viewer. Verify desktop and SITL, depth alignment and latency on the GPU. |
| P11 | [Engineering model and seven Blender views](unreal-campus.md) from nine photographs. All 63 campus FBXs reopened. | Survey the geometry. Capture and compare the same seven views in Unreal. Refine glass, stairs and exhibit contacts. |
| P10 | [Scanning LiDAR](lidar.md) without a renderer, PointCloud2 conversion, `/clock` and the LiDAR transform. Ideal stereo calibration and pair check. | Render stereo, depth and labels in Unreal. Run the bridge on a live ROS 2 graph with rosbag2. Add camera noise, moving targets and the 1,800-pair test. |
| P12 | [Offline occupancy map, planner, command guard and clearance judge](navigation.md) on recorded LiDAR with declared poses. | Estimate pose with VIO and SLAM, connect ROS 2 and the autopilot, then run T12.1 to T12.7 in flight. |
| P13 | [28-entry register](../../scripts/alamein/world/register.json), [campus exteriors, roads, planting, gate, transport and pitch](unreal-campus.md). | Confirm dimensions, roads, current construction status and medical wing connections. Profile streaming on target hardware. |
| P14 | [Timed moving obstacles](movers.md) in the engine, on the Flight page and in recording replay, a [repeatable scenario library](scenarios.md), LiDAR motion prediction and evasive moves. | Fix the head-on case on the reversed route and widen the closest escapes. Detect sudden movers sooner, so T14.2 and T14.5 can pass. Show the same IDs in Unreal, then test lighting, images and vehicle response. |
| P15 | [Headless speed and memory](release-matrix.md) on one Windows PC, including ten simulated minutes. | Measure viewer frame rate, stereo, a paced 10 min run with cameras, Linux and a clean install. P16 and P17 remain optional. |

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
- Outside 1 kHz, three upright drops missed the height bound at 250 Hz and the pitched drop overturned at 2000 Hz. Raw Cargo retains the [stock K4 findings](evidence/P02-rebound.csv). Keep the 4° downward Engineering beam from the [geometry study](evidence/P02.png) for P05. It hit the wing at 0.898 m where the horizontal scan missed it.

### P03 · Propulsion and energy

[Before](evidence/P03-before.png) · [After](evidence/P03-after.png) · [Response times](evidence/P03-response.csv) · [Channel disconnect](evidence/P03-stand.csv) · [Fit and provenance](evidence/P03-fit.json)

- At 10 V, modeled ESC conditioning extended the 10–90% RPM rise from 41 to 49 ms. With a 250 g payload, level hover required 12.258 N versus 9.807 N. At 501 ms the coupled stand cut channel 3 and its thrust became zero.
- The runner reproduced 605 propulsion and nine contact records in two passes. Both PNGs matched byte-for-byte across builds. Catalog thrust is manufacturer data. Torque is inferred from current. The repeated P00 quad uses synthetic coefficients.

### P04 · Local wind and rotor clearance

[Before](evidence/P04-before.png) · [After](evidence/P04-after.png) · [Field](wind-field.yaml) · [Surfaces](evidence/P04-surface.csv) · [Sidecar](evidence/P04-sidecar.json)

- A 1.000 m hub over the 0.787 m V8 hall floor measured 0.213 m clearance. Across stairs 319 and 320 each tread covered 16 of 32 samples. The four-rotor gain at 350 rad/s over the hall is a model prediction.
- With a 6 m/s input, local wind fell from 5.375 to 0.601 m/s on a prescribed 16 m door pass at 4 m/s. The 4,001 samples repeated with seed 42 and changed with seed 43. The previous desktop replies matched when the option was off.

### P05 · Sensors and faults

[Ideal](evidence/P05-before.png) · [Faulted](evidence/P05-after.png) · [Noise and timing](evidence/P05-noise.png) · [Reproduction](sensors.md)

- The V8 loopback receiver decoded a 3D fix outdoors and no fix in the hall. The two GNSS acquisitions at 100 and 200 ms reached the bridge at ticks 180 and 280. Both streams matched the ROS adapter input. [Sidecar evidence](evidence/P05-sidecar.json).
- The range fault delivered 900 of 1,000 samples with 40 ms delay. A moving probe crossed the door in both directions. Stationary probes measured a mean horizontal error of 2.51 m outdoors and 10.75 m at the door. The hall produced 30 consecutive no-fix reports. No autopilot or live ROS network was running.

### P06.0 · Independent controller prototype

[![Standalone Quad X response to simulated IMU measurements](evidence/P06-custom.png)](evidence/P06-custom.png)

- The headless controller received 50 samples in 200 ms of simulation. At 8 ms it returned the first nonzero command, applied over the following four 1 ms steps. The measured z specific force separated from the idle trace at 12 ms. Peak difference was 5.0767 m/s². [CSV](evidence/P06-custom.csv) · [Reproduction](../../scripts/alamein/firmware/README.md).
- The first V8 pseudoterminal trials missed the 4 ms deadline during initial scene setup. The scheduler now computes the first zero-command sample before starting the wall clock. The same 4 ms budget then passed across repeated short PTY runs. This is a software timing check. It cannot establish hardware performance.
- Version 1 is a local IMU-only prototype. The bench path requires explicit isolation acknowledgement. No firmware was flashed and no physical actuators were connected. The two native packet helpers remain separate from the live adapter.

### P11 · Engineering study

| Before · V8 | After · lighting and surface study |
| --- | --- |
| ![ENG7 before](evidence/ENG7-before.jpg) | ![ENG7 after](evidence/ENG7-after.jpg) |

[Rebuild in Blender](../../scripts/alamein/engineering/README.md) · [Camera, lighting and original PNG hashes](evidence/ENG7-settings.json). Both JPEG previews use the same ENG7 camera. Landscaping and illumination remain provisional. The additions are local to the offline Blender render.

## Test record

Linux x86-64, Node 24, Python 3.12, Rust 1.100.1, Rapier 0.36.1. The GUI, installers and Unreal runtime remain unverified.

| Check | Result |
| --- | --- |
| Desktop build, TypeScript and ESLint on changed JS/TS | Passed. A stock rebuild left the isolated app binary intact. Two 20 s hover traces matched all 1,001 samples and the reference hash. |
| Stock Rust workspace | 419 passed, 2 existing vertical 4.7 hash failures, 9 ignored. |
| Desktop solver workspace | 417 passed, 4 failed, 9 ignored. P05 had 415 passes and the same 4 failures. The same two hashes plus the single-pass K4 matrix and normal-only spin study. [Diagnosis and independent balance check](rigid-body.md#reading-the-two-test-suites). No existing assertion or golden hash changed. |
| P03 | 15 Rust tests, 3 Python tests with workshop cross-checks and the new contact balance passed. Four malformed or incompatible trace inputs rejected. |
| P04 | Eight Rust tests and two new TypeScript tests passed. Two runs reproduced 730 rows. Eight V8 sidecar probes passed and four malformed fields were refused. |
| P05 | Ten Rust tests passed on each solver. Two runs matched all 1,108 evidence rows. Eight sidecar runs and two TCP probes passed. Five bad configurations rejected. |
| P06 | Two new Rust tests passed per solver. Six offline native packet tests, six link failures, two endpoint guards and fresh-session replay passed. The full Rust suites preceded the final timing adjustment. The rebuilt release passed TCP and PTY probes and produced the same P05 sidecar JSON. |
| Vitest | 1,238 passed with two workers. Existing `com_offset` hash and Linux `unescaper` notice failures persist. Both Alamein session tests passed in isolation. |
| Carried forward | P02 qualification had 59 passing rows and 12 off-rate rows. V8 kit passed 13 checks and WebGL smoke. Repository-wide ESLint previously reported 25 errors in documentation scripts. |

### Reproduce from the repository root

Run the commands individually. The full suites have the failures listed above. Use a second checkout at `b7077ef` as `$BASE`. Build both with `npm run engine:build` after installing dependencies. Use a fresh output directory for each run. Use Python 3.10+ and Matplotlib for the plots. The landing experiment requires Python 3.12+ and the locked Rapier crate cached by Cargo. Add `--strict` to `queue_rebound.py` to exit 1 on any open rebound check. Run [the kit checks](../../scripts/alamein/baseline/README.md) separately with the extracted V8 kit.

```sh
npm run typecheck
npm run build
npm test -- --maxWorkers=2
npm run test:propulsion -- --out ../quad-run
npm run test:airflow -- --out ../airflow-run
npm run test:sensors -- --out ../sensor-run
npm run test:firmware -- --out ../firmware-run
# Optional on an unloaded Linux host
npm run test:firmware -- --out ../firmware-pty --pty
npm run engine:test:app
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

## Remaining checks

1. P06 · Revisit calibrated receiver dynamics. The [external position trials](px4-square.md#offboard-position-comparison) passed on the synthetic reference with 3D RMSE of 0.158 m for PID, 0.138 m for SMC and 0.153 m for ST-SMC. Repeat across multiple seeds before generalizing.
2. P06 A06.8–11 and A06.13 · Qualify active native adapters, board builds and isolated links independently.
3. P07 follow-up · Repeat GPS-denied LAND with `SIM_DRIFT_SPEED=0` to confirm the source of horizontal drift before relying on landing precision.
4. Keep P00 and P01 platform hashes, sensor clients, camera timing and closed-loop tests open. Diagnose off-rate landing behaviour before broadening the profile.
