# UI interaction improvements: build plan (phases 1–3)

> **For agentic workers:** you own ONE task. Edit only the files it lists. Another agent is editing the other tasks' files in the same folder.

**Goal:** scenario batches that show progress and keep results, a running flight that is hard to lose by accident, and damage marks in replay.

**Architecture:** three independent slices with no shared files. New logic goes in small pure modules or a zustand store, tested without a browser; the pages only draw it.

**Tech stack:** Electron, React 19, TypeScript, Tailwind v4, Radix, zustand, react-router 8.5.2, vitest, Playwright.

**Spec:** `ui-interaction-improvements.md` (approved 2026-12-25). Look and wording: `ui-interaction-mockups.html`.

## Global constraints

- No new dependencies, engine changes, or recording format changes. Never run Prettier. Match the style around you (single quotes, no semicolons, long lines).
- `documentation/DESIGN.md` applies: no floating cards, colour only for meaning and never alone, existing text sizes and tokens, 4/6 px corners.
- Live flight numbers are never animated or delayed. Any other motion is CSS behind `motion-safe:`.
- Everything works at 880×560.
- Plain wording, British spelling. Comments only where the reason is not obvious.
- Write the failing test first, see it fail, then the code. Do not commit.

## Review focus

1. A flight ends by itself while the leave dialog is open: leaving goes ahead, nothing hangs (Task 2).
2. Tuning is changed on another page after a scenario run: the kept result is hidden (Task 1).
3. The page is left and reopened while the last scenario is still running: its row still says Running and no second run can start (Task 1).
4. Several damage events at the same instant: Next and Previous still visit each one (Task 3).
5. A damage event outside the recorded sample range: its mark stays on the track (Task 3).

---

### Task 1: Scenarios

**Files:** modify `src/features/scenarios/ScenariosPage.tsx`, `tests/e2e/scenarios.spec.ts`, `tests/unit/scenario-protocol.test.ts` (it renders `ScenarioCard`), `documentation/guide/video/capture.mjs` (only if a selector it uses changes); create `src/stores/scenario-runs.ts`, `tests/unit/scenario-runs.test.ts`.

**Produces** in `src/stores/scenario-runs.ts`:

```ts
export type RunState = { status: 'running' } | { status: 'done'; result: ScenarioRunOutput } | { status: 'error'; message: string }
export interface StoredRun { key: string; state: RunState }
export interface Batch { names: BuiltinScenarioName[]; current: number; skipped: number; status: 'running' | 'stopping' | 'stopped' | 'finished' }
/** Everything the engine is sent for this scenario. Null while the build or conditions are not ready. */
export function scenarioRunKey(gate: FlightGate, terrainAssetId: string | undefined, damage: DamageConfig | undefined, tuning: TuningOverrides, info: BuiltinInfo, entries: ScenarioEntries): string | null
interface ScenarioRunsState {
  projects: Record<string, { runs: Partial<Record<BuiltinScenarioName, StoredRun>>; entries: ScenarioEntries; batch: Batch | null }>
  setEntries(projectId: string, patch: Partial<ScenarioEntries>): void
  setRun(projectId: string, name: BuiltinScenarioName, run: StoredRun): void
  /** Runs one after the other. After stop(), the current one finishes and the rest never start. */
  runBatch(projectId: string, names: BuiltinScenarioName[], skipped: number, runOne: (name: BuiltinScenarioName) => Promise<void>): Promise<void>
  stop(projectId: string): void
}
export function createScenarioRunsStore(): …   // like createPricesStore in src/stores/prices.ts
export const useScenarioRuns = createScenarioRunsStore()
```

- [ ] **Unit tests** (`scenario-runs.test.ts`), then the store:
  - key: same inputs give the same key; changing a gate input, damage, one tuning override, the terrain asset ID, or this scenario's own entry changes it; the payload mass does not change `com_offset`'s key; the key does not contain the terrain height grid; a gate that is not ok gives `null`.
  - batch: `stop()` during the second of four lets the second finish, never calls the third, and ends as `'stopped'`; without a stop it ends as `'finished'`; a `runOne` that rejects does not leave the batch `'running'`.
  - runs of one project are not visible under another.
- [ ] **Page.** Entries, runs and batch come from the store, so all survive leaving and returning. Load saved tuning on mount and again before each run (as now); keep the last read in page state for the current key. A stored run is shown only when its key equals the current key; `status: 'running'` is always shown. `busy` is true when any project has a running scenario, because they share one engine.
- [ ] Leaving the page calls `stop(projectId)`; the current scenario's result is still stored.
- [ ] **Progress**, directly above the list, only once a batch exists. Running: "Running 4 of 8", the scenario's title, a **Stop after this one** button (disabled after it is pressed, text "Stopping after this one…"), and a 4 px bar with `role="progressbar"`, `aria-valuenow` = scenarios done, `aria-valuemax` = total, `aria-valuetext` "3 of 8 done". Finished: "Finished", "7 passed", "1 failed", "1 skipped" (leave out zero counts except passed; runs with an engine error count as "1 did not run"). Stopped: "Stopped after 4 of 8", the same counts, and "4 not run". When stored results no longer match the build: "Build or conditions changed since these runs" (warn) and "Run again to see results for the current build." This last line also shows for single runs with no batch. Test IDs: `scenario-progress`, `scenario-stop`, `scenario-stale`. The text part is `aria-live="polite"`.
- [ ] **Rows.** Before the title, a state icon with a screen-reader word: CircleCheck ok, CircleX fault, LoaderCircle accent (`motion-safe:animate-spin`), Circle subtle for waiting, CircleMinus subtle for not run, CircleMinus warn for skipped. Keep the title column aligned when a row has no state. In the third column: the verdict (keep `scenario-verdict-*` with its current texts and `data-passed`), "Running", "Waiting", "Not run", or for a skipped row the reason already shown by `scenario-need-*`. Failed runs add the count, "1 of 3 checks failed".
- [ ] **Folding.** The details of a finished run (`scenario-result-*`: changes, check table, summary) open and close with a link-style button "Checks" / "Hide checks" next to the verdict, with `aria-expanded` and `aria-controls`; test ID `scenario-toggle-*`. Failed runs start open, passed ones closed. Early-stop and recording errors are always visible.
- [ ] **E2E.** Update the existing test for folded details. Add: during Run all, progress is visible, Stop leaves later rows "Not run"; go to another page and back, and results are still there; change the payload mass, and that result is replaced by the changed-since line; change `THR_MDL_FAC` or any tuning value through the app's API, reopen the page, and results are hidden. (The coordinator runs e2e.)

### Task 2: Flight

**Files:** modify `src/app/App.tsx`, `src/features/flight/FlightPage.tsx`, `src/features/flight/FlightView.tsx`, `src/components/ui/dialog.tsx` (optional props only), `tests/e2e/flight-live.spec.ts`, `tests/e2e/flight-fullscreen.spec.ts`; create `src/features/flight/FlightInstruments.tsx`, `src/features/flight/LeaveFlightDialog.tsx`, `src/features/flight/instruments.ts`, `tests/unit/flight-instruments.test.ts`.

- [ ] **Router.** Replace `HashRouter`/`Routes` with one `createHashRouter(createRoutesFromElements(…))` and `RouterProvider`. Same paths, elements and catch-all redirect. `PageErrorBoundary` must still catch page errors. React Router's own error screen must not appear for an error outside a page: today such an error reaches the root, so rethrow it from a small root error element.
- [ ] **Values.** `instruments.ts`, pure, tested first:

```ts
export interface Instruments { altitudeM: number; verticalMps: number; speedMps: number; headingDeg: number; packVoltageV: number; chargeUsedMah: number; low: 'voltage' | 'charge' | null }
export function headingRad(frame: Pick<FlightFrame, 'quaternion'>): number   // moved from FlightPage's heading()
export function instruments(frame: FlightFrame, cutoff: { type: CutoffType; value: number } | null): Instruments
```

  Altitude `comM[2]`; vertical `linearVelocityMps[2]`; speed `hypot(vx, vy)`; heading turned clockwise from +X, a whole number 0–359 (yaw +90° → 270, yaw −90° → 90, yaw +0.1° → 0, never 360 or −0). `low` is `'voltage'` at or below cut-off × 1.05, `'charge'` at or above cut-off × 0.95, for the user's own cut-off type only.
- [ ] **Strip.** `FlightInstruments` is a `dl` above `FlightRunStrip` in the same strip, shown while running: Altitude 12.4 m, Vertical +0.3 m/s, Speed 4.1 m/s, Heading 087°, Battery 15.2 V · 412 mAh used. Plex Mono digits padded to a fixed width so nothing shifts; negative zero never shown; wraps at 880 px. When low, only the value that is low turns amber and "Cut-off at 14 V" (or mAh) follows. A HelpTip says: altitude is the centre of mass above world zero, not above the ground; speed is over the ground, not airspeed; heading is clockwise from world +X, and the world defines no north. Test IDs `flight-instruments`, `flight-instrument-{altitude,vertical,speed,heading,battery}`. No live region.
- [ ] **Focus cue.** `FlightView` reports whether the view itself (not a child) has focus. While running, not paused, with no controller selected and no focus: a `role="status"` row above the instruments, keyboard icon, warn colour, "Keyboard is not controlling the drone", and a **Resume control** button that focuses the view. Test ID `flight-keyboard-cue`.
- [ ] **Leave dialog.** `useBlocker` blocks only when running and the pathname changes. Title "Stop this flight?"; text "Leaving this page ends the flight." plus, only when this run is being recorded, " The recording is saved up to this point." Buttons **Stop and leave** (secondary) and **Keep flying** (primary, focused on open). Escape and Close mean Keep flying, which resets the blocker and focuses the view; Radix must not then move focus back to the sidebar link. Opening clears held keys. Stop and leave only stops the run; one effect calls `proceed()` when blocked and no longer running, so a flight that ends by itself behind the dialog also leaves. The simulation keeps running behind the dialog. The hook must sit above the page's early return for SITL. Test ID `leave-flight`.
- [ ] **E2E.** Sidebar click mid-flight shows the dialog with Keep flying focused; the flight time still rises behind it; Keep flying stays, the view has focus and no cue shows; a second click and Stop and leave reaches the page and the run is saved closed; no dialog when stopped. The strip's altitude matches the Debug panel. Focusing a side-panel tab shows the cue; Resume control clears it. Check other specs that leave a running flight by clicking and list any that now meet the dialog. (The coordinator runs e2e.)

### Task 3: Replay marks

**Files:** modify `src/features/telemetry/ReplayPanel.tsx`, `tests/e2e/crash.spec.ts`; create `src/features/telemetry/replay-marks.ts`, `tests/unit/replay-marks.test.ts`.

**Produces** in `replay-marks.ts` (pure):

```ts
export interface DamageMark { fraction: number; events: number[]; severity: DamageSeverity }
export function eventTime(event: Pick<DamageEvent, 'timeS'>, firstS: number, lastS: number): number   // clamped
/** Sorted by time. An event joins the previous mark when it is less than minGapPx from that mark's FIRST event. */
export function damageMarks(events: readonly DamageEvent[], firstS: number, lastS: number, widthPx: number, minGapPx?: number): DamageMark[]   // minGapPx = 8
export interface ChosenEvent { index: number; timeS: number }
/** The chosen event while the cursor is still at its time; otherwise the last event at or before the cursor; -1 before the first. */
export function currentEvent(events: readonly DamageEvent[], timeS: number, chosen: ChosenEvent | null, firstS: number, lastS: number): number
/** Next: current + 1. Previous: the current event when the cursor is past it, else current - 1. null when there is none. */
export function stepEvent(events: readonly DamageEvent[], timeS: number, chosen: ChosenEvent | null, direction: 1 | -1, firstS: number, lastS: number): number | null
```

- [ ] **Unit tests**, then the module: fractions at the start, middle and end; events 7 px apart merge and 8 px apart do not; a long chain of close events does not collapse into one mark; the mark takes the worst severity (fault, then warn, then ok); events outside the range clamp to 0 and 1; `firstS === lastS` and `widthPx === 0` give finite fractions; three events at one time are visited in turn by Next, then in reverse by Previous; Previous between two events goes to the earlier one; ends return null.
- [ ] **Loading.** Read `api.readDamage(id)` once per recording, ignore a late answer for another recording, and sort events by time, keeping file order for equal times. Names from `reportPartNames`, with motors, parts and the damage config taken from the header the way `report/report-data.ts` (`recorded.damageConfig`) and `report/ReportPage.tsx` do.
- [ ] **Marks** sit directly above the slider, in a wrapper that takes the slider's place in the row, so both have the same width. A native slider's thumb travels from 8 px to width − 8 px: place marks on that same path. Measure the width with `ResizeObserver`. Each mark is a `button` with `tabIndex={-1}`, a small down-pointing triangle (filled for fault, outline for warn and ok) in `text-fault` / `text-warn` / `text-ok`, a count when it holds more than one, and a label with each event's `damageNote`. Clicking it goes to its first event. Test ID `replay-damage-mark`.
- [ ] **Row** under the slider, test ID `replay-damage`: heading "Damage", "2 of 4" (or "4 events" before the first), **Previous damage** and **Next damage** as accessible names with visible text "Previous" and "Next", then the current event's time to 3 decimals and its `damageNote` in the severity colour, `aria-live="polite"` only while not playing. Going to an event pauses and calls `cursor.set(eventTime(…))`.
- [ ] No events and no error: no marks and no row, the panel exactly as today. On failure: "The damage log could not be read: …" in `text-fault`. With `integrityError`: show the events and "The damage log is incomplete."
- [ ] **E2E.** In `crash.spec.ts`, after the crash recording exists and before its report is opened, open the run in Telemetry: at least one mark; Next damage sets Replay time to the first event's time and shows its text; the graph's readout moves too. (The coordinator runs e2e.)

---

### Coordinator

- [ ] Review each diff against the spec. Run unit tests, typecheck and lint.
- [ ] Commit in this order: router alone, after the full e2e suite; then flight, scenarios, replay.
- [ ] Screenshots of all three pages at 880×560 and 1280×800. DEVLOG entry.

## Who does what

| Task | Agent | Why |
|---|---|---|
| 1 Scenarios | Claude subagent (Sonnet) | Standard UI and state work with an exact brief |
| 2 Flight | Codex `gpt-6.2-sol`, high | Hardest: the router carries every page, and the flight page has delicate focus and timing |
| 3 Replay | Antigravity `gemini-4-neon-high` | Small, self-contained, mostly pure functions |
| Plan, review, tests | Claude (this session) | |
