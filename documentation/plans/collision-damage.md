# Collisions, strikes and damage: design

Status (2026-12-14): **Built** on branch agy/collision-damage (plan: [collision-damage-plan.md](collision-damage-plan.md)); not merged into blaze-sim or pushed.

## Intent

The user wants Blaze UAV to be the most realistic drone simulator. This project
covers the first part of that: **crashes behave like real ones.** When the drone
hits the ground, terrain or an obstacle, the parts that hit can be damaged.
Propellers chip or break, motors stall, arms crack, parts come off. The flight
continues with the damaged drone and shows the consequences.

"Realistic" here means what the rest of Blaze already means by it:

- Every value is measured, stated by a maker, calculated from a model, or a
  labelled estimate with a range, in that order, and the app shows which.
- Nothing is tuned to make a crash look right or a test pass.
- Each model's equations name their source and are checked against exact
  solutions in tests.

## Goals

1. Measure every impact: which part, against what, the normal speed, the impulse,
   the energy lost, and the peak force from the impact model (never impulse divided by the step).
2. Propeller strikes: when a spinning disc touches something, work out the
   blade tip speed, how many blade passes hit, and the braking torque on the rotor.
3. Damage per part, from material strength and the part's own geometry:
   - propeller: intact, chipped, blade lost, destroyed;
   - motor: running, stalled (rotor blocked) or lost sync;
   - arm: intact, cracked, broken;
   - other parts: loosened, detached.
4. Damage changes the flight:
   - a chipped or broken blade loses thrust and torque and becomes unbalanced; the
     out-of-balance force spins with the rotor and shakes the drone, which the
     IMU measures;
   - a stalled or desynced motor gives no thrust;
   - a broken arm drops its motor and propeller;
   - detached parts fall as separate bodies and the drone's mass properties
     change.
5. The user sees it: live flight marks the damaged part and states what
   happened; the viewport draws missing blades and detached parts; telemetry
   records damage events; the report lists every impact and its result.
6. Every strength value can be overridden per component with a measured one.

## Non-goals (later projects)

- Moving objects (birds, other drones, people, vehicles).
- The rebound defect K4 (see below). It is measured and documented, and stays
  open here.
- Battery fire and thermal runaway: a punctured or crushed pack is reported as a
  hazard, not simulated.
- Aerodynamic realism beyond today's model, sensor realism beyond vibration.
- Structural simulation of bending and cracking (finite elements).

## Anti-goals

Building any of these counts as failing, even if the code works:

- **Tuned thresholds.** A threshold chosen because a crash "looked right".
- **Hidden estimates.** An unlabelled estimate shown as fact.
- **Random outcomes.** Damage must be repeatable: the same flight and inputs
  always give the same damage.
- **Silent baseline changes.** Changing an existing flight result or regression
  baseline without the user's OK.
- **A slower simulator.** Live flight must stay within today's limits.

## Starting point (2026-12-11)

- **Engine** (`simulation-engine/engine-core`, Rust, rapier 0.36.1, 1 ms step):
  - The drone is one dynamic rigid body, with one collider per part and the
    part's exact mass properties (`vehicle.rs`).
  - A propeller collides as its swept disc, a solid cylinder of the prop's radius,
    8 mm thick.
  - It can hit ground (a plane or imported terrain) and fixed boxes, cylinders
    and hulls, using the user's friction and restitution (`environment.rs`).
- **Contacts:** contact events record part, partner, start and end, nothing more
  (`ContactEvent`). No force, impulse or speed is kept. Nothing breaks, and thrust
  never changes after a hit.
- **Rebound defect K4:** a flat multi-point impact rebounds 65.7 mm instead of
  120 mm, and its corner impulses differ by 1.30×
  ([K4](../validation/k4-rebound.md)). Damage is judged on the first-impact
  impulse, whose total is checked against m·(1 + e)·v in tests, not on the
  rebound.
- **Inputs from the app:** parts, mass properties and propulsion come from the
  workshop (`mass-input.ts`, `aero-input.ts`), with component specs in
  `database/seed/components.v1.json`.
- **Geometry available for strength:** Sculta models give blade sections for the
  T-Motor propellers; frame parameters give the arm width and thickness.

## Approaches considered

| | Approach | Trade-off | Decision |
| --- | --- | --- | --- |
| A | **Damage layer on the existing rigid body.** Measure impacts from rapier's contact impulses, judge damage against strength from materials and geometry, then change the vehicle: propulsion, imbalance forces, removed parts and mass properties. | Builds on the tested engine, stays deterministic and fast. Break-up is event-based: parts break when a criterion is crossed, not through continuous deformation. | **Chosen** (the user handed over the choice) |
| B | Every part a separate body joined by breakable joints | Breaks would emerge from the physics, but rapier joints are springy and unstable with a 14 g prop on a 1.2 kg body at 1 kHz. It would also change the mass model and controller, and cost a lot of speed. | Rejected: less realistic in practice |
| C | Structural simulation (finite elements) | Truest bending and cracking, but not real time on a desktop | Rejected |

Propellers stay discs for collision. At 7,000 rpm a blade turns 42° per 1 ms step,
so blade-shaped colliders would pass through objects. The blade that hits is
worked out from a rotor angle the engine will integrate, together with the tip
speed.

## Design (approach A)

### 1. Impact measurement (engine)

- Each step, for every vehicle collider in contact, record:
  - the normal impulse rapier applied;
  - the relative normal and tangential speed at the contact point;
  - the contact point and normal.
- An impact runs from first contact to separation and keeps its peak force
  (impulse/dt), total impulse, and energy lost (from the body's kinetic energy
  before and after).
- These extend `ContactEvent`. Flights with no contact produce the same results
  and hashes as today.

### 2. Propeller strikes (engine)

- The engine integrates each rotor's angle (seeded at 0, deterministic).
- A strike is a contact on a propeller disc while ω > 0. For each step it gives:
  - the contact radius r (distance from the motor axis) and the blade speed ωr
    plus the relative speed;
  - how many blade passes swept the contact angle during the step, from the
    rotor angle at the start and end of the step and the blade count;
  - which blade hit first: the first blade to cross the contact angle;
  - the impulse per blade pass.
- A contact inside the hub radius is a hub contact: no blade is struck, only
  braking applies. A contact beyond the blade tip cannot happen, since the disc
  ends at the tip.
- Rotor braking: the contact's friction force at the contact radius gives a
  torque. It slows the rotor, with the reaction on the body. This is what flips a
  real drone when a prop digs into the ground.

### 3. Strength and damage criteria

Each part kind has a criterion with cited material data and its own geometry.
Every value carries a range and a source label (measured, stated, calculated or
estimate), and can be overridden per component.

| Part | Criterion | Strength from |
| --- | --- | --- |
| Propeller blade | Impact model below. The blade fails at the first station whose bending moment exceeds σ·Z: an outer station means a chip, the root means the blade is lost. | CFRP or nylon flexural strength (datasheet), with sections from the Sculta blade or from chord and thickness |
| Motor | No separate rule: the strike's braking torque enters the rotor's ω equation, so a rotor stops when braking exceeds motor torque, as in reality. The library's Tekko32 ESCs run AM32, whose source shows that stall protection never cuts the motor. Below a speed it raises the throttle (a PID on the commutation interval), and a lost sync lowers the throttle ([damage sources](../validation/damage-sources.md#esc-behaviour)). The model follows that: no cut-out, a labelled maximum boost below the stall speed, and a labelled throttle reduction on a desync, which is a deceleration above a labelled estimate. | Motor model already in the engine, ESC estimates |
| Arm | Spring-mass impact at the contact (k = 3EI/L³, m_eff = 33/140 of the arm plus its motor and prop), and the root moment against σ·Z of the arm section. Cracked at the CFRP matrix-cracking onset fraction from the research: stiffness unchanged, flagged. Broken above full strength: the motor and prop detach. | Frame parameters, CFRP laminate strength |
| Plate-mounted part | Spring-mass impact force with the part's contact stiffness, against the attachment's holding force: loosened, then detached above the researched tear-off ratio. | New per-part **Attachment** field from a closed set (screws, standoffs, strap, tape, press-fit), with a labelled holding force per method and per fastener count |
| Battery | Crush force from the same impact model: a hazard is reported, mass unchanged | Estimate, labelled |

**Blade impact model.** A blade passing through an obstacle is a cantilever hit at
radius r, not a quasi-static load: the contact lasts microseconds, far shorter
than the 1 ms step.
- The blade's effective mass at r is the Rayleigh cantilever value, 33/140 of
  the blade mass outboard of the root.
- Its stiffness at r is k = 3EI/L³.
- The peak impact force is F = v·√(m_eff·k), with v the blade speed relative to
  the obstacle (Goldsmith, *Impact*, 1960, spring-mass impact).
- That force gives the moment at each station along the blade, checked against
  that station's σ·Z.
- E, σ and the sections come from the research and the blade data. Nothing here
  depends on the step length.

**Blade data.** Package 4 adds propeller fields: blade count, material, root
chord and thickness, and a chord and thickness table along the radius.
- T-Motor props get them from their Sculta models (calculated).
- APC props get them from APC's published geometry files where they give them
  (stated).
- Any other prop gets an estimate from its diameter and pitch, labelled. It
  never drops out of the damage model.

The research sources (material datasheets, crash-test literature such as the FAA
ASSURE ground-collision drop tests of small quadcopters) are gathered and
verified first. Values the literature does not give stay labelled estimates.
Claude reviews every value and adds the table of values and sources to this
document. The user sees that table with package 4's result; the work does not
wait for it.

### 4. Effects on flight (engine)

- **Chipped or lost blade.**
  - Thrust and torque coefficients scale with the remaining blade area
    (calculated from the blade geometry).
  - The mass loss shifts the rotor's centre of mass, which gives a rotating
    force m·e·ω² applied to the body at the motor.
  - It is applied only as a body force and torque. The IMU already measures the
    specific force at its own mount from the body's motion (`sensors.rs`), so it
    sees the vibration a real one would. No separate sensor term is added, which
    would count it twice.
- **Stall or desync:** that motor's thrust and torque go to 0. A desync can
  recover when the throttle drops, as real ESCs do: labelled estimate.
- **Detachment.**
  - The part's collider leaves the vehicle body and becomes its own dynamic body,
    with its mass properties, the vehicle's velocity at that point, and its share
    of angular velocity.
  - The vehicle's mass properties are recomputed without it.
  - The flight controller is not told, just as a real one isn't. Its hover-thrust
    estimator (`hover_thrust.rs`, from PX4) adapts as it does in reality.
  - Detached parts collide with the environment and the drone. There are at most
    16 per flight.
- Damage is applied at the end of the step in which the criterion is crossed, in
  a fixed order (part index), so the outcome is deterministic.
- There is no randomness anywhere in damage. The rotor angle starts at 0 for
  every motor.

### 5. App and interface

- **IPC and recording:** damage events and impact data go through the engine
  protocol and into recordings, as a versioned addition. Old recordings still
  open.
- **Live flight:** a damaged part is outlined and a short note says what happened,
  for example "Propeller 3 lost a blade at 21 m/s tip speed".
- **Viewport:** draws the missing blade, a stopped rotor and detached parts.
- **Report:** gains a "Collisions and damage" section with every impact (part,
  partner, speed, impulse, peak g, result) and the source of each threshold.
- **Workshop:** "Crash survival" readout per part shows its thresholds and
  whether each is measured or estimated, with fields to enter measured values.
- **Damage switch:**
  - a `damage` flag in the engine's run request, from package 2 on;
  - omitted or off gives today's behaviour exactly, with the rotor angle not
    integrated;
  - the app turns it on for every new flight (existing projects included);
  - a recorded flight replays with the setting it was recorded with.

### 6. Saved results and performance

- Flights without contact keep their hashes.
- Scenarios with hard contact (drop tests, crash fixtures) may change.
  Re-recording them needs the user's OK, given with the old and new values side
  by side.
- An engine step with contacts may cost at most 10 % more than today.
- Live flight keeps today's limits: frame median ≤ 17.5 ms, p95 ≤ 35 ms, stick
  p95 ≤ 67 ms. They are measured by `tests/e2e/flight-performance.spec.ts` on the
  user's i7-9750H with the GTX 1650, as today, plus a new crash case added in
  package 8.

## Validation

- **Exact checks:**
  - a dropped box's first-impact impulse equals m·(1 + e)·√(2gh) within the
    solver's tolerance;
  - energy lost per impact matches the restitution;
  - the beam root moment matches the hand calculation;
  - the imbalance force matches m·e·ω².
- **Determinism:** two runs of the same crash give identical bytes.
- **Comparison with real crashes:** each published crash or drop measurement
  found in the research is reproduced as a scenario, and the simulated impact
  force is compared with it.
  - The target is to fall within the test's own scatter.
  - A result outside it is investigated as a model error (wrong equation or
    section), never fixed by changing a value.
  - Claude reports it to the user either way.
- **Full checks:** unit, e2e, regression and flight-performance runs, as for
  every phase.

## Rules every builder follows (Codex, Gemini and any other agent)

1. **Value order.** Values are measured, stated, calculated, or a labelled
   estimate with a low–high range, in that order. Every number in code or data
   names its source in a comment or the data record. Never choose a number
   because it makes a result look right or a test pass.
2. **Equations.** Every model names its equations and their source, and has a
   unit test against an exact or hand-calculated case.
3. **Determinism.** No unseeded randomness, no wall-clock time, no iteration over
   unordered maps in anything that affects physics.
4. **Baselines.**
   - Do not change an existing flight hash, golden file or regression baseline.
   - If one changes, stop and report the old and new values and the flights
     affected.
   - Never re-record one.
5. **Pure domain code.** Rust physics lives in `engine-core` with `cargo test`.
   App logic stays pure TypeScript in `src/domain` or feature modules with
   Vitest (ADR 0008). Protocol changes go in `electron/ipc/contract.ts` and
   `schemas.ts`, with tests.
6. **Units.** SI in the engine and domain. Millimetres only in Sculta files and
   on screen.
7. **Performance.** After any engine change, run the engine tests and report the
   step time with and without contact.
8. **Scope.** Change only the files the task names. No network, no new
   dependencies, no commits, no `prettier --write`. Keep each file's line
   endings. Style: single quotes, no semicolons.
9. **Honesty.**
   - List anything you could not run or verify.
   - If a rule cannot be met, stop and report; do not loosen the rule.
   - Reports are at most 10 lines.
10. **Gemini.** Headless Gemini cannot run commands: it writes code and tests, and
    lists what it could not verify. Claude runs every check.

## Work packages and who builds them

Models are chosen by difficulty. Codex runs first. If Codex hits its limit, the
same brief goes to the Gemini model in the fallback column. If both are out, a
Claude Sonnet or Haiku subagent runs it, with Opus reviewing. Claude reviews
every diff and runs all checks.

| # | Package | Difficulty | Builder | Fallback |
| --- | --- | --- | --- | --- |
| 1 | Research: material strengths, blade and arm sections, crash-test data, with links | Research, needs the web | Claude (web search), Sonnet subagent | — |
| 2 | Impact measurement in the engine, extended `ContactEvent`, exact tests | Core physics | Codex `gpt-6.2-astra`, high | Gemini 4 Carbon, high |
| 3 | Rotor angle, propeller strikes, rotor braking torque | Core physics | Codex `gpt-6.2-astra`, high | Gemini 4 Carbon, high |
| 4 | Strength data: propeller blade fields, the part **Attachment** field, seed values with sources, the per-part criteria as pure functions | Standard | Codex `gpt-6.2-sol`, medium | Gemini 4 Neon, high |
| 5 | Damage effects: thrust loss, imbalance force into the body and IMU, stall and desync | Core physics | Codex `gpt-6.2-astra`, high | Gemini 4 Carbon, high |
| 6 | Detached parts as bodies, mass properties recomputed | Hardest | Codex `gpt-6.2-astra`, xhigh | Gemini 4 Carbon, high |
| 7 | Protocol, recording format, telemetry channels | Standard | Codex `gpt-6.2-sol`, medium | Gemini 4 Neon, high |
| 8 | Live flight, viewport, report, workshop readout | Standard UI | Codex `gpt-6.2-sol`, medium | Gemini 4 Neon, medium |
| 9 | Guide pages, labels, DEVLOG | Simple | Codex `gpt-6-luna`, low | Gemini 4 Hydrogen |

Order: 1 and 2 together, then 3, 4, 5, 6, 7, 8, 9. Each package is one brief that
quotes these rules, names its files and tests, and ends in a review by Claude
before the next one starts.

## Left to the builder

- Rapier API details for reading contact impulses and moving a collider to a new
  body.
- File and function names inside the engine.
- How the viewport draws a missing blade (hiding one blade of the catalog model,
  or a simplified mesh).

## Calls made by Claude after the design review

A reviewer read this design as its builder would and raised 12 questions. Each is
settled above, as Claude's call:

- blade impact model (Rayleigh cantilever, spring-mass impact);
- blade data fields for every propeller;
- strike geometry (contact radius, first blade to cross, hub contacts);
- stall from the rotor's own dynamics plus ESC stall protection;
- an Attachment field per part;
- vibration as a body force only;
- the controller is not told about lost parts;
- a `damage` flag in the run request, on for every new flight, recordings replay
  as recorded;
- no randomness;
- the performance benchmark;
- the real-crash comparison target;
- Claude reviews the research values.

The user can overrule any of them.

## Values and sources

The cited values, their ranges and source classes (measured, stated, calculated,
estimate) are in [`documentation/validation/damage-sources.md`](../validation/damage-sources.md).
Solid sources cover CFRP and glass-nylon strength, the blade sections and four
small-drone impact tests; fastener, battery, ESC threshold and contact-stiffness
values are labelled estimates. Claude reviews them before package 4 uses them.
