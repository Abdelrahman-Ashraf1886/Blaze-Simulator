# Collisions, strikes and damage: implementation plan

> **For agentic workers:** each task is one brief. Codex and Gemini build tasks
> side by side, in the waves below, on disjoint files. Claude reviews every diff,
> runs every check and commits each task after review. Steps use checkbox
> (`- [ ]`) syntax.

**Goal:** crashes in Blaze UAV behave like real ones. Impacts are measured,
propellers, motors, arms and parts are damaged according to material strength,
and the damaged drone flies on.

**Architecture:**
- The Rust engine measures impacts and judges damage within the 1 ms step, using
  a `damage` block in the run request.
- The app builds that block from component data, catalog geometry and cited
  material values.
- Results come back as extended contact events, damage events and detached-part
  poses, which the app records and draws.

**Tech stack:** Rust (rapier3d-f64 0.36.1, `engine-core`, `engine-host`),
TypeScript (React 19, three/R3F, Electron IPC), Vitest, Playwright, `cargo test`.

**Spec:** [collision-damage.md](collision-damage.md). Read it first: this plan
argues from it.

**Branch:** `agy/collision-damage`, cut from `agy/electronics-models` at
`162bb9a`. Approving this plan approves one local commit per task after Claude's
review. Merging and pushing need the user's OK.

## Global constraints

- The spec's "Rules every builder follows" 1–10 apply to every task. Every brief
  quotes them.
- Without `damage` in a request, the engine's output and flight hashes are
  bit-identical to `162bb9a`. Checked by the existing
  `tests/unit/scenario-protocol.test.ts` hashes and by `npm run regression` (only
  the known `gust.finalAltitudeErrorM` difference at 1e-15).
- **Nothing depends on the step length.** No force is computed as impulse/dt.
  Peak forces come from the spring-mass impact model, F = v·√(m_eff·k).
- SI units in the engine and domain.
- No randomness in damage. The rotor angle starts at 0 for every motor.
- Every value in the damage block carries `source: 'measured' | 'stated' | 'calculated' | 'estimate'`
  and, for estimates, `low` and `high`.
- Live flight limits: `tests/e2e/flight-performance.spec.ts` passes (frame median
  ≤ 17.5 ms, p95 ≤ 35 ms, stick p95 ≤ 67 ms). An engine contact step may cost at
  most 10 % more than at `162bb9a`.
- At most 16 detached bodies per flight.

## Review focus

The cases most likely to bite a user that no single task's main tests exercise.
Each line names the task that owns its test.

1. **A prop strike at the hub (r below the hub radius):** braking only, no blade
   damage. Task E2: `hub_contact_brakes_without_blade_damage`.
2. **A strike while the motor is stopped (ω = 0):** this is a contact, not a
   strike. No braking torque, no damage from rotation. Task E2:
   `stopped_rotor_contact_is_not_a_strike`.
3. **A flight with damage on but no contact:** same hash as damage off. Task E2:
   `damage_on_without_contact_keeps_hash`.
4. **A part with no attachment set:** uses the labelled default for its kind and
   never crashes the builder. Task A1: `missing attachment uses the kind default`.
5. **An old recording without damage fields:** still opens and replays. Task A2:
   `opens a recording made before damage events`.

## Waves and owners

| Wave | Codex (engine, `simulation-engine/**` only) | Gemini (app, `src/**`, `electron/**`, `database/**`, `tests/**` except engine) | Claude |
| --- | --- | --- | --- |
| 1 | **E1** impact measurement: `gpt-6.2-astra`, high | **A2** protocol, types and recording: Gemini 4 Neon, high | **R0** research of values and sources |
| 2 | **E2** damage switch, rotor angle, prop strikes, blade criterion: astra, high | **A1** damage data and the damage-block builder: Gemini 4 Carbon, high | review, checks |
| 3 | **E3** damage effects (thrust loss, imbalance, ESC stall and desync, arms, parts): astra, high | **A3** UI (live notes, viewport, report, workshop readout): Neon, high | review, checks |
| 4 | **E4** detached bodies: astra, xhigh | **A4** guide and DEVLOG: Gemini 4 Hydrogen | **I1** integration, e2e, real-crash comparison |

- A task starts once its wave's previous tasks are reviewed and committed.
- Codex and Gemini run side by side, each in its own run folder, never on the
  same file.
- If one runs out of allowance, its task waits for the reset or moves to the
  other. Sonnet or Haiku with Opus reviewing is the last resort.

## Interfaces fixed up front

These shapes are fixed so the two tracks can build at the same time. Engine JSON
is camelCase (serde), and the TypeScript types mirror it in
`electron/ipc/contract.ts`.

**Run request:** an optional `damage` field, of type `DamageConfig | null`. It
sits at the top level of `flight.session.start`'s parameters and in
`scenario.run`'s `config`, beside the environment and ground effect.

```ts
interface Sourced { value: number; source: 'measured' | 'stated' | 'calculated' | 'estimate'; low?: number; high?: number; note: string }
interface BladeStation { rM: number; areaM2: number; secondMomentM4: number; sectionModulusM3: number }
interface PropellerDamage { partId: string; motorIndex: number; blades: number; hubRadiusM: number; tipRadiusM: number; densityKgM3: Sourced; modulusPa: Sourced; strengthPa: Sourced; stations: BladeStation[] }
interface ArmDamage { partId: string; motorIndex: number; rootM: [number, number, number]; tipM: [number, number, number]; secondMomentM4: number; sectionModulusM3: number; massKg: number; modulusPa: Sourced; strengthPa: Sourced }
interface PartDamage { partId: string; holdingForceN: Sourced; contactStiffnessNPerM: Sourced; hazardForceN?: Sourced }
interface EscDamage { motorIndex: number; firmware: 'am32'; stallSpeedRadPerS: Sourced; stallBoostMax: Sourced; desyncDecelRadPerS2: Sourced; desyncThrottleFactor: Sourced }
interface DamageConfig { propellers: PropellerDamage[]; arms: ArmDamage[]; parts: PartDamage[]; escs: EscDamage[] }
```

**Contact event**: the existing fields plus the following.

```ts
interface ContactEvent { partId: string; with: string; startS: number; endS: number | null
  normalSpeedMps: number; tangentialSpeedMps: number; impulseNs: number; energyLostJ: number
  pointM: [number, number, number]; normalWorld: [number, number, number] }
```

**Damage event** (new list `damage` beside `contacts`, at most 256 per run, with
a `damageDropped` count):

```ts
type DamageKind = 'bladeChipped' | 'bladeLost' | 'propellerDestroyed' | 'motorStalled' | 'motorDesync' | 'motorRestarted' | 'armCracked' | 'armBroken' | 'partLoosened' | 'partDetached' | 'batteryHazard'
interface DamageEvent { timeS: number; partId: string; kind: DamageKind; with: string; forceN: number; limitN: number; detail: Record<string, number> }
```

**Detached bodies**: each step result gains a `detached` list, empty when none.

```ts
interface DetachedPose { partId: string; positionM: [number, number, number]; quaternion: [number, number, number, number] }
```

## Tasks

### R0: values and sources (Claude, web)

**Files:**
- Create: `documentation/validation/damage-sources.md`
- Modify: `documentation/plans/collision-damage.md` (append the values table)

- [ ] **Step 1:** Find and verify, with links, values for each of:
  - flexural strength and modulus of CFRP laminate and of glass-filled nylon (the
    propeller and arm materials);
  - density;
  - holding force per fastener type (M2/M2.5/M3 nylon and steel screws in
    standoffs, hook-and-loop strap, foam tape);
  - LiPo crush or puncture force;
  - AM32 or BLHeli_32 stall protection (speed, time, restart rule) and desync
    behaviour;
  - contact stiffness of a LiPo pack and of PCB stacks;
  - the onset of matrix cracking in CFRP under flexure, as a fraction of its
    ultimate strength (E3's 'cracked' limit), and how a loosened part's holding
    force relates to the force that tears it off (E3's detach limit);
  - published crash or drop tests of small quadcopters with measured impact
    forces (FAA ASSURE ground-collision reports first).
- [ ] **Step 2:** Compute the T-Motor P13×4.4 and P15×5 blade stations (area, I,
  Z at 10 radii) from their Sculta profile formulas, and APC stations from the
  chord and thickness in APC's published geometry files.
- [ ] **Step 3:** Write the table: value, unit, low–high, source class, link,
  retrieved date. Anything not found is an estimate with its reasoning.

### E1: impact measurement (Codex astra, high)

**Files:**
- Modify: `simulation-engine/engine-core/src/environment.rs` (`ContactEvent`,
  `Placed::record`)
- Modify: `simulation-engine/engine-core/src/sim.rs` (pass the body velocity and
  mass to `record`)
- Test: `simulation-engine/engine-core/src/environment/tests.rs`

**Interfaces:**
- Produces: `ContactEvent { part_id, with, start_s, end_s, normal_speed_mps, tangential_speed_mps, impulse_ns, energy_lost_j, point_m: [f64; 3], normal_world: [f64; 3] }`,
  serialized as in "Interfaces fixed up front".
- Rules:
  - The impulse is summed from rapier's contact `impulse` values over the event.
  - Speeds are taken at first contact, at the contact point, from the body's
    linear and angular velocity.
  - The energy lost is the body's kinetic energy at event start minus at event
    end.

- [ ] **Step 1: Write the failing tests**
  - `drop_impulse_matches_momentum_change`: a 1 kg box falls from 0.2 m onto the
    ground with restitution 0. The event's `impulse_ns` is within 2 % of
    1·√(2·9.80665·0.2) = 1.981 Ns, and `normal_speed_mps` within 1 % of 1.981.
  - `apex_rebound_impulse_includes_restitution`: the pyramid on its apex from
    `spin_study.rs` at restitution 0.5 has impulse within 3 % of
    m·1.5·√(2gh).
  - `energy_lost_matches_restitution`: the same pyramid at e = 0.5 gives
    `energy_lost_j` within 3 % of (1 − e²)·m·g·h.
  - `no_contact_output_unchanged`: a hover with no contact gives the same
    `hash_words` as before. The expected words come from running the test at
    `162bb9a` first.
- [ ] **Step 2:** Run `cargo test -p engine-core environment`. Expected: the new
  tests fail, compile errors aside.
- [ ] **Step 3:** Implement the measurement in `Placed::record(world, body, time_s)`.
- [ ] **Step 4:** Run `cargo test -p engine-core` and `npx vitest run tests/unit/scenario-protocol.test.ts`.
  Expected: all pass, hashes unchanged.
- [ ] **Step 5:** Claude reviews and commits "Measure every impact in the engine".

### A2: protocol, types and recording (Gemini Neon, high)

**Files:**
- Modify: `electron/ipc/contract.ts`:
  - `ContactEvent`;
  - new `DamageConfig`, `DamageEvent`, `DetachedPose` and their parts;
  - `damage` and `damageDropped` on run results;
  - `detached` on step results;
  - `damage?: DamageConfig | null` on the flight start and scenario requests.
- Modify: `electron/ipc/schemas.ts`: zod schemas for all of the above, with
  `Sourced` requiring `low ≤ value ≤ high` when the source is `estimate`.
- Modify: the recording writer and reader (find them under `src/features/telemetry`
  and `electron/main`):
  - bump the format version;
  - new optional `damage` and `detached` streams;
  - older versions read with empty lists.
- Test: `tests/unit/damage-contract.test.ts` (new) and the existing
  `tests/unit/recording-format.test.ts`.

**Interfaces:**
- Produces the TypeScript types above, exported from `contract.ts`, and
  `damageConfigSchema` exported from `schemas.ts`.

- [ ] **Step 1: Write the failing tests**
  - `accepts a full damage config`: a fixture with one propeller, one arm, one
    part and one ESC parses.
  - `rejects an estimate without a range`: an estimate missing `low` and `high`
    fails, with the path in the error.
  - `accepts contact events with impact fields`.
  - `opens a recording made before damage events`: a recording fixture from
    `162bb9a` opens with empty `damage` and `detached` lists.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Claude runs `npm run typecheck` and `npx vitest run tests/unit/damage-contract.test.ts tests/unit/recording-format.test.ts tests/unit/ipc.test.ts`.
  Expected: pass, apart from the known IPC channel-list failure.
- [ ] **Step 4:** Claude reviews and commits "Add damage types to the engine protocol and recordings".

### E2: damage switch, rotor angle, propeller strikes, blade criterion (Codex astra, high)

**Files:**
- Create: `simulation-engine/engine-core/src/damage.rs` (pure functions and
  `DamageConfig` serde types)
- Create: `simulation-engine/engine-core/src/damage/tests.rs`
- Modify:
  - `simulation-engine/engine-core/src/flight.rs`: rotor angle, strike braking
    torque in the ω equation, damage state in `hash_words` only when damage is on;
  - `simulation-engine/engine-host/src/flight_session.rs` and `scenario_run.rs`:
    the optional `damage` parameter and the `damage` and `damageDropped` output.

**Interfaces:**
- Consumes: E1's `ContactEvent`, and the propeller colliders' contacts in the
  current step.
- Produces:
  - `pub fn cantilever_stiffness(stations: &[BladeStation], r: f64, root_r: f64, modulus: f64) -> f64`.
    This is the exact nonuniform-cantilever tip stiffness, 1 / ∫ (r − x)² / (E·I(x)) dx,
    with I linear between stations.
  - `pub fn impact_force(v: f64, m_eff: f64, k: f64) -> f64`: v·√(m_eff·k).
  - `pub fn blade_failure(stations, contact_r, v, density, modulus, strength) -> Option<BladeFailure>`,
    where `BladeFailure { station_r: f64, lost_mass_kg: f64, lost_centroid_r: f64, chipped: bool }`.
    It uses m_eff = 33/140 · (blade mass from root to contact r), and fails at the
    station with the largest M/(σ·Z) above 1. `chipped` is true unless that
    station is the root.
  - `pub fn blade_passes(angle0: f64, angle1: f64, contact_angle: f64, blades: u32) -> Vec<u32>`:
    the indices of the blades crossing, in order.
  - `pub fn braking_torque(friction: f64, normal_force: f64, r: f64) -> f64`.

- [ ] **Step 1: Write the failing tests**
  - `uniform_cantilever_stiffness_is_3ei_over_l3`: within 1e-9 relative.
  - `impact_force_spring_mass`: v = 2, m = 0.01, k = 1e4 gives 20 N.
  - `blade_passes_counts_crossings`: at 2 blades, angle 0 → 3π with contact at
    π/2 gives [0, 1]; 0 → 0.1 gives [].
  - `root_overload_loses_blade` and `outer_overload_chips`, on a hand-calculated
    two-station blade.
  - The three Review Focus tests 1–3.
- [ ] **Step 2:** Run `cargo test -p engine-core damage`. Expected: the new
  tests fail.
- [ ] **Step 3:** Implement. Damage is recorded as events only; effects follow in
  E3.
- [ ] **Step 4:** Run `cargo test` in `simulation-engine`, then `npm run regression`
  and the scenario-protocol tests. Expected: no change without `damage`.
- [ ] **Step 5:** Claude reviews and commits "Strike propellers and judge blade damage".

### A1: damage data and the damage-block builder (Gemini Carbon, high)

**Files:**
- Modify: `electron/ipc/component-fields.ts`:
  - propeller fields `bladeStations` (table), `flexuralStrength` and
    `elasticModulus`;
  - ESC fields for firmware, stall speed, stall boost and desync behaviour;
  - each field optional, with a help text naming what a missing value falls back
    to.
- Modify: `database/seed/components.v1.json`: R0's values for the library's
  propellers and ESCs, each with its source. Bump `seedVersion` to 10, following
  seed 9.
- Modify: `electron/ipc/contract.ts` and `schemas.ts`: an optional part field
  `attachment: 'screws' | 'standoffs' | 'strap' | 'tape' | 'pressFit'`, and the
  fastener count `fasteners?: number`.
- Create: `src/domain/damage-materials.ts`: R0's material table as
  `Sourced` values.
- Create: `src/features/workshop/damage-input.ts`:
  `damageConfig(doc, geo, components, assets): { config: DamageConfig; estimates: string[] }`.
- Modify: `src/features/workshop/PartPanels.tsx`: an Attachment select and a
  fastener count.
- Test: `tests/unit/damage-input.test.ts`

**Interfaces:**
- Consumes: A2's types, R0's table.
- Produces: `damageConfig(...)`, used by I1.

- [ ] **Step 1: Write the failing tests**
  - `survey preset builds a complete config`: 4 propellers, 4 arms, every
    plate-mounted part and 4 ESCs, all passing `damageConfigSchema`.
  - `T-Motor stations match R0`: the P13×4.4 root station's Z equals R0's value
    within 1e-9.
  - `missing attachment uses the kind default` (Review Focus 4): the source is
    `estimate` and the part is listed in `estimates`.
  - `a measured value wins`: a component with a measured `flexuralStrength` gives
    `source: 'measured'`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Claude runs typecheck, the new test, `seed.test.ts`,
  `drone-presets.test.ts` and eslint on the changed files.
- [ ] **Step 4:** Claude reviews and commits "Build each drone's damage data from cited values".

### E3: damage effects (Codex astra, high)

**Files:**
- Modify: `simulation-engine/engine-core/src/damage.rs`, `flight.rs`,
  `propulsion.rs`.
- Test: `simulation-engine/engine-core/src/damage/tests.rs`.

**Interfaces:**
- Produces:
  - `pub fn thrust_fraction(stations, lost: &[(u32, f64)], blades: u32) -> f64`:
    the remaining Σ ∫ c(r)·r² dr over the original. Blade-element theory with a
    constant lift coefficient (Leishman, *Principles of Helicopter
    Aerodynamics*, ch. 3); chord from station area/thickness.
  - `pub fn imbalance_force(lost_mass: f64, centroid_r: f64, omega: f64) -> f64`:
    m·r·ω². Its direction is the rotor angle of the lost piece plus π, in the rotor
    plane, applied at the hub.
  - ESC behaviour, following AM32 (R0): no cut-out.
    - Below `stallSpeedRadPerS` with throttle > 0, the duty rises by up to
      `stallBoostMax` (the stall-protection PID's output limit, as a duty fraction).
    - A deceleration above `desyncDecelRadPerS2` is a desync: the duty is
      multiplied by `desyncThrottleFactor` until the rotor is back above the stall
      speed.
    - Events: `motorStalled` when the boost first engages, `motorDesync` on a
      desync, `motorRestarted` when the rotor is back above the stall speed.
  - Arm criterion:
    - F = v·√(m_eff·k), with k = 3EI/L³ and m_eff = 33/140·m_arm + motor and
      propeller mass;
    - cracked when M/(σ·Z) exceeds R0's matrix-cracking onset fraction (0.6,
      range 0.4–0.8, labelled estimate);
    - broken when it exceeds 1.
  - Part criterion: F = v·√(m_vehicle·k_contact) against `holdingForceN`, which
    loosens the part; above R0's tear-off ratio × holding force it detaches.
    `batteryHazard` above `hazardForceN`.

- [ ] **Step 1: Write the failing tests**
  - `losing_half_a_blade_reduces_thrust_by_blade_element_share`, against a hand
    integral.
  - `imbalance_force_is_mr_omega_squared`.
  - `imu_sees_imbalance_at_rotor_frequency`: in a hover with one chipped blade,
    the accelerometer spectrum peaks at ω/2π within one FFT bin. The FFT is
    computed in the test.
  - `stall_boost_raises_duty_without_cutting` and `desync_lowers_duty_until_recovered`.
  - `arm_breaks_above_strength_only`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run `cargo test`, the engine step-time benchmark
  (`cargo test --release -p engine-core step_time -- --ignored`, added in this task)
  with and without contact, then regression.
- [ ] **Step 4:** Claude reviews and commits "Let damage change thrust, balance, motors and arms".

### A3: UI (Gemini Neon, high)

**Files:**
- Modify: the live flight panel (`src/features/flight/`): a damage note list and
  part outline, from `DamageEvent`.
- Modify: `src/features/flight/FlightViewport.tsx`:
  - hide the lost blade's share of the catalog propeller, using `catalogScaleX`
    and a clip plane at the failure radius;
  - stop a stalled rotor's swept disc;
  - draw detached parts from `DetachedPose`.
- Modify: `src/features/telemetry/report/ReportPage.tsx`: a "Collisions and
  damage" section, with each impact and each damage event and the source of
  every limit.
- Modify: `src/features/workshop/`: a "Crash survival" readout for the selected
  part, with its limits and source labels.
- Test: `tests/unit/damage-ui.test.ts`, using the formatting helpers as pure
  functions, and fixtures from A2.

**Interfaces:**
- Consumes: A2's types, and A1's `damageConfig` for the workshop readout.
- Produces: `damageNote(event: DamageEvent, names: Map<string, string>): string`.
  For example: "Propeller 3 lost a blade at 21 m/s (limit 14 m/s)".

- [ ] **Step 1:** Write the failing tests for `damageNote` (one per kind) and the
  report rows.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Claude runs typecheck, the tests, eslint and a screenshot run
  with fixture events.
- [ ] **Step 4:** Claude reviews and commits "Show collisions and damage in flight, the report and the workshop".

### E4: detached bodies (Codex astra, xhigh)

**Files:**
- Modify: `simulation-engine/engine-core/src/sim.rs`, `vehicle.rs`, `flight.rs`,
  `damage.rs`.
- Modify: `simulation-engine/engine-host/src/flight_session.rs`: `detached` in
  step results.
- Test: `simulation-engine/engine-core/src/damage/tests.rs`.

**Interfaces:**
- Produces: `Simulation::detach(part_index) -> Option<RigidBodyHandle>`:
  - moves the part's collider to a new dynamic body with its mass properties;
  - gives that body the vehicle's velocity at the part's centre of mass, and the
    vehicle's angular velocity;
  - recomputes the vehicle's mass properties;
  - at most 16 such bodies.
- An arm break detaches its motor and propeller and stops that rotor. A
  `partDetached` event detaches the part.

- [ ] **Step 1: Write the failing tests**
  - `detach_conserves_momentum`: the summed momentum before and after is equal
    within 1e-9.
  - `vehicle_mass_drops_by_part_mass`.
  - `detached_part_falls_and_lands`.
  - `seventeenth_detach_is_refused_and_counted`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run `cargo test`, the step-time benchmark and regression.
- [ ] **Step 4:** Claude reviews and commits "Let broken parts come off and fall".

### A4: guide and DEVLOG (Gemini Hydrogen)

**Files:**
- Create: `documentation/guide/crashes.md`
- Modify: `documentation/guide/README.md`
- Modify: `documentation/DEVLOG.md`

- [ ] **Step 1:** Write the guide page:
  - what is simulated and what is not;
  - how to enter measured strengths;
  - how to read the damage notes and the report section.

  Every claim must point to code or R0.
- [ ] **Step 2:** Claude checks every claim and commits "Document collisions and damage".

### I1: integration, crash checks and real-crash comparison (Claude, with Codex `gpt-6.2-sol` medium for the wiring code)

**Files:**
- Modify: `src/features/flight/EngineFlightSource.ts` and `flight-external.ts`:
  pass `damageConfig(...).config` when the flight's damage switch is on.
- Modify: the flight setup panel: a "Damage" switch, on for every new flight,
  stored with the recording.
- Create: `tests/e2e/crash.spec.ts`: fly the survey preset into an obstacle at
  5 m/s. Expect a contact with impact fields, at least one damage event on a
  propeller, a note in the panel and the report section.
- Modify: `tests/e2e/flight-performance.spec.ts`: a `crash` case, reported.
- Create: `tests/unit/real-crash.test.ts`: each R0 drop or crash test as a
  scenario. It reports the simulated force against the measured value and range,
  and fails only on a non-finite result. The comparison goes to the user.

- [ ] **Step 1:** Codex writes the wiring and the switch. Claude reviews.
- [ ] **Step 2:** Claude runs the full unit, e2e, regression and
  flight-performance suites, then the real-crash comparison.
- [ ] **Step 3:** Claude commits "Fly with damage on and check it against real crashes",
  and reports the comparison and every estimate still in use to the user.
