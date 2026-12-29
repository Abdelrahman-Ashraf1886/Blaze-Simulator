# Blaze Simulator | Final development roadmap

**27 December 2026 · Baseline [ad35d57](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/ad35d57eecd8be1f91b923d670dafafc668dc1a3/README.md) · Target 9.5/10, unverified**

This is the only active development plan. Scope is one measured Quad X, one declared autopilot profile and a reproducible outdoor-to-indoor simulation. Other aircraft, stacks and surveyed campus claims require their own evidence. The previous 6.8/10 was an expert opinion. It is not a measured starting score.

## Released

[Version 1.0.0](release/1.0.0.md), 28 December 2026, holds four pieces of app work: the flight redesign with the Unreal worlds, ArduCopter on Windows, the new viewer with five tested levels, and 3D wiring with microcontrollers. Open items are in the [development log](DEVLOG.md). None of this closes a roadmap item below, and 1.0.0 does not claim the 9.5 target.

## Execution order

1. Start S01 and S11 release fixtures. Capture the current failures before changing behavior. Recover the V8 kit in parallel.
2. After S01, split into physics (S03–04), data (S02), and renderer contract preparation. S06 and S07 use S02. S05 and S08 use S04.
3. Build S09–10 and run R01–03. Start bench bookings and dataset agreements early. Software development can continue while devices are unavailable.
4. Finish B01–03 before F01. Freeze the model before F02. Close F03 only after independent reproduction. B04 blocks surveyed-site claims. S12 is optional.

D numbers refer to the former desktop phases, P numbers to Alamein. Completed plans are retired. Historical [acceptance procedures](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/ad35d57eecd8be1f91b923d670dafafc668dc1a3/documentation/alamein/Blaze_Alamein_Final_Plan.md), [desktop specifications](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/ad35d57eecd8be1f91b923d670dafafc668dc1a3/documentation/plans/digital-twin.md) and [design records](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/tree/ad35d57eecd8be1f91b923d670dafafc668dc1a3/documentation/plans) remain immutable references. Preserve the original Txx test definitions for each mapped P phase unless a reviewed change explicitly supersedes one.

## Evidence and scoring

For each open item below, record owner, commit, configuration, seeds, environment, command, raw logs, graph, thresholds, failures and reviewer under documentation/validation/ with the item ID. Use open, blocked, failed or passed. Only mark passed with reproducible linked evidence. Invalidate affected results on a model, firmware, world or hardware change. A missing device is blocked. A demo, skipped suite or mock cannot satisfy a physical gate.

Proposed scoring rubric for the declared release. Before testing, freeze an equal-weight list of acceptance checks within each category and publish a denominator. Each check belongs to one category. Pass earns its weight, failed or unverified earns zero. Sum category points and divide by ten.

| Category | Points | Evidence |
|---|---:|---|
| Dynamics and physical fit |25|S03, B01 propulsion, F02 response|
| Sensing and perception |15|S04, S08, B02, R02 calibration|
| Firmware and timing |15|S05, B03|
| Design, energy and twin |15|S02, S06–07, B01 board, F02 energy, F03 forecasts|
| Environment and autonomy |15|S09–10, R01, R02 mission|
| Reliability and reproduction |15|S01, S11, R03, F01, F03 review|

**Release rule** — at least 95/100, every category at least 85%, and all mandatory safety, truth isolation, physical validation, mission and reproducibility gates passed. No unresolved critical regression. An independent reviewer signs off the evidence. This is an internal target, not certification or a head-to-head benchmark. Exclude optional work before freezing scope, never after results.

## Evidence to preserve

[Checkpoints](alamein/PROGRESS.md) and [known issues](alamein/known-issues.md) record the earlier software baseline. [V9 flight notes](../unreal-renderer/campus_v9/README.md) supersede older world status. [Model comparison](alamein/sim-to-real.md), [charge evaluation](alamein/external-power.md) and [board analysis](alamein/board-power.md) remain separate evidence. [Development history](DEVLOG.md) records shipped UI and damage features.

## Software that can start without aircraft hardware

### S01 · Reproducible baseline

- [x] QA / P00–02 — [Passed on Windows](validation/S01/README.md).
- Work — Record OS, lockfiles, feature flags, seed and world hash. Run stock and desktop Rust suites, typecheck, lint, Vitest and Playwright. Sweep contact, propulsion and closed-loop dynamics at 250/500/1000/2000 Hz.
- Acceptance — Publish clean-build commands, trace hashes and convergence plots. Repeat identical inputs three times per build. Explain stock versus desktop rebound. Mark missing V8 authoring assets blocked until recovered or independently rebuilt.

### S02 · Aircraft identity and replay

- [x] Data / D9–10 — [Passed on Windows](validation/S02/README.md). Depends on S01.
- Work — Version mass, inertia, center of gravity, motor order, board, prop, battery, firmware, calibration and units. Import ULog and CSV with clock offsets, reset markers and source hashes. Export a portable, read-only snapshot.
- Acceptance — Round-trip two builds without changing identity. Reject unknown units, missing channels and mismatched frames. Plot aligned simulated and measured traces with gaps visible. Never fill gaps with ground truth.

### S03 · Propulsion and airflow

- [ ] Physics / P03–04 — [In progress](validation/S03/README.md). The 13 public flights are replayed: 3 pass, 5 with three airflow effects on, and 3 with forward-flight lift added. Open: the app has those effects on, and the rule below says opt-in. Depends on S01.
- Work — Separate measured, fitted and assumed coefficients. Compare static and dynamic inflow, voltage dependence, ESC lag, rotor coupling, ground, wall and ceiling effects. Screen high-descent and crosswind cases before enabling new models.
- Acceptance — Replay the same 13 public flights and different-voltage case. Publish per-flight errors, runtime and ablation plots against both baselines. Reject silent extrapolation. Keep experimental models opt-in until B01 and F02 pass.

### S04 · Sensors and estimator faults

- [ ] Sensors / P05 — [In progress](validation/S04/README.md). The fault replay is done. Some detection and consistency limits failed, and new PX4 flights need Linux. Depends on S01.
- Work — Replay the ordinary GPS failure alongside RTK. Add correlated noise, clock skew, stale packets, IMU clipping, vibration, magnetic interference, pressure disturbance and multipath fixtures.
- Acceptance — Publish seed, estimator innovations, detection latency and recovery. Recheck the 1.95 m ordinary GPS limit separately from RTK. Retain dropped samples as gaps. Fit real distributions only after B02.

### S05 · Firmware regression

- [ ] Controls / P06–07, D13 — Depends on S04.
- Work — Pin each firmware and bridge. Automate PX4 and ArduCopter square, wind, denied GPS, external aid, biased return, restart and lost-link cases. Extend Betaflight and INAV beyond mixer checks. Add ESP32 protocol fixtures.
- Acceptance — Publish per-stack route RMSE, hold error, landing drift, failsafe state and timing. Compare with the pinned baseline. Separate handshake, mixer, closed-loop and board support. No ground-truth input on unaided runs.

### S06 · PCB and electrical verification

- [ ] Electrical / P08 — Depends on S02.
- Work — Exercise Altium, KiCad and EAGLE imports. Check orientation, layers, vias, parallel paths, regulator efficiency, temperature assumptions and transient loads. Propagate rail losses to available motor voltage.
- Acceptance — T08.6–7 require geometry within 0.05 mm of export and hand-calculation agreement for supported circuits. Block incomplete routes, connectivity failures and unsupported conversions. Export warnings and separate calculated from measured values.

### S07 · Twin forecasts and lifecycle

- [ ] Data / D11–14 — Depends on S02, S03.
- Work — Replay MAVLink with independent clocks, disconnects, reordered messages and battery swaps. Fit on training sessions only. Track component age, cycles, drift and configuration revisions.
- Acceptance — Suppress stale forecasts and out-of-envelope predictions. Invalidate calibration after a relevant part change. Reproduce a forecast from its saved inputs. Physical link and endurance acceptance stay with B03 and F03.

### S08 · Renderer and ROS 2 contract

- [ ] Perception / P09–10 — Depends on S01, S04.
- Work — Use a mock renderer to test exact-tick stereo, RGB, depth, labels, flow, timestamped LiDAR, CameraInfo, PointCloud2, /clock and tf2. Inject timeouts, dropped frames and renderer restarts.
- Acceptance — Zero stale stereo pairs, backwards stamps or missing transforms after warm-up. Lockstep fails explicitly on timeout. Preview mode keeps physics running and marks missing vision invalid. Real pixels require R01–02.

### S09 · Campus geometry and motion

- [ ] World / P11, P13–14 — Depends on S08.
- Work — Align V9 collision IDs, curbs, paths and visual meshes. Model entrance, reception, projects corridor, aircraft hall, wing and glass. Extend the connected medical campus, weather, visibility and moving traffic.
- Acceptance — Replay 40 traffic cases and report bus conflicts separately. Test swept clearance, weather effects on sensors and geometry mismatches. Keep provisional dimensions labeled until B04.

### S10 · Indoor mission harness

- [ ] Autonomy / P12 — Depends on S05, S08–09.
- Work — Script ENG-01 from outdoor takeoff through GPS degradation, corridor, wing avoidance, exit and landing. Isolate evaluator truth from navigation. Test VIO off, 0.2 s and 2 s outages, biased GPS return and loop closure.
- Acceptance — Freeze 20 seeds. Require at least 19 completed missions, zero unintended collisions across all 20, continuous clearance of at least 0.25 m and completed landings within 0.5 m. Report aborts separately. Final visual run needs R02.

### S11 · Desktop reliability

- [x] Desktop / D8 — [Passed on Windows](validation/S11/README.md). Depends on S01.
- Work — Bound pack reads, restrict asset serving to registered assets, move terrain parsing off the main thread and test corrupted imports, rollback and backup restoration. Keep scenario progress, replay markers and flight-exit safeguards under regression.
- Acceptance — Test resize at 1100x700, 1920x1080 and 3840x2160 with no overlap or lost framing. Retain adaptive resolution and saved layouts. Treat proposed docked UI as optional pending approval. Test shared controls first, then Flight, Workshop, tuning, electrical and telemetry.

### S12 · Optional multi-vehicle research

- [ ] Platform / P17 — Depends on S05, S08.
- Work — Isolate clocks, namespaces, ports, logs and firmware instances. Benchmark 1, 2, 4 and 8 simulated vehicles with delayed messages. Add separate validation profiles for new airframes.
- Acceptance — Report real-time factor, CPU, memory and cross-talk. Require zero cross-vehicle command leakage. Do not extend the Quad X evidence to other aircraft. Excluded from the single-aircraft score.

## Software acceptance requiring a suitable machine

### R01 · Live Unreal flight

- [ ] Rendering / P09 — Depends on S08, S09.
- Work — On Windows with Unreal 5.9 and C++ tools, run build_flight.py, compile and cook day and night maps. Connect the Rust clock and test local, PX4 and ArduCopter flights.
- Acceptance — Record aircraft pose, scene hash and mover IDs on both sides. Reject mismatched collision sources. Demonstrate restart and missing-level behavior. The simplified exploration package cannot pass this gate.

### R02 · Camera and mission acceptance

- [ ] Perception / P10–12 — Depends on R01, S10.
- Work — Render calibrated targets at known poses. Test stereo disparity, labels, flow, motion blur, exposure, rolling shutter and LiDAR timing. Run ENG-01 through real rendered sensing.
- Acceptance — Ideal mean reprojection error at most 1 px. Axial depth error at most max(2 cm, 1%) away from edges. Publish bag files, per-seed S10 results and an independent check for truth leakage.

### R03 · Shipping and performance

- [ ] Release / P15, D8 — Depends on R02, S11.
- Work — Benchmark a 4 GB RTX 3050 Ti laptop profile at 1080p. Separate preview, cooked standalone and stereo workloads. Run a one-hour soak, clean PC install, upgrade, rollback, controller and Linux parity checks.
- Acceptance — Target standalone 60 FPS with p95 frame time at most 16.7 ms. Base live profile RTF 0.98–1.02, image drops below 1%, p95 age at most 100 ms. Publish p99, VRAM, startup, peak memory and stalls. Freeze resource budgets first. Verify checksums and signing status.

## Physical hardware and survey work

### B01 · Propulsion and board bench

- [ ] Test / P03–04, P08 — Depends on S03, S06.
- Work — Choose one Quad X. Measure installed mass, inertia, geometry and center of gravity. With calibrated instruments characterize thrust, torque, RPM, voltage, current and transients across operating points. Measure manufactured PDB rail loss and temperature.
- Acceptance — T08.1–2 target mean thrust error at most 5% and rise-time error at most 10%. Publish individual residuals and saturation. For T08.8 freeze board tolerances before measurement and include meter uncertainty, voltage drop and efficiency.

### B02 · Physical sensor characterization

- [ ] Sensors / P05 — Depends on S04.
- Work — Record stationary, thermal and vibration sessions on the target IMU, GNSS, compass and barometer. Measure clock offset and jitter. Characterize noise spectra and Allan deviation.
- Acceptance — Publish per-device logs, calibration version and confidence intervals. Compare independent sessions against predeclared variance and timing limits. Label parameters outside the measured range.

### B03 · Isolated hardware integration

- [ ] Controls / P06, P16, D12–13 — Depends on S05, S07, B02.
- Work — Start with an isolated Pixhawk 6C if available. Verify output isolation before any hardware test. Record physical telemetry freshness, round-trip delay, lost-link and restart behavior per board and build.
- Acceptance — Publish timing percentiles, packet loss and independent isolation evidence. Check stale forecast suppression. Qualify each advertised stack separately. Extended Betaflight, INAV and ESP32 hardware coverage remains optional for a PX4-only release.

### B04 · Campus survey

- [ ] World / P00–01, P11–14 — Depends on S09.
- Work — Obtain permission and measure elevation, reference points, doors, wing clearance, hall and road dimensions. Record method, uncertainty and photo provenance.
- Acceptance — Compare held-out landmarks to the frozen geometry tolerance. Publish deviation map and asset revision. Rerun R02 after geometry changes. Required for site accuracy claims only.

## Flight tests and independent acceptance

### F01 · Independent flight dataset

- [ ] Flight test / P08, D10 — Depends on B01–03, S02.
- Work — Use approved operations and a qualified pilot. Freeze aircraft configuration, scope, acceptance limits and abort criteria. Obtain synchronized reference and onboard logs for hover, response, route and energy cases.
- Acceptance — Split by complete flight or session before fitting. Reserve at least three independent held-out sessions as a proposed minimum. Record weather, payload, firmware and exclusions. Never induce hazardous faults in flight.

### F02 · Blind model evaluation

- [ ] Validation / P08, D11 — Depends on F01, S03–05.
- Work — Lock model coefficients and evaluation code before opening held-out logs. Compare rates, attitude, trajectory, yaw drift, settling, charge, current and voltage by flight.
- Acceptance — T08.3–5 require per-axis response NRMSE at most 10% of reference range, integrated charge error at most 10% and predeclared mission limits. Publish uncertainty and worst case. New tuning requires a new holdout.

### F03 · Twin and independent release

- [ ] Independent QA / D14–15 — Depends on F02, S07, R03.
- Work — Compare live predictions with independently measured hover power and endurance within the approved envelope. Recheck after a component swap. Have a second operator rebuild, replay and score the release.
- Acceptance — Proposed tighter targets are hover power error at most 8%, charge at most 5% and endurance at most 10%. Publish failed cases, calibration history, supported envelope, signed or explicitly unsigned artifacts and independent reproduction report.
