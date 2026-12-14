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
  | Magenta | — (Phase 5) | Targets and setpoints |

- **Numbers are instruments.** Measured values use IBM Plex Mono with tabular
  figures (`num` utility), in bright `fg`. Units and labels are muted (`fg-subtle`,
  `fg-muted`). Word values such as a state stay in the sans face.
- **Honest UI.** No placeholder screens or dummy buttons. Unbuilt sections are
  visible but disabled, with the roadmap phase that delivers them.
- **Sentence case** for titles, labels and buttons. No uppercase eyebrow labels.

## Typography

IBM Plex Sans (UI) and IBM Plex Mono (values) are bundled offline. Use the
Tailwind utilities generated from the `@theme` type scale.

| Utility | Size | Use |
|---|---:|---|
| `text-caption` | 11.5 px | Status bar and compact annotations |
| `text-label` | 12.5 px | Labels, table headers and secondary text |
| `text-body` | 13 px | Body text and navigation |
| `text-title` | 14 px | Dialog titles |
| `text-page` | 15 px | Page titles |

## Shared components

- `Select` and `Checkbox` keep native form behavior and share the app’s control
  styles. Give selects an accessible name and pass checkbox label text as children.
- `Tabs`, `TabsList`, `TabsTrigger` and `TabsContent` use Radix keyboard behavior.
  The active tab has an accent underline.
- `HelpTip` opens contextual help from a topic-labelled question-mark button.
- `ToolButton` and `Segmented` with `SegmentButton` provide compact toolbar controls.
  `ToolbarGroup` divides adjacent clusters with hairlines.
- A collapsible `Section` can show a summary when closed and remember its open state
  when given a `persistKey`.
- `Button` takes `disabledReason`: use it whenever the user can do something about a
  disabled button: hover shows the reason, and a click, Enter or Space opens it. It
  stays focusable. Plain `disabled` is for work in progress.
- A scroll container that holds `sr-only` content needs `relative`, or that content
  can stretch the page.

## Layout
- Window chrome (sidebar, status bar) uses `chrome`, one step darker than the work
  area `bg`. Dialogs use `raised`.
- Page content is capped at 1600 px and centred. 3D viewports (Phase 2+) are never
  capped.
- `main` is a size container. Page grids respond to its width (`@min-[880px]:…`) and
  each `Section` is its own container, so tables drop secondary columns when they
  run short of space. Window media queries are only used for the sidebar.
- Sidebar: 212 px, or a 52 px icon rail below 1180 CSS px or when the user
  collapses it. Zoom counts, because breakpoints are in CSS px.
- Tables bleed 12 px past their section (`Table`, `EmptyState`) so row highlights
  have room while text stays aligned with section titles.

## Sizing targets (covered by the e2e suite)
Minimum window 880×560 DIP (fits a 1366×768 laptop at 125 % scaling). The layout
must have no horizontal overflow from 880×560 to 2560×1440, and at 150 % and 200 %
in-app zoom.

## Motion
120–140 ms fades and scale-ins for overlays only, behind `motion-safe:`. Status
lamps pulse while the engine is in a transitional state.
