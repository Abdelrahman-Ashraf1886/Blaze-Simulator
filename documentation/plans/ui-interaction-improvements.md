# UI interaction improvements: design

Status: approved 2026-12-25. Build plan: `ui-interaction-build-plan.md`. Written 2026-12-25 against `a086755`, branch `blaze-sim`.

Mockups: `ui-interaction-mockups.html` (open in a browser; numbers in it are examples).

Phases 1–3 are designed in full. Phases 4–7 are outlined and get their own design before they are built.

## Intent

The docked workbench redesign made the app calmer to look at. This work makes it better to *use*: long jobs show progress, a running flight is hard to lose by accident, and a recording takes you to the moment something broke.

**Goals**

- You can see what a batch of scenarios is doing, stop it, and come back to its results.
- Leaving a running flight is a choice. The main flight values are readable at a glance.
- Damage in a recording is one click away.

**Not goals:** new dependencies, simulation engine changes, a new recording format, a light theme, decorative motion.

**This fails if** a result is shown for a build it was not flown with, a live number is animated or delayed, a prompt blocks Stop, or the smallest window (880×560) stops working.

## Approaches

| | Trade-off |
|---|---|
| **A. Rebuild the chosen patterns on Blaze's own parts (recommended)** | Keeps `DESIGN.md`, Radix and CSS-only motion. We write the code ourselves. |
| B. Copy the beUI components in | Faster start, but adds `motion` and `@tanstack/react-virtual`, plus rounded, spring-animated styling we would then remove. |
| C. Buy a Pro kit (affectUI, OrbUI, HorizonX) | Costs money, restricts redistribution, and aims at chat apps and marketing pages. |

## What the reference components do

Read from published MIT source: beUI, Origin UI Vue, and affectUI's free set. No paid code was read or used.

| Component | Behaviour worth keeping | Left out |
|---|---|---|
| beUI Todo List | Four states (pending, in progress, completed, cancelled), each with an icon **and** a screen-reader word; "3 of 9" in the header; `aria-live="polite"` list | Strike-through, springs, folding itself when done |
| affectUI Progress Tracker | Real `role="progressbar"` with "3 of 9 done" as its value text | Shine sweep, 1.1 s bar |
| affectUI Number Input | Arrow = 1 step, Page Up/Down = 10; first step from an off-grid value lands on the grid; clamps at limits | Rolling digits |
| Origin UI Slider | Plain track, range and thumb. It has no event marks, so ours are our own | – |
| beUI Command Palette | Highlight follows the row's *id*, not its position; whole-word and word-start matching before fuzzy; Enter ignored during text composition | Virtual list (we have dozens of commands, not hundreds) |
| beUI Message Scroller | Follows new messages only while the reader is within 56 px of the end; otherwise shows "Jump to latest" | Preview rail |

## Phase 1: Scenarios

**Today.** Results live in the page's own state, so leaving loses them. "Run all" shows only "Running…" on one row and has no stop button.

**Design**

```
Built-in scenarios  9
Running 3 of 9 · Added payload            [Stop after this one]
[=======--------------]
 ✓ Balanced hover        Pass
 ✕ Wind hold             Fail
 ◌ Added payload         Running
 · Gust recovery         Waiting
 – Terrain               Skipped: enter a terrain first
```

- The progress line and bar appear only during "Run all". Each existing row shows its state; there is no second list.
- **"Stop after this one", not "Cancel".** The engine has no command to interrupt a scenario. The current one finishes and keeps its result; the rest are marked "Not run".
- Skipped rows give the reason the card already computes (`missingEntry`, `missingProjectInput`).
- Each result's check table folds behind a "Checks" link. Failed scenarios open by themselves; passed ones stay folded. Today every table is always open, which makes a batch of nine very long.
- After a batch: "7 passed, 1 failed, 1 skipped".
- Results move to a new store, `src/stores/scenario-runs.ts`, kept per project until the app closes. Recordings remain the permanent copy.
- Leaving the page still stops the batch after the current scenario, as today. The engine is shared with the flight page, so a batch must not go on in the background.

**A result must match its build.** Today this is an object identity check, which cannot survive leaving the page. The store keeps a key made from everything sent to the engine: flight inputs, damage settings, **saved tuning**, and that scenario's entered values. Any difference hides the result behind "Build or conditions changed since this run". Tuning matters: it is read at run time today, so a kept result could otherwise outlive a tuning change. Terrain enters the key by asset ID, not by its height grid.

**Files:** `ScenariosPage.tsx`, new `src/stores/scenario-runs.ts`, `tests/e2e/scenarios.spec.ts`, new unit test for the store and key.

**Done when:** results survive leaving and returning; changing the build, tuning or an entry hides them; Stop leaves later rows "Not run".

## Phase 2: Flight

### 2a. Ask before leaving a running flight

- Dialog: "Stop this flight?" with **Keep flying** (focused) and **Stop and leave**. A recording is saved up to that point.
- Shown only when the page or project changes during a run. Changes to the address's `?field=` part do not trigger it.
- The flight keeps running behind the dialog. Opening it clears held keys, as losing focus does today.
- `useBlocker` needs React Router's data router, and `App.tsx` uses `HashRouter`. Switch to `createHashRouter` with `createRoutesFromElements` and `RouterProvider`, both in the installed 8.5.2. Routes and addresses stay the same.
- Risk: every page goes through the router, so this lands as its own commit with the full e2e suite run. `PageErrorBoundary` still catches page errors.
- Limits: the guard cannot stop a direct change to `location.hash`. No app code navigates that way; some tests do. Closing the window is unchanged.

### 2b. Instrument strip

One line in the existing strip under the view, not a floating card:

```
ALT 12.4 m   V/S +0.3 m/s   SPD 4.1 m/s   HDG 087°   BAT 15.2 V · 412 mAh used
```

| Value | Source | Wording |
|---|---|---|
| Altitude | `frame.comM[2]` | Height of the centre of mass above world zero, **not** above the ground; the help tip says so |
| Vertical speed | `linearVelocityMps[2]` | Signed |
| Speed | Horizontal part of `linearVelocityMps` | Ground speed, not airspeed |
| Heading | `heading(frame)`, turned clockwise, 0–359° | Relative to world +X. The world defines no north, so never "N" |
| Battery | `packVoltageV`, `chargeUsedMah` | Amber within 5 % of the user's own cut-off. No percentage: no state of charge is computed |

Monospace digits at fixed width, no animation. At 880 px it wraps to two lines rather than hiding a value.

### 2c. Say when the keyboard is not flying

While running on the keyboard without focus on the view: amber "Keyboard is not controlling the drone" and a **Resume control** button that focuses the view. Not shown when paused or when a controller is in use.

**Files:** `App.tsx`, `FlightPage.tsx`, `FlightView.tsx`, new `FlightInstruments.tsx`, new `LeaveFlightDialog.tsx`, `flight-live.spec.ts`, `flight-fullscreen.spec.ts`, new unit test for the values.

**Done when:** a sidebar click mid-flight asks first; Keep flying loses no simulation time; each strip value matches the frame; the focus cue appears and clears.

## Phase 3: Replay marks

**Today.** The replay position is a plain slider with no sign of where damage happened.

**Design**

```
      ▲        ▲▲                 ▲
|-----●--------------------------------|
Damage  [Previous] [Next]   2 of 4 · 6.412 s · Propeller 2 lost a blade
```

- Marks sit above the slider at each `DamageEvent.timeS`, from `api.readDamage(id)`. This works for live flights and scenarios.
- Red for faults, amber for warnings, green for a motor restart, using `damageSeverity`; text from `damageNote`, part names from `reportPartNames`. Shape and text carry the meaning as well as colour.
- Clicking a mark, Previous or Next pauses and moves the shared cursor, so the graphs move too.
- Marks closer than 8 px merge into one with a count. Previous/Next still visit every event.
- Marks are for the pointer. The keyboard uses Previous/Next, so 40 events do not add 40 Tab stops.
- No events: no row. If the log cannot be read, say so.

**Collisions without damage are not marked, because they are not in the file.** Recordings store what was sent *to* the engine, plus samples, damage and detached parts. Contacts come back in the engine's replies, which are never written. The flight report has the same gap: its Impacts table and scenario result look for replies in the file. Fixing that means extending the recording format, which is separate work. The row is therefore labelled "Damage", not "Collisions".

**Files:** `ReplayPanel.tsx`, new `replay-marks.ts` (position and merging, pure), `tests/e2e/replay.spec.ts`, new unit test.

**Done when:** a recorded crash shows marks at the logged times; clicking moves the 3D view and graphs; an undamaged run looks as it does today.

## Phases 4–7 (outline)

4. **Faster editing.** Arrow keys step number fields, Shift for ten. Each field states its own step. Search, sort and a project filter for Telemetry runs.
5. **Quick navigation.** Ctrl+K palette for pages, projects and common actions. Workshop and Electrical already handle other Ctrl keys, so check them for a clash.
6. **Assistant.** Show each real check as it runs; follow new messages only when already at the end.
7. **Polish.** Sliding tab marker, smooth folding, press feedback, project actions always visible. Needs a small change to the motion rule in `DESIGN.md`.

## Constraints for every phase

- `DESIGN.md` applies: no floating cards, colour only for meaning, five type sizes, 4/6 px corners.
- Any motion is CSS only, behind `motion-safe:`, and never applied to live flight numbers.
- No Prettier. Style is checked with `npm run lint` and `npm run typecheck`.
- Each phase ends with unit tests, its e2e specs, lint and typecheck, then screenshots at 880×560 and a normal window size.

## Left to the builder

Exact spacing, icon choice, component splits, and wording that keeps the meaning above.
