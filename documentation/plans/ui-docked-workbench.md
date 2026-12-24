# Docked workbench: UI design and build plan

Status: draft, awaiting approval. Written 2026-12-24 against `d36e405`, branch `ui-declutter`.

## Intent

Make the app less crowded, slicker and more professional looking, without removing any feature. Today the toolbars give every control the same weight, status messages compete, the same source text repeats on every row, and boxes and rules surround everything.

**Goals**

- One command bar per page. The 3D view or main table is the first thing you see.
- Panels are told apart by surface tone. Lines and boxes are left for separating sections and for values you can edit.
- Each fact appears once. Detail stays one step away, never lost.
- Flight has a full-screen view.

**Not goals:** new simulation features, a light theme, new dependencies, changes to the engine, IPC or saved project data, or a different PDF report.

**This fails if** a feature disappears, a flight command or fault gets hidden, or the smallest window (880×560) or 200 % zoom stops working.

## Approaches

| | Trade-off |
|---|---|
| **A. Docked workbench (chosen by the user, 2026-12-24)** | Same layout, tidied. Keeps many values in view. Less striking. |
| B. Focus view | Icon rail, content fills the window, detail on demand. More clicks, editable values harder to spot, breaks the "no floating cards" rule. |

## Look

All colours stay as tokens in `src/styles/globals.css`; no page sets its own.

| Token | Value | Use |
|---|---|---|
| `chrome` | `oklch(0.160 0.005 255)` | Sidebar, status bar |
| `well` (new) | `oklch(0.170 0.005 255)` | Inside of editable fields |
| `bg` | `oklch(0.190 0.005 255)` | Page |
| `panel` (new) | `oklch(0.222 0.006 255)` | Command bars, side panels |
| `raised` | `oklch(0.262 0.007 255)` | Buttons, popovers |
| `hover` | `oklch(0.285 0.008 255)` | Hover |
| `selected` (new) | `oklch(0.300 0.025 215)` | Current page, selected row, pressed toggle |
| `line` / `line-strong` | `oklch(0.275 0.006 255)` / `oklch(0.360 0.008 255)` | Section hairlines / separators in bars |
| `field-line` | `oklch(0.570 0.009 255)` | Edge of editable fields only |
| `fg` / `fg-muted` / `fg-subtle` | `0.950 0.003` / `0.770 0.007` / `0.680 0.009`, hue 255 | Text |
| `accent`, `accent-fg` | unchanged | Interactive or selected |
| `ok` / `warn` / `fault` | `0.770 0.140 150` / `0.830 0.140 80` / `0.710 0.180 25` | Status |

Calculated contrast: text is at least 4.70:1 and field edges at least 3.03:1 on every surface above.

- **Type:** page title 18 px, section title 14 px; label, body and caption sizes unchanged. Numbers stay in mono.
- **Surfaces:** `PageHeader`, command bars, side panels, sticky bars inside them, dialogs, graph cards and schematic boxes use `panel`. Popovers use `raised` with a `line-strong` edge. Field interiors use `well`. Pressed toggles and selected rows use `selected`. Where the changes file says `bg-chrome` for a side panel or its sticky bar, use `bg-panel`.
- **Buttons:** secondary buttons lose their outline and use `raised`; inside a `raised` popover they use `hover`. Ghost buttons have no background until hover.
- **Accent button:** one per view. Flight: Start (then Takeoff while running). Tuning: Save; "Run step test" becomes secondary. "Start listener" becomes secondary.
- **Selects** stay native, with a chevron drawn in CSS on the element itself. No wrapper, so existing width and margin classes keep working.
- **Rows** in value lists lose their rules, including the hand-written ones in Flight setup, the part inspector and Electrical. Tables keep a header line and gain a row hover.
- **Motion:** no change (short fades on overlays only).

## Full screen in Flight (flight-9)

A **Full screen** button at the right end of the flight command bar, also shown for the live digital twin.

**What the user sees**

- The window goes full screen. The sidebar, status bar and side panel are hidden, so the flight view takes the space.
- Always on screen: the whole command bar, the command strip while running (Pause, Takeoff, Hold, Land, Return, Manual), the stick preview, and every message from the alerts block, including blockers.
- "Show panel" / "Hide panel" beside the button brings the side panel back without leaving full screen. In the stacked layout it also scrolls the panel into view.
- The same button (now "Exit full screen") or Esc leaves. Esc with a popover open also leaves, which is how browsers behave. Leaving the page restores the normal window.
- The run is not restarted and the camera does not move.

**How it is built**

- `useFullScreen` in `src/lib`, shared with Workshop, calls `document.documentElement.requestFullscreen()`, so popovers and dialogs still show. State follows `fullscreenchange`, never the click.
- Flight keeps its own "flight full screen" state, on only when the user pressed the button here. Arriving from Workshop's full screen changes nothing until then.
- That state lives in `FlightRun`, above the digital twin branch. It sets `data-flight-fullscreen` on the root element; one CSS rule gives `aside#sidebar` and `footer[data-testid="status-bar"]` `display: none`, which also removes them from the tab order. Unmounting clears it and exits full screen.
- The side panel is hidden with CSS, never unmounted, because the firmware bench form and its polling live in it.
- `FlightView` keeps the same parent and position in the tree in every state, so the 3D canvas is not rebuilt.
- The alerts block becomes `FlightAlerts`, mounted in exactly one place: the panel normally, the top of the view column when the panel is hidden. One `role="alert"` per message.
- A blocker's "go to the field" button opens the panel before focusing the field.
- After entering, leaving or toggling the panel during a run, focus returns to the flight view so keyboard sticks work at once. Keys held during the switch are released.
- The gamepad's pause on lost focus stays. If the switch itself triggers it, check `document.hasFocus()` before pausing; do not suppress the pause.
- A refused request hides nothing and shows "Full screen is not available." as `role="status"` in the command bar.
- Workshop's own button keeps its behaviour. F11 stays the plain window toggle.

## Changes per page

The 40 reviewed changes, with their corrections, are in [ui-docked-workbench-changes.md](ui-docked-workbench-changes.md). **Where a correction differs from the change, the correction wins.** Three additions:

- **components-4:** the category chips become one native select labelled "Category", options "All (21)", "Motor (3)"; empty categories are left out.
- **flight-9:** full screen, as above.
- **workshop-8:** the Workshop toolbar uses the shared `useFullScreen`; no visible change.
- **shell-1:** the sidebar's current item uses `selected`; the project switcher uses the new select style.

Differences from the mockup the user saw: the flight command strip sits under the view so it stays visible at every size; the four landing flags, the SITL recording checkbox and the Workshop link stay visible; every component value keeps its own source link.

## Rules for every package

- Edit only the files in your fence. No new dependencies. No network. No commits.
- Never run Prettier. Match the existing style: single quotes, no semicolons, long lines.
- Keep every `data-testid`, id, accessible name and message role unless this plan names the change. Add no always-mounted `role="alert"`.
- Pause, Hold, Land, Return, Stop, faults and blockers are never behind a menu.
- Page layouts use container queries, not window media queries. Sticky bars are opaque and never cover a focused field.
- Update a test only when the plan changes what it checks. Never weaken one to make it pass.
- Collapsed sections still show their problem count.

## Build order

The user's saved rules decide the builders: Codex is the main builder, Gemini works beside it on separate packages, and Claude plans, reviews and integrates.

| # | Package | Fence | Builder |
|---|---|---|---|
| 0 | Shared parts, first and alone (list below) | `src/components/**`, `src/lib/**`, `src/styles/globals.css`, `src/app/**`, `documentation/DESIGN.md`, their unit tests | Codex `gpt-6.3-astra` high |
| 1 | Flight, with full screen | `src/features/flight/**`, `cameras.spec.ts`, `flight-view-render.test.ts`, new `flight-fullscreen.spec.ts` | Codex `gpt-6.2-sol` high |
| 2 | Workshop | `src/features/workshop/**` and its specs | Codex `gpt-6.2-sol` high |
| 3 | Tuning, scenarios, input | those three folders and their specs | Gemini neon high |
| 4 | Electrical, components | those two folders and their specs | Gemini neon high |
| 5 | Telemetry | `src/features/telemetry/*` except `report/`, and its specs | Gemini neon high |
| 6 | Report, analysis, settings, dashboard, projects | those folders and their specs | Codex `gpt-6.2-sol` medium |
| 7 | Integration, last and alone | layout and shell specs, guide screenshots, docs, graph | Claude |

**Package 0 delivers:** the tokens and surfaces above; type sizes; button variants including `link`, and the prose link class; `Select`; the compact field class, `Input size="sm"` and compact `NumberField`; `SubHeading` (an `h3`); `ReadyLine` (`ok`, `children`, optional `detail` for the full sentence, `testId`); `ThrustFactorReadout`; `Table` row hover; `formatBytes` and seconds in `formatTimestamp`; `useFullScreen`; the hide rule; shell-1.

**Stage 1: shared parts and Flight, then stop.**

1. Package 0. Screenshot all 12 pages: each must look acceptable with the shared parts alone.
2. Package 1 without full screen. Nothing else runs beside it. Shared parts may still be corrected while Flight uses them, by the package 0 builder.
3. Full screen (flight-9) as its own change and commit.
4. **Decision stop:** the user tries the running app and says continue, adjust or stop. No later package starts before that.

**Stage 2: the other pages, only after the user says continue.** Shared parts are now frozen. Default order: 2 with 4, then 3 with 6, then 5; the user's answer can reorder or drop pages. At most two run at once (one Codex, one Gemini), each in its own worktree. `replay.spec.ts` runs again after telemetry, and the flight tests run again after package 2, because those packages share views. A change outside a fence goes back to its builder.

## Checks

Baseline on the unchanged code: type check and lint pass; end-to-end 82 passed, 3 skipped; the two performance tests that run by default pass; unit tests pass except `notices.test.ts`, which fails only because this worktree links `node_modules`.

1. After each package: type check, lint, its unit and end-to-end tests, screenshots of its pages, a Claude review of the diff, and that page's items from the "easy to lose" list, checked by eye: information kept only for screen readers or tests counts as lost unless this plan says so.
2. After the last: the full unit and end-to-end suites; the performance tests against their baseline; `notices.test.ts` from a normal checkout.
3. Layout at 880×560, 1440×900, 1920×1080 and 2560×1440, and at 150 % and 200 % zoom.
4. New full-screen test: enter while running; sidebar, status bar and panel hidden; Stop, Pause and Land visible; the run time keeps rising; the canvas element is the same one; keyboard sticks respond; a fault message appears once; the firmware bench form keeps its values; Esc restores everything; leaving the page restores everything.
5. Keyboard-only pass over a live flight.
6. PDF report before and after: same pages and values.
7. The "easy to lose" list in the changes file, walked once more in full.

The user sees before and after images after package 0 and after each page package. Commits stay on `ui-declutter`. Nothing is merged before the decision stop. Merging into `blaze-sim` and pushing each need the user's OK.
