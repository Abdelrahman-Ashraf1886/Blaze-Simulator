# Design language

Rules for keeping every phase visually consistent. Tokens live in
`src/styles/globals.css`; shared building blocks in `src/components/`.

## Principles
- **Instrument, not web dashboard.** Docked regions separated by hairlines and
  whitespace. No floating cards, gradients, glows or glassmorphism.
- **Colour means something.** Neutral graphite carries the UI. Hue is reserved for
  meaning, following glass-cockpit conventions:

  | Colour | Token | Meaning |
  |---|---|---|
  | Cyan | `accent` | Interactive or user-selectable (primary action, selection, focus, links) |
  | Green | `ok` | Active, normal |
  | Amber | `warn` | Caution, transitional (starting, restarting) |
  | Red | `fault` | Warning, failure, destructive action |
  | Magenta | `setpoint` | Targets and setpoints |

- **Numbers are instruments.** Measured values use IBM Plex Mono with tabular
  figures (`num` utility), in bright `fg`. Units and labels are muted (`fg-subtle`,
  `fg-muted`). Word values such as a state stay in the sans face.
- **Honest UI.** No placeholder screens or dummy buttons. Unbuilt sections are
  visible but disabled, with the roadmap phase that delivers them.
- **Sentence case** for titles, labels and buttons. No uppercase eyebrow labels.

## Surfaces and colour

Use the theme tokens for backgrounds, borders and text on every page.

| Token | OKLCH | Use |
|---|---|---|
| `chrome` | `0.160 0.005 255` | Sidebar and status bar |
| `well` | `0.170 0.005 255` | Editable fields and segmented tracks |
| `bg` | `0.190 0.005 255` | Work area |
| `panel` | `0.222 0.006 255` | Page headers, command bars, docked panels and their sticky bars, dialogs, graph cards and schematic boxes |
| `raised` | `0.262 0.007 255` | Secondary buttons and popovers |
| `hover` | `0.285 0.008 255` | Hover tint and secondary buttons in popovers |
| `selected` | `0.300 0.025 215` | Current page, selected rows, active tabs and pressed toggles |
| `line` | `0.275 0.006 255` | Section and table header hairlines |
| `line-strong` | `0.360 0.008 255` | Bar separators and popover edges |
| `field-line` | `0.570 0.009 255` | Editable field edges only |
| `fg` | `0.950 0.003 255` | Text and measured values |
| `fg-muted` | `0.770 0.007 255` | Labels and secondary text |
| `fg-subtle` | `0.680 0.009 255` | Units and annotations |
| `accent` | `0.82 0.11 205` | Actions, focus and selection |
| `accent-fg` | `0.2 0.03 215` | Text on accent |
| `ok` | `0.770 0.140 150` | Normal |
| `warn` | `0.830 0.140 80` | Caution |
| `fault` | `0.710 0.180 25` | Failure |

Use the small radius (4 px) for controls and the medium radius (6 px) for dialogs.

## Typography

IBM Plex Sans (UI) and IBM Plex Mono (values) are bundled offline. Use the
Tailwind utilities generated from the `@theme` type scale.

| Utility | Size | Use |
|---|---:|---|
| `text-caption` | 11.5 px | Status bar and compact annotations |
| `text-label` | 12.5 px | Labels, subheadings, table headers and secondary text |
| `text-body` | 13 px | Body text and navigation |
| `text-title` | 14 px | Section and dialog titles |
| `text-page` | 18 px | Page and selected run titles |

## Shared components

- Give each view one primary action. `Button` defaults to a borderless secondary
  action on `raised`. Ghost buttons stay transparent until hover. Reserve danger
  for destructive actions. Set `aria-pressed` on toggles for the selected fill
  and accent text.
- Use `variant="link"` for a standalone text action. It underlines on hover and
  focus. Keep navigation as a link with `asChild`. Inside a sentence, apply
  `proseLink` from `ui/button` so the underline is always visible.
- Give `Button` a `disabledReason` when the user can resolve the problem. Hover
  shows the reason, and a click, Enter or Space opens it. The button stays
  focusable. Plain `disabled` is for work in progress.
- `Select` is a single native select with a CSS chevron. Give it an accessible
  name and put width, flex and margin utilities directly on it. Leave room for
  the chevron on the right. Pass native `Checkbox` label text as children.
- Use `Input size="sm"` for a 28 px field, or `fieldClass` from `ui/field` for
  a compact native input. The default `Input` is 32 px tall.
- Group three compact `NumberField` controls in a `CompactFieldRow`. Put the
  unit in the row label. Each field has a visible `prefix` such as X and a full
  accessible `label` such as Position X. Errors use the full row. The fields
  stack below 200 CSS px.
- `Tabs`, `TabsList`, `TabsTrigger` and `TabsContent` use Radix keyboard behavior.
  The active tab has a selected fill and accent text.
- `HelpTip` opens contextual help from a topic-labelled question-mark button.
- `ToolButton` and `Segmented` with `SegmentButton` provide compact toolbar controls.
  The segmented track has no outline. `ToolbarGroup` divides adjacent clusters
  with hairlines.
- A collapsible `Section` can show a summary when closed and remember its open state
  when given a `persistKey`. Let long headings wrap and keep problem counts
  visible. Use `SubHeading` for a muted, medium-weight h3.
- `Readouts`, `Readout` and `EmptyState` use whitespace between rows. Use
  `Readout stacked` for long values that need to wrap. Pass the complete
  `thrustFactorReadout` string to `ThrustFactorReadout` as `value`.
- `ReadyLine` pairs a status icon with words. Supply `ok` and visible children.
  Optional `detail` provides a tooltip and screen reader text.
- `formatBytes` uses B, KiB, MiB or GiB. Use `formatTimestamp(iso, { seconds: true })`
  when two events can occur within a minute.
- `useFullScreen` exposes `fullScreen`, `enter`, `exit` and `toggle`. Handle
  rejected requests in the view. State follows the browser. Only the root
  `data-flight-fullscreen` attribute hides the sidebar and status bar.
- A scroll container that holds `sr-only` content needs `relative`, or that content
  can stretch the page.

## Layout
- The current sidebar item uses `selected` with an accent icon.
- Page content is capped at 1600 px and centred. 3D viewports (Phase 2+) are never
  capped. A page with narrower content keeps the 1600 px box and caps the content
  inside it, so the content starts under the page title.
- Use two independent column stacks when sections differ in height, so a short one
  leaves no gap. Put what needs attention first.
- A side column that stays in view is sticky only in wide, tall windows. Give it its
  own scroll, room for focus outlines, and a scroll margin on fields.
- Put rarely used facts behind a named disclosure. Warnings, errors and the outcome
  of a run always stay visible.
- `main` is a size container. Page grids respond to its width (`@min-[880px]:…`) and
  each `Section` is its own container, so tables drop secondary columns when they
  run short of space. Window media queries are only used for the sidebar.
- Sidebar: 212 px, or a 52 px icon rail below 1180 CSS px or when the user
  collapses it. Zoom counts, because breakpoints are in CSS px.
- `Table` bleeds 12 px past its section so row highlights have room while text
  stays aligned with section titles. Body rows tint on hover. Mark a selected
  row with `data-selected="true"`.

## Sizing targets (covered by the e2e suite)
Minimum window 880×560 DIP (fits a 1366×768 laptop at 125 % scaling). The layout
must have no horizontal overflow from 880×560 to 2560×1440, and at 150 % and 200 %
in-app zoom.

## Motion
120–140 ms fades and scale-ins for overlays only, behind `motion-safe:`. Status
lamps pulse while the engine is in a transitional state.
Anything still loading shows `Loading` (or `LoadingPage` when the page is empty): a
ring that turns behind `motion-safe:`, always beside words that say what is loading.
