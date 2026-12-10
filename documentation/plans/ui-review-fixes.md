# UI Review Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the eight major issues of the 10 December 2026 UI review, plus minor issues 9, 10 and 12.

**Architecture:** The current project lives in the existing projects store and the sidebar builds its links from it. Links into another page carry their target in the URL, and the page that owns the field opens and focuses it. Everything else is a local change to an existing component, with logic pulled into small pure functions where a unit test needs it.

**Tech Stack:** Electron, React 19, TypeScript, Tailwind v4, Radix dialog/popover, zustand 5, react-router 8 (HashRouter), three/React Three Fiber, vitest, Playwright.

**Spec:** `.ui-design/reviews/full-ui_20261210_174500.md` (issues 1–10 and 12). Line numbers below are for commit `043d173`; the report was written against `50d76e7`.

## Global Constraints

- No new dependencies.
- Never run `prettier --write`. The repo has no config, so it reformats whole files.
- Work on a branch `ui-review-fixes` cut from `blaze-sim`. Do not push without the user's OK.
- Stage only the files a task names, never `git add -A`. The checkout holds other people's uncommitted work: `src/features/workshop/PartsModel.tsx`, `src/three/catalog/`, `tests/e2e/inspection.spec.ts`, `tests/unit/catalog-models.test.ts`, and screenshots. End-to-end runs rewrite tracked PNGs under `documentation/screenshots/`; do not commit those.
- Commit messages are one imperative sentence, as in `git log` ("Add a shared type scale and UI building blocks").
- `documentation/DESIGN.md` applies: cyan is interactive or selected, red is fault or destructive, sentence case, words in the sans face.
- Layouts must work from 880×560 to 2560×1440 and at 200 % zoom, without horizontal overflow.
- `src/lib/prefs.ts` is for UI conveniences only, never project data.
- Keep existing `data-testid` values.
- Unit tests run in node without a DOM. Render components with `renderToStaticMarkup` through a Vite server, as in `tests/unit/tuning-panel.test.ts:45-60`.
- End-to-end tests run against `out/`, so run `npx electron-vite build` before every `npx playwright test`.

## Review Focus

1. **Switching project while a save is in flight.** An edit made just before changing page or project is still saved to the project it belongs to. (Task 3)
2. **The remembered project was deleted or the data folder changed.** The sidebar falls back to the chooser instead of linking to "This project no longer exists". (Task 3)
3. **Adding a preset's parts fails after the project was created.** No half-made project is left behind, or the message says one was. (Task 4)
4. **Tuning edited again while an earlier save is still running.** The newer edit survives. (Task 7)
5. **An 80-character project name without spaces** in the sidebar at 880×560 and at 200 % zoom. It truncates and nothing scrolls sideways. (Task 3)

Out of scope: Issue 11 (leaving a running flight), the other minor issues and suggestions, and unsaved tuning when the app quits (drafts are kept in memory only).

---

## File map

| File | Responsibility |
|---|---|
| `src/app/PageErrorBoundary.tsx` (new) | Catches a page's render error; Retry and Dashboard |
| `src/app/ProjectSwitcher.tsx` (new) | Current project in the sidebar |
| `src/app/nav.ts` | Nav items plus pure route helpers |
| `src/stores/projects.ts` | Adds the current project |
| `src/features/workshop/assembly-store.ts` | Adds `openAssembly`: save, then load |
| `src/features/projects/create-project.ts` (new) | Create from a frame or preset, with rollback |
| `src/components/ui/button.tsx` | Adds `disabledReason` |
| `src/features/tuning/draft-store.ts` (new) | Unsaved tuning per project |
| `src/features/flight/field-links.ts` (new) | URLs that carry a link target |
| `src/three/scene-environment.tsx` (new) | `SceneEnvironment`, moved out of the workshop viewport |

---

### Task 1: Stop the window scrolling and show the active tool (Issues 2, 12)

**Files:**
- Modify: `src/app/AppShell.tsx:19`, `src/features/workshop/WorkshopPage.tsx:501-504`, `src/components/ui/toolbar.tsx:42`
- Test: `tests/e2e/layout.spec.ts` (new)

**Interfaces:**
- Produces: `expectNoWindowScroll(page: Page): Promise<void>` in `tests/e2e/helpers.ts`, used by Task 3.

- [ ] **Step 1: Write the failing test.** Add the helper, then `test('only panels scroll, never the window')`, which uses `buildQuad` and runs at 1440×900 and 880×560 on `#/workshop/<id>`, `#/electrical/<id>` and `#/flight/<id>`:

```ts
export const expectNoWindowScroll = (page: Page) => expect.poll(() => page.evaluate(() => {
  const d = document.scrollingElement!
  return [d.scrollHeight - d.clientHeight, d.scrollWidth - d.clientWidth]
})).toEqual([0, 0])
```

On those three routes also assert that `main` has `scrollHeight === clientHeight`. In `tests/e2e/replay.spec.ts`, call the helper after the replay canvas is visible (line 59).

- [ ] **Step 2: Run it.** `npx electron-vite build; npx playwright test tests/e2e/layout.spec.ts tests/e2e/replay.spec.ts`. Expected: FAIL; the telemetry run overflowed by 505 px in the review build.
- [ ] **Step 3: Implement.** Add `relative` to the class of `<main>` and of the `project-sections` div. The cause is absolutely positioned `sr-only` elements whose scroll container is not positioned. Both changes were tried in a trial build and gave 0 px on every route.
- [ ] **Step 4: Active tool style.** In `ToolButton`, replace `pressed && 'text-fg'` with `pressed && 'bg-hover text-accent hover:text-accent'`, the style `SegmentButton` uses.
- [ ] **Step 5: Run the tests again.** Expected: PASS.
- [ ] **Step 6: Commit.** `Keep scrolling inside panels and highlight the active tool`

---

### Task 2: Contain page errors (Issue 8)

**Files:**
- Create: `src/app/PageErrorBoundary.tsx`
- Modify: `src/app/AppShell.tsx:20`
- Test: `tests/e2e/diagnostics.spec.ts`

**Interfaces:**
- Produces: `class PageErrorBoundary extends Component<{ resetKey: string; children: ReactNode }>`

- [ ] **Step 1: Write the failing test** `a page that fails to render leaves the app usable`. Open a project's workshop, then break and later restore its document through the existing test hook:

```ts
await page.evaluate(() => {
  const w = window as any
  w.savedStore = w.__blazeTest.assembly
  w.savedDoc = w.savedStore.getState().doc
  w.savedStore.setState({ doc: { ...w.savedDoc, parts: null } })
})
const failure = page.getByTestId('page-error')
await expect(failure.getByRole('alert')).toContainText('This page stopped working')
await expect(page.getByTestId('status-bar')).toBeVisible()
await page.evaluate(() => (window as any).savedStore.setState({ doc: (window as any).savedDoc }))
await failure.getByRole('button', { name: 'Retry' }).click()
await expect(page.getByTestId('viewport-3d').locator('canvas')).toBeVisible()
```

Break it a second time, click `nav-/components`, and expect the Components heading with `page-error` gone.

- [ ] **Step 2: Run it.** `npx electron-vite build; npx playwright test tests/e2e/diagnostics.spec.ts`. Expected: FAIL, `page-error` not found.
- [ ] **Step 3: Implement the boundary.**
  - State is `{ error: Error | null; resetKey: string }`. `getDerivedStateFromProps` clears the error when `resetKey` changes, so ordinary navigation does not remount pages.
  - `componentDidCatch` calls `getApi().diagnostics.reportRendererError(error.stack ?? error.message)`. Errors caught by a boundary do not reach the window `error` listener in the preload.
  - The fallback has `data-testid="page-error"`, an alert "This page stopped working.", the error message, a **Retry** button that clears the error, and a **Dashboard** link to `/`.
- [ ] **Step 4: Use it.** In `AppShell`, wrap `<Outlet />` with `<PageErrorBoundary resetKey={pathname}>`, from `useLocation()`.
- [ ] **Step 5: Run the test again.** Expected: PASS.
- [ ] **Step 6: Commit.** `Contain page errors so the rest of the app stays usable`

---

### Task 3: Keep the current project while navigating (Issue 1)

**Files:**
- Create: `src/app/ProjectSwitcher.tsx`
- Modify: `src/stores/projects.ts`, `src/app/nav.ts`, `src/app/Sidebar.tsx:38-60,131-150`, `src/app/AppShell.tsx`, `src/features/workshop/assembly-store.ts`, `src/features/workshop/WorkshopPage.tsx:109,212-228`, `src/features/electrical/ElectricalPage.tsx:95,112-121`
- Test: `tests/unit/stores.test.ts`, `tests/unit/nav.test.ts` (new), `tests/unit/assembly-store.test.ts`, `tests/e2e/current-project.spec.ts` (new)
- Update for the new navigation: `tests/e2e/analysis.spec.ts:97-99`, `electrical.spec.ts:101-102,151-152,163-164,183-184`, `links.spec.ts:102-103`, `phase3-acceptance.spec.ts:49-53,101-102,153-154`, `phase3-performance.spec.ts:197-204`, `tuning.spec.ts:46-47,62-63`, `guide-screenshots.spec.ts:20-23`, `tests/regression/packaged.spec.ts:90-91`, `documentation/guide/video/capture.mjs:25-29`

**Interfaces:**
- Consumes: `expectNoWindowScroll` (Task 1).
- Produces:
  - On the projects store: `currentId: string | null` and `setCurrent(id: string | null): void`
  - In `nav.ts`: `NavItem.projectScoped?: true`, `projectInPath(pathname: string): string | null`, `navTarget(item: NavItem, currentId: string | null): string`, `isActivePath(path: string, pathname: string): boolean`, `switchTarget(pathname: string, projectId: string): string`
  - In `assembly-store.ts`: `openAssembly(projectId: string, store?: typeof useAssembly): () => void`

- [ ] **Step 1: Write the failing store tests** in `stores.test.ts`, stubbing `window.localStorage` as `tests/unit/input-render.test.ts:43-47` does:
  - `remembers the current project`: after `setCurrent('a')`, a second `createProjectsStore` starts with `currentId === 'a'`.
  - `forgets a current project that no longer exists`: with `currentId` `'gone'`, `load()` returning only `a` gives `null`. A failed `load()` keeps `'gone'`.
  - `forgets the current project when it is deleted`: `remove('a')` gives `null`; removing another project keeps it.
- [ ] **Step 2: Write the failing route tests** in `nav.test.ts`:

```ts
expect(projectInPath('/flight/p1')).toBe('p1')
expect(projectInPath('/flight')).toBeNull()
expect(projectInPath('/telemetry/report/r1')).toBeNull()
expect(navTarget(item('/flight'), 'p1')).toBe('/flight/p1')
expect(navTarget(item('/flight'), null)).toBe('/flight')
expect(navTarget(item('/components'), 'p1')).toBe('/components')
expect(isActivePath('/', '/flight')).toBe(false)
expect(isActivePath('/flight', '/flight/p1')).toBe(true)
expect(switchTarget('/tuning/p1', 'p2')).toBe('/tuning/p2')
expect(switchTarget('/settings', 'p2')).toBe('/workshop/p2')
```

- [ ] **Step 3: Write the failing save test** in `assembly-store.test.ts`, `saves an edit made during a save before opening another project`. Hold project A's first save open, edit A again, call `openAssembly('b', store)`, then release the save. Expect two saves for `a`, the second holding the later edit, both before `assembly.load('b')`. Also: calling the returned cancel function before the save is released means `b` is never loaded.

Today `load()` sets `dirty = false` while `flush()` is still waiting, so that second edit is lost. The project chooser used to hide this by putting a page between the two projects.

- [ ] **Step 4: Run them.** `npx vitest run tests/unit/stores.test.ts tests/unit/nav.test.ts tests/unit/assembly-store.test.ts`. Expected: FAIL, the functions do not exist.
- [ ] **Step 5: Implement the store and route helpers.** The pref key is `project.current`. `projectScoped` goes on `/workshop`, `/electrical`, `/analysis`, `/flight`, `/scenarios` and `/tuning`.
- [ ] **Step 6: Implement `openAssembly`.** Await `flush()`, then `load(projectId)` unless cancelled. Use it in the Workshop and Electrical effects and call the returned function in their cleanup, before the existing `flush()`. Render `<Workshop key={project.id}>` and `<Designer key={project.id}>`; the other four pages already have a key.
- [ ] **Step 7: Run the unit tests.** Expected: PASS.
- [ ] **Step 8: Write the failing end-to-end test** `current-project.spec.ts`, with projects `Alpha` and `'W'.repeat(80)`:
  - From Alpha's workshop, `nav-/flight` opens `#/flight/<alpha>` with no chooser, and `nav-/flight` has `aria-current="page"`.
  - Choosing the other project in `getByLabel('Current project')` stays on the flight page with the new id. From Settings it opens that project's workshop.
  - After a restart, `nav-/tuning` still opens the current project.
  - After deleting the current project, `nav-/flight` shows "Open a project".
  - At 880×560, and at 200 % zoom (`setZoom`), with the sidebar expanded and the long name current, `expectNoWindowScroll` passes.
- [ ] **Step 9: Implement the sidebar.**
  - `AppShell` loads projects on mount and, in an effect, calls `setCurrent` when `projectInPath(pathname)` is the id of a loaded project.
  - `NavEntry` becomes a `Link` to `navTarget(item, currentId)`, with active styling and `aria-current` from `isActivePath`. `NavLink` cannot do this, because a link to `/flight/p1` is not active on `/flight`.
  - `ProjectSwitcher({ collapsed })` sits between the brand and the nav. Expanded: the shared `Select`, full width, `aria-label="Current project"`, with a first option "No project open" only when nothing is current. Collapsed: a folder icon linking to `/projects`, with `aria-label` and `title` `Current project: <name>`. It renders nothing when there are no projects.
- [ ] **Step 10: Update the listed tests and scripts.** Where a test clicks a nav entry and then the project in the chooser, drop the second click. Two exceptions: `analysis.spec.ts` tests the chooser itself, so go to `#/analysis` directly; `phase3-performance.spec.ts` times a click on a chooser link, so go to `#/electrical` first.
- [ ] **Step 11: Run.** `npx electron-vite build; npx playwright test current-project app analysis electrical links phase3 tuning`. Expected: PASS.
- [ ] **Step 12: Commit.** `Keep the current project across pages and add a switcher`

---

### Task 4: Open a new project after creating it (Issue 9)

**Files:**
- Create: `src/features/projects/create-project.ts`
- Modify: `src/features/projects/CreateProjectDialog.tsx:14-55`
- Test: `tests/unit/create-project.test.ts` (new), `tests/e2e/app.spec.ts:56-63,153-158`
- Update: `tests/e2e/helpers.ts:39-44`, `documentation/guide/video/fixture.mjs:3-8`

**Interfaces:**
- Produces: `createProject(input: { name: string; frameType: FrameType; presetId: string | null }, deps?: { api: () => DesktopApi; projects: Pick<ProjectsState, 'create' | 'remove'> }): Promise<Project>`. Export `ProjectsState` from `src/stores/projects.ts`.

- [ ] **Step 1: Write the failing unit tests**:
  - `returns the project created from a frame`: no assembly calls are made.
  - `removes the project when its preset cannot be added`: `assembly.save` fails with "disk full". Expect `remove` called with the new id and a rejection with `The preset's parts could not be added, so the project was not created: disk full`.
  - `says when an empty project is left behind`: `remove` fails as well. Expect a rejection with `The preset's parts could not be added: disk full. An empty project named “Survey” was left; delete it from Projects.`
- [ ] **Step 2: Run it.** `npx vitest run tests/unit/create-project.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** by moving `createFromPreset` into the new file and adding the rollback. Keep the dynamic `import('./presets')`.
- [ ] **Step 4: Open the project.** On success the dialog closes, resets its fields and navigates to `/workshop/<id>`.
- [ ] **Step 5: Update the tests.** `app.spec.ts:62` expects the URL to match `#/workshop/`, then returns to the dashboard for its existing checks. The shared helper keeps ending on the dashboard, because about 45 callers rely on it: after "Create project", wait for `#/workshop/`, then click `nav-/`. Make the same change in `fixture.mjs`.
- [ ] **Step 6: Run.** `npx vitest run tests/unit/create-project.test.ts tests/unit/drone-presets.test.ts`, then `npx electron-vite build; npx playwright test app data-safety settings workshop`. Expected: PASS.
- [ ] **Step 7: Commit.** `Open a new project after creating it and undo a failed preset`

---

### Task 5: Report project actions where they happen (Issue 10)

**Files:**
- Modify: `src/features/projects/ProjectsPage.tsx:22-67,177-222`
- Test: `tests/e2e/app.spec.ts`, `tests/e2e/data-safety.spec.ts`

- [ ] **Step 1: Write the failing test** `a failed delete is explained in the dialog`. Create "Ghost", open Projects, delete it behind the UI with `window.api.projects.delete(id)`, then delete it in the UI:

```ts
const dialog = page.getByRole('dialog', { name: 'Delete project?' })
await expect(dialog.getByRole('alert')).toContainText('“Ghost” could not be deleted')
await expect(dialog.getByRole('alert')).not.toContainText(id)
await dialog.getByRole('button', { name: 'Cancel' }).click()
await expect(page.getByTestId('project-row')).toHaveCount(0)
```

In `data-safety.spec.ts`, after the existing export and import steps, expect `getByTestId('projects-note')` to have the text `Exported “Portable quad”.` and `Imported “Portable quad”.`

- [ ] **Step 2: Run.** `npx electron-vite build; npx playwright test app data-safety`. Expected: FAIL; today the alert is on the page behind the dialog and shows the raw id.
- [ ] **Step 3: Implement the delete error.** Keep it in its own state, shown inside the dialog and cleared when the dialog closes. After a failure, reload the project list. Copy: `“<name>” could not be deleted. It may already be gone; the list has been refreshed.` when the error code is `NOT_FOUND`, otherwise `“<name>” could not be deleted: <message>`. `unwrap` throws an `ApiError` that carries the code.
- [ ] **Step 4: Implement the success messages.** A page-level `role="status"` line in `text-ok` with `data-testid="projects-note"`, cleared by the next action. Both calls return `null` when the user cancels the file dialog; show nothing then.
- [ ] **Step 5: Run again.** Expected: PASS.
- [ ] **Step 6: Commit.** `Explain failed deletes in the dialog and confirm project transfers`

---

### Task 6: Let disabled buttons explain themselves (Issue 3)

**Files:**
- Modify: `src/components/ui/button.tsx`, `src/features/flight/readiness.ts`, `src/features/flight/FlightPage.tsx:424-425,441-442`, `src/features/flight/FlightToolbar.tsx`, `src/features/scenarios/ScenariosPage.tsx:177,301`, `src/features/components/ComponentsPage.tsx:291,300`, `src/features/workshop/EnvironmentPanel.tsx:268`
- Test: `tests/unit/button.test.ts` (new), `tests/unit/flight-conditions.test.ts`, `tests/e2e/flight-live.spec.ts`, `tests/e2e/components.spec.ts`

**Interfaces:**
- Produces:
  - `Button` prop `disabledReason?: string | null`. It is not supported together with `asChild`.
  - `startBlock(s: { engineBlock: string | null; gateOk: boolean; device: 'none' | 'ready' | 'attitude-hold' | 'uncalibrated'; tuning: 'ready' | 'loading' | 'failed' }): string | null` in `readiness.ts`
  - `sitlBlock(s: { gateOk: boolean; aircraftReady: boolean; running: boolean; exporting: boolean }): string | null` in `readiness.ts`

- [ ] **Step 1: Write the failing tests.** In `button.test.ts`, a `Button` with `type="submit"` and `disabledReason="Why"` renders `aria-disabled="true"`, `title="Why"` and `type="button"`, and no `disabled` attribute. With `disabledReason={null}` the markup equals that of a plain button. In `flight-conditions.test.ts`, check each reason below and this priority, top first:

| Condition | `startBlock` |
|---|---|
| engine | the `engineBlock` text |
| `!gateOk` | `Enter the missing values first (Flight setup).` |
| `attitude-hold` | `Attitude hold cannot be flown with a controller. Choose another mode or input.` |
| `uncalibrated` | `Calibrate this controller in Input devices first.` |
| tuning `loading` / `failed` | `Loading the saved tuning…` / `The saved tuning could not be loaded. Retry in the flight panel.` |

`sitlBlock`, in order: the same missing-values text, `Preparing the aircraft model…`, `Stop the current flight first.`, `Wait for the export to finish.`

- [ ] **Step 2: Run.** `npx vitest run tests/unit/button.test.ts tests/unit/flight-conditions.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `disabledReason`.** When it is set, ignore `onClick` and `disabled`, and make the button the trigger of a Radix `Popover` holding the reason, with the content style from `help-tip.tsx` (export it) and `aria-label="Why this is unavailable"`. Dim it with `aria-disabled:opacity-40 aria-disabled:cursor-not-allowed`. Do not add `sr-only` text; `title` already describes the button to screen readers.
- [ ] **Step 4: Use it at the call sites.**
  - Flight: replace `startTitle` with `startReason`, and give `sitl` a `reason`. Plain `disabled` stays for "already running" and "starting".
  - Scenarios: Run uses `engineBlock`, then `Enter the missing values first (Conditions).`, then `need`. Run all uses the first two, then `No scenario has every value it needs.` `busy` stays plain `disabled`.
  - Components: Edit and Delete use the existing `lockedNote`.
  - Drop test: use the reason already shown beside the button.
- [ ] **Step 5: Add the end-to-end checks.** In `flight-live.spec.ts:148`, focus `flight-start`, press Enter, expect the missing-values text to be visible, press Escape, and expect `flight-status` to still be `Stopped`. In `components.spec.ts:79`, do the same on Edit for a built-in part, and expect no editor to open. Existing `toBeDisabled()` checks stay, since Playwright accepts `aria-disabled`.
- [ ] **Step 6: Run.** The unit tests, then `npx electron-vite build; npx playwright test flight-live flight-device components scenarios collisions sensors`. Expected: PASS.
- [ ] **Step 7: Commit.** `Explain why a button is unavailable on hover, focus and click`

---

### Task 7: Keep unsaved tuning (Issue 4, tuning)

**Files:**
- Create: `src/features/tuning/draft-store.ts`
- Modify: `src/features/tuning/TuningPanel.tsx:22-83,95-96`
- Test: `tests/unit/tuning-drafts.test.ts` (new), `tests/e2e/tuning.spec.ts`

**Interfaces:**
- Produces: `type TuningDraft = Record<string, string>` and `useTuningDrafts`, a zustand store with `drafts: Record<string, TuningDraft>`, `set(projectId: string, draft: TuningDraft): void` and `clearIfSame(projectId: string, sent: TuningDraft | undefined): void`.

- [ ] **Step 1: Write the failing unit tests**: `keeps one draft per project`; `clears a draft once it is saved`; `keeps an edit made while a save was running` (set draft 1, set draft 2, `clearIfSame` with draft 1, draft 2 remains).
- [ ] **Step 2: Run.** `npx vitest run tests/unit/tuning-drafts.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement the store.** In memory only. `clearIfSame` compares by reference.
- [ ] **Step 4: Use it in `ProjectTuning`.** The shown draft is `drafts[projectId]`, or the saved overrides as text when there is none. Loading no longer overwrites a draft. `write` keeps the draft it sent and calls `clearIfSame` on success, even if the page has been left.
- [ ] **Step 5: Confirm the reset.** "Reset all to PX4 defaults" opens a dialog titled `Reset all tuning?` with the text `Every saved and unsaved value for this project returns to its PX4 default. This can’t be undone.` and the buttons Cancel and Reset tuning (danger).
- [ ] **Step 6: Write the end-to-end test** `unsaved tuning survives leaving the page`. Change `MC_ROLL_P`, go to Flight and back, and expect the value and "Unsaved changes". Cancel the reset and expect the value unchanged; confirm it and expect the default and "All changes saved".
- [ ] **Step 7: Run.** The unit tests including `tuning-panel.test.ts`, then `npx electron-vite build; npx playwright test tuning`. Expected: PASS.
- [ ] **Step 8: Commit.** `Keep unsaved tuning between pages and confirm the reset`

---

### Task 8: Ask before discarding a component (Issue 4, components)

**Files:**
- Modify: `src/features/components/editor-model.ts`, `src/features/components/ComponentEditor.tsx:48,73,161-166`
- Test: `tests/unit/component-library.test.ts`, `tests/e2e/components.spec.ts`

**Interfaces:**
- Produces: `isDirty(draft: ComponentDraft, component: Component | null): boolean` in `editor-model.ts`, true when the draft differs by value from `draftFrom(component, draft.category)`.

- [ ] **Step 1: Write the failing unit test** `knows when a component form has changes`: false for a fresh draft, false after only choosing another category on a new component, true after typing a name, false after typing it back.
- [ ] **Step 2: Run.** `npx vitest run tests/unit/component-library.test.ts`. Expected: FAIL, `isDirty` is not exported.
- [ ] **Step 3: Implement.** With changes, Escape, an outside click, the close button and Cancel all open a second dialog, `Discard changes?`, with Keep editing and Discard (danger). Without changes they close the form as today. Saving never asks.
- [ ] **Step 4: Write the end-to-end test** `a changed component form asks before closing`. Type a name, press Escape, choose Keep editing and expect the name still there; press Escape again, choose Discard and expect `component-editor` to have count 0. An untouched form closes on one Escape.
- [ ] **Step 5: Run.** The unit test, then `npx electron-vite build; npx playwright test components links`. Expected: PASS.
- [ ] **Step 6: Commit.** `Ask before discarding a changed component`

---

### Task 9: Make checklist links reach their field (Issue 6)

**Files:**
- Create: `src/features/flight/field-links.ts`
- Modify: `src/features/flight/FlightSetup.tsx:23-49,142-145`, `src/features/flight/FlightPage.tsx:127-130`, `src/features/scenarios/ScenariosPage.tsx:76-99,335-341`, `src/features/analysis/AnalysisPage.tsx:85-97`, `src/features/tuning/TuningPage.tsx:99-103`, `src/domain/propulsion.ts:756-763,832,921`, `src/features/workshop/PropulsionPanel.tsx:42-53`, `src/features/workshop/PartPanels.tsx:145-165`, `src/features/workshop/WorkshopPage.tsx:212-228,494`
- Test: `tests/unit/field-links.test.ts` (new), `tests/unit/propulsion.test.ts`, `tests/e2e/scenarios.spec.ts`, `tests/e2e/flight-live.spec.ts`

**Interfaces:**
- Consumes: `openAssembly` and the keyed `Workshop` (Task 3).
- Produces:
  - `type WorkshopTarget = { kind: 'part' | 'mount' | 'add'; id: string }`
  - `flightFieldPath(projectId: string, elementId: string): string`
  - `workshopTargetPath(projectId: string, target: WorkshopTarget): string`
  - `readWorkshopTarget(search: string): WorkshopTarget | null`
  - `ReadyLink` gains `{ to: 'mount'; mountId: string }` and `{ to: 'add-part'; kind: 'battery' }`

Two faults go beyond the report. Links to a part arrive with nothing selected, because the workshop clears the selection when it opens. "Motor on …" and "Battery" have no link at all.

- [ ] **Step 1: Write the failing unit tests.**

```ts
expect(flightFieldPath('p1', 'wind-setting')).toBe('/flight/p1?field=wind-setting')
expect(workshopTargetPath('p1', { kind: 'mount', id: 'motor-1' })).toBe('/workshop/p1?select=mount%3Amotor-1')
expect(readWorkshopTarget('?select=mount%3Amotor-1')).toEqual({ kind: 'mount', id: 'motor-1' })
expect(readWorkshopTarget('?select=nonsense')).toBeNull()
```

In `propulsion.test.ts`, a slot `{ partId: 'motor-1', name: 'Motor 1', motor: null, prop: null }` gives the link `{ to: 'mount', mountId: 'motor-1' }` (for an empty mount, `partId` is the mount id), and `battery: null` gives `{ to: 'add-part', kind: 'battery' }`.

- [ ] **Step 2: Run.** `npx vitest run tests/unit/field-links.test.ts tests/unit/propulsion.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the URL helpers and the two link kinds.**
- [ ] **Step 4: Use one `useFollow`.** The shared hook navigates with `flightFieldPath` for `flight-field`, and with `workshopTargetPath` for `part`, `mount` and `add-part`. Delete the copies of `focusWhenPresent` and `useFollow` in `ScenariosPage` and the `flight-field` special cases in Analysis and Tuning. The scenario card's link uses `flightFieldPath`. `FlightBlockerChecklist` is already on the flight page, so for `flight-field` it calls `onFlightField()` and then `focusWhenPresent` directly.
- [ ] **Step 5: Handle the target on arrival.**
  - `FlightRun`: when `field` is in the URL, the panel starts on Setup without changing the saved `flight.panelTab`. A mount effect calls `focusWhenPresent(field)` and removes the parameter with `replace`.
  - `Workshop`: in the opening effect, after `selectMount(null)`, apply the target and remove the parameter with `replace`. Read it through `useEffectEvent` so the effect still depends only on the project. For `add`, focus `add-part-<kind>`.
  - Give the `PartLibrary` buttons `id={`add-part-${kind}`}` and the "Add part" wrapper `data-flight-field-group="add-part"`. Teach `focusWhenPresent` that ids starting with `add-part-` belong to that group, so it opens a closed section.
  - `PropulsionPanel` handles both new kinds in place.
- [ ] **Step 6: Write the end-to-end tests.**
  - `scenarios.spec.ts`: with Debug as the saved flight tab and the Wind section closed, click the `Flight setup · Mean wind` link. Expect Setup selected, `#wind-setting` focused and no `field=` in the URL. After a reload, Debug is selected again.
  - `flight-live.spec.ts`, on a project with no parts: the `mount:…` item opens the workshop with that mount selected (`__blazeTest.workshopView`), and the `battery` item focuses `#add-part-battery` even with "Add part" closed.
- [ ] **Step 7: Run.** The unit tests, then `npx electron-vite build; npx playwright test scenarios flight-live analysis tuning environment propulsion`. Expected: PASS.
- [ ] **Step 8: Commit.** `Make checklist links open and focus the field they name`

---

### Task 10: Fold the missing-values list (Issue 7)

**Files:**
- Modify: `src/features/flight/readiness.ts`, `src/features/flight/FlightSetup.tsx:120-155`
- Test: `tests/unit/flight-conditions.test.ts`, `tests/e2e/flight-live.spec.ts`

**Interfaces:**
- Consumes: the link kinds from Task 9.
- Produces: `groupBlockers(blockers: readonly FlightBlocker[]): { place: 'Flight setup' | 'Workshop' | 'Component library' | 'Other'; items: FlightBlocker[] }[]` in `readiness.ts`. Places come in that order, empty ones are left out, and items keep their order. `flight-field` is Flight setup, `component` is Component library, no link is Other, everything else is Workshop.

- [ ] **Step 1: Write the failing tests.** A unit test for `groupBlockers` with one blocker of each place. In `flight-live.spec.ts`, `a long checklist leaves the flight setup in view`: on a project with no parts at 1440×900, expect the summary to match `/^\d+ values missing before flight$/`, the list closed, and the tab list's top above 300 px (724 px in the review). Open the list and expect the tab list still above 500 px.
- [ ] **Step 2: Run.** `npx vitest run tests/unit/flight-conditions.test.ts`, then `npx electron-vite build; npx playwright test flight-live`. Expected: FAIL.
- [ ] **Step 3: Implement.** Render `<details data-testid="flight-blockers">` with that summary ("1 value missing before flight" for one). It starts open only with four items or fewer; keep the open state in `useState`, so it does not jump as values are filled in. The list is `relative max-h-56 overflow-y-auto`, with each place as a small heading. Items keep `flight-blocker` and `data-item`.
- [ ] **Step 4: Run again, with `sensors`.** Expected: PASS. `flight-live.spec.ts:131-139` has four items, so its list is open. If a sensors test needs a longer list, open the summary in the test.
- [ ] **Step 5: Commit.** `Fold the missing flight values into a grouped summary`

---

### Task 11: Make the drone visible in flight and replay (Issue 5)

**Files:**
- Create: `src/three/scene-environment.tsx`
- Modify: `src/features/workshop/Viewport.tsx:232-254`, `src/features/flight/FlightViewport.tsx:230-240`, `src/features/workshop/environment/EnvironmentMeshes.tsx:25-33`, `src/features/telemetry/ReplayScene.tsx:48-51`
- Test: `tests/e2e/flight-visibility.spec.ts` (new), `tests/e2e/replay.spec.ts`

**Interfaces:**
- Produces: `SceneEnvironment(): null` from `@/three/scene-environment`, moved unchanged; `ReferenceGrid()` exported from `EnvironmentMeshes.tsx`.

Measured on the 13-inch preset, as the share of pixels with at least 1.5:1 contrast to the background in the middle 400×220 px:

| View | Before | With the values below |
|---|---:|---:|
| Flight, no world | 1.86 % | 5.99 % |
| Replay | 0.01 % | 4.90 % (3.89 % from lighting alone, before the grid and front marker) |

The lights change only where no world is selected. Forest, warehouse and city have bright ground, and the same lights washed out the forest. On Windows, Forest is now the default world.

- [ ] **Step 1: Write the failing tests.** Add `contrastShare(page: Page, viewport: Locator): Promise<number>` to `helpers.ts`. It screenshots the viewport, decodes it in the page with a canvas, and returns that percentage using WCAG relative luminance, with the 4×4 px at (20, middle) as the background. In `flight-visibility.spec.ts`, use `buildQuad` with `{ environment: false }`, so Unreal does not replace the viewport, set the pref `flight.world.<id>` to `null`, and poll until the share is above 4. In `replay.spec.ts`, poll until it is above 3.
- [ ] **Step 2: Run.** `npx electron-vite build; npx playwright test flight-visibility replay`. Expected: FAIL on both thresholds.
- [ ] **Step 3: Implement the lights.** Keep the current two lights when `world` is set. Otherwise use:

```tsx
<SceneEnvironment />
<hemisphereLight args={['#dfe6ee', '#3a4048', 1.2]} />
<directionalLight position={[3, -2, 5]} intensity={2} />
<directionalLight position={[-4, 3, 2]} intensity={1.2} />
```

- [ ] **Step 4: Keep the ground dark.** `GroundPlane` uses `<meshBasicMaterial color="#101215" toneMapped={false} />`, so the new lights do not brighten it. Move its `gridHelper` into `ReferenceGrid`, and draw that in `ReplayEnvironment` when the recording has no environment, or neither ground nor terrain.
- [ ] **Step 5: Mark the front.** Inside the posed aircraft group, draw a `Line` along body +X from `[0, 0, 0.02]`, in `#e0605a` (the X colour of the axis gizmo), `lineWidth` 2. Its length is 0.4 × `doc.frame.motorDiagonal`, or 0.22 m in a replay. Hide it in FPV, where it would cross the camera, and when a world is set.
- [ ] **Step 6: Run again, with `cameras`, `flight-live` and `workshop`.** Expected: PASS. Look at the flight, replay and forest views once; the workshop and forest must look as before.
- [ ] **Step 7: Commit.** `Light the drone in flight and replay and mark its front`

---

### Task 12: Update the guide and run everything

**Files:**
- Modify: `documentation/guide/analysis.md:3`, `components-electrical.md:12`, `first-flight.md:5`, `tuning.md:3`, `workshop.md:3`, `documentation/DESIGN.md` (Shared components), `documentation/DEVLOG.md`

- [ ] **Step 1: Update the guide.** Project pages open the current project, the sidebar switches it, and creating a project opens its workshop. Describe the chooser only as what appears when no project is open.
- [ ] **Step 2: Update `DESIGN.md`.** Use `disabledReason` whenever the user can do something about a disabled button; plain `disabled` is for work in progress. A scroll container that holds `sr-only` content needs `relative`.
- [ ] **Step 3: Run every check.** `npm run typecheck`, `npm run lint`, `npx vitest run`, `npm run test:e2e`, `node documentation/guide/check-links.mjs`. Expected: all pass. Report any failure that also occurs on `blaze-sim` separately instead of fixing it here.
- [ ] **Step 4: Add a `DEVLOG.md` entry** with the issues fixed, the test counts from Step 3 and the out-of-scope list. The guide's PDF, video and screenshots are not rebuilt here; say so in the entry.
- [ ] **Step 5: Commit.** `Document the current project and the UI review fixes`
