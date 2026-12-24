# Docked workbench: reviewed changes

Companion to [ui-docked-workbench.md](ui-docked-workbench.md). Line numbers are for `d36e405`. **The correction wins over the change.**

## Flight

### flight-1: Flight: camera bar + viewport

- **Problem:** A full-width third bar holds one select and one link, and the camera name is repeated in the overlay below it.
- **Where:** src/features/flight/camera-controls.tsx:70; src/features/flight/FlightViewport.tsx:425,492
- **Change:** Remove the bar: put 'Camera view', 'FPV camera part' and the FPV link/hint in the viewport's top-right cluster beside World overview (pointer-events-auto, keeping the key stopPropagation), with the exterior Distance/Height/FOV fields and starting-view text in a 'Camera settings' popover shown only for Chase/Orbit/Fixed.
- **Correction:** Overlay a top-right cluster (flex-wrap justify-end, max-w-[60%], pointer-events-auto). Drop only the visible 'Camera view' text and keep it as aria-label. Keep 'FPV camera part' visible whenever a camera part exists, because choosing it is what enables FPV. Put the FPV link or hint ('Add a camera part for FPV', 'Set vertical FOV on ...') on a second line. A portaled settings popover holds only the Chase/Orbit/Fixed number fields. Keep stopPropagation on keys so typing never flies the drone. NumberField commits on blur or Enter, so check that an outside click commits before the popover unmounts. Keep the drag hint in the help text. Update cameras.spec to open the popover before line 87 and again after the reload. Leave the Unreal branch and replay (no select, shows the camera name) unchanged.
- **Why:** The separate camera bar really does duplicate the view. But at 880x560 the flight view is only about 497px wide (main 828 minus a panel of about 331), so select, FPV select, link, World overview and help cannot share one row with the title block. cameras.spec uses the 'FPV camera part' combobox directly while the mode is Follow, and reads flight-camera-fovDeg at lines 87-93, again after a reload. Moving either behind a popover breaks it.
- **Where things move:** Selects, FPV link/hint: top-right of viewport. Starting preferences, three fields, drag hint: Camera settings popover. In overlay line drop '<mode> camera' when the select is visible; keep it for replay (no select) and keep 'Overview'. DigitalTwin gets the same placement.
- **Tests touched:** tests/e2e/cameras.spec.ts:87 (flight-camera-fovDeg must open the popover first); cameras.spec.ts comboboxes 'Camera view' and 'FPV camera part' unchanged

### flight-2: Flight: viewport overlay

- **Problem:** Title, amber 'Live engine' line and up to seven equal-weight flags form a wide black block; amber implies caution where there is none, and the CoM legend is permanent.
- **Where:** src/features/flight/FlightViewport.tsx:489-494; src/features/flight/FlightModeStatus.tsx:22-34
- **Change:** Make a compact two-tier overlay: title plus muted source line (text-fg-muted), then Engine mode/Automatic/Return/Takeoff as the primary row and the four land flags as a smaller muted row with yes values in fg; move the CoM legend into the Flight controls help tip.
- **Correction:** Set the emphasis class on the whole li, never on the value alone. Keep all four flags in the DOM, a single aria-live wrapper and the testids. Keep the 'Amber sphere: CoM' legend visible in replay and Digital twin, where the flight help is not shown.
- **Why:** flight-view-render.test.ts:114 needs the contiguous text 'Ground contact yes', 'Maybe landed yes', 'Freefall no' and 'Landed no' in the markup. Wrapping the yes value in its own element breaks it.
- **Where things move:** 'Amber sphere: CoM' goes to the help tip for live flight; stays inline for replay and digital twin, which have no help. All flags stay visible.
- **Tests touched:** none (keep the strings 'Freefall no', 'Ground contact yes', 'Landed no' and testids; flight-view-render.test.ts:114)

### flight-3: Flight: run strip

- **Problem:** A second toolbar appears on Start, pushing viewport and side panel down 45 px, and carries two explanatory sentences.
- **Where:** src/features/flight/FlightPage.tsx:496-501; src/features/flight/FlightControls.tsx:85-95
- **Change:** Dock FlightRunStrip at the bottom of the flight column (sibling of the focusable view, not a child) so the top stays one command bar; replace the MIS_TAKEOFF_ALT sentence with input placeholder '2.5' plus an sr-only description and title, and move 'Use Manual…' to the Manual button title plus sr-only text.
- **Correction:** Make the content container a grid with three siblings in DOM order: view, strip, panel. From 800px up: view col 1 row 1, strip col 1 row 2, panel col 2 spanning both rows. Below 800px: the strip is sticky inside the scroller with an opaque background and z-10. Show a short visible 'Default 2.5 m' and keep the full 'Empty uses MIS_TAKEOFF_ALT (2.5 m)' as sr-only text linked by aria-describedby. Keep 'Enter a positive altitude.' as role=status, the blur-to-view behaviour, and every button visible (no overflow menu).
- **Why:** Below 800px main width (200 % zoom) the view and the panel stack in one scroller. A command strip inside the view column would scroll away, taking Pause, Hold, Land and Return out of sight during live flight. A placeholder is also not enough to state the default altitude (WCAG 3.3.2), and flight-view-render.test.ts:107 needs 'MIS_TAKEOFF_ALT (2.5 m)' and 'm above start' in the markup.
- **Where things move:** Pause/Resume, sticks, altitude and command buttons: bottom dock of viewport column. Two hints: placeholder/title/sr-only.
- **Tests touched:** none expected: flight-view-render.test.ts:107 still finds 'MIS_TAKEOFF_ALT (2.5 m)' and 'm above start' if the text stays in markup; e2e uses flight-pause, flight-takeoff-altitude and button names, all kept

### flight-4: Flight: side panel status block

- **Problem:** Two-line green 'Ready to fly' and a red renderer error sit above the tabs with equal prominence to real faults, and scroll away with the tabs; ready is already implied by an enabled Start and the Stopped chip.
- **Where:** src/features/flight/FlightSidePanel.tsx:89-111,135
- **Change:** Order the block faults, warnings, info, ready; show ready as a one-line 'Ready to fly' (full sentence in title and sr-only), give alerts one consistent left-rule row style, and make TabsList sticky at the top of the aside.
- **Correction:** Order the messages: faults, damage, warnings and blockers, information, ready. Keep every existing role exactly and add no always-mounted role=alert. Use hairlines, not coloured side bars. TabsList: sticky top-0 z-10 bg-chrome -mx-4 px-4. Give the aside 'relative' and scroll-pt of at least the tab height. Keep testid flight-ready visible outside the tabs. Below 800px the aside is not the scroller, so sticky simply has no effect there.
- **Why:** The aim is right: faults currently sit below the green ready line and above the tabs. But the aside is not position:relative, and a sticky tab list without an opaque background and scroll padding would cover fields that blocker links focus by id (WCAG 2.4.11).
- **Where things move:** Ready sentence: title + sr-only. Every alert stays in the block with the same role.
- **Tests touched:** none found asserting the sentence text; flight-ready testid and alert roles unchanged

### flight-5: Flight Setup tab and Tuning readiness: thrust factor

- **Problem:** Raw 'THR_MDL_FAC 0.490918 (derived) · Fit error … · Nominal pack …' run-on text in two places, and tuning prints air density as 1.2249991558877122.
- **Where:** src/features/flight/FlightSidePanel.tsx:170; src/features/tuning/TuningPage.tsx:87-93
- **Change:** Render the factor through one shared component as labelled readouts ('Thrust curve factor (THR_MDL_FAC)', Fit error, Pack state), splitting the existing string on ' · ' without touching the domain function, and format air density with toFixed(3) as Scenarios does.
- **Correction:** Add one shared component that renders the first part under 'Thrust curve factor (THR_MDL_FAC)' including the source in brackets, then Fit error and Pack state rows when there are three parts, or the second part as one plain muted line when there are two. Keep testid thrust-factor on the wrapper. Leave the domain function unchanged. Format air density with toFixed(3) at TuningPage.tsx:93.
- **Why:** Splitting on ' · ' gives three parts only when a fit exists. thrust-curve.ts:173 returns two parts when it does not ('... · Fit error and pack state unavailable'), so labelled Fit error and Pack rows would be wrong or empty. The source word (derived / user override / fit unavailable) must also survive.
- **Where things move:** Same values as three labelled lines.
- **Tests touched:** none (thrustFactorReadout unchanged; scenario-protocol.test.ts:966 tests the function only); keep testid thrust-factor

### flight-6: Section counts

- **Problem:** A bare '0' follows 'Flight setup' and 'Conditions', reading as a value rather than 'no blockers'.
- **Where:** src/features/flight/FlightSetup.tsx:37; src/features/scenarios/ScenariosPage.tsx:201
- **Change:** Pass count={blockers.length || undefined} so the number shows only when something is missing.
- **Where things move:** Zero count removed; readiness is stated by the Ready line.
- **Tests touched:** none found

### flight-7: Flight Debug: indicators

- **Problem:** Five stacked two-line blocks colour the whole 'name: state' line, so ok and warning are hard to scan.
- **Where:** src/features/flight/DebugPanel.tsx:67-78
- **Change:** Render name in fg with a right-aligned coloured state word and the detail muted below, listing warnings first.
- **Where things move:** none
- **Tests touched:** check flight-performance/flight-live specs for '<name>: <state>' text before splitting; if used keep one text node or update

### flight-8: Flight toolbar: external group

- **Problem:** A long Windows-only checkbox label competes with run controls and forces horizontal toolbar scroll at 880 px and 200 % zoom.
- **Where:** src/features/flight/FlightToolbar.tsx:39,62-68
- **Change:** Replace whitespace-nowrap/overflow-x-auto with wrapping by group, and at widths below about 1250px move the record checkbox into a small 'SITL options' popover beside SITL.
- **Correction:** Wrap by whole groups, give the status chip a minimum width, and leave the SITL checkbox and the Workshop link inline. No popover.
- **Why:** Grouping is fine. Moving one checkbox into a popover adds a click and hides 'Record SITL RGB and depth' at narrow widths, which windows-sitl.spec uses directly. The status chip also changes width in flight ('Running' to 'Paused · ...') and could re-wrap the bar under the pointer.
- **Where things move:** Record SITL RGB and depth: SITL options popover when narrow, inline when wide. Workshop link stays.
- **Tests touched:** tests/e2e/windows-sitl.spec.ts (label 'Record SITL RGB and depth') if run at a narrow width

## Scenarios

### scen-1: Scenarios: nine rows

- **Problem:** Each row mixes title, raw id, help, inputs, prerequisite link and amber sentence in one column while Run sits far right, so rows have uneven heights and two fall below the fold.
- **Where:** src/features/scenarios/ScenariosPage.tsx:273-330
- **Change:** Lay each li out as an aligned grid at @min-[880px] (name+help | input or source link | status: need/expected failure | Run), stacking below that; keep it a ul/li list and keep results expanding full width under the row.
- **Correction:** Use a row grid only when the section is at least 880px wide, stacked below that. Alerts, landing warning and results take full-width rows under their scenario. Keep one ul with one li per scenario and scenario-need-* visible. Show a visible neutral 'Passes when it fails' chip with the full sentence in help. Keep info.tests in the details dialog.
- **Why:** The page content is capped at 1100px and the proposal does not place the landing warning (role=status), the scenario error alert, the recording alert or the results. 'Centre-of-mass offset (forward)' needs a column of about 300px. Inverted scenarios must still visibly say that failing is the expected result.
- **Where things move:** Scenario id: first line of its help popover. Expected-failure sentence: 'Passes when it fails' chip in the status column with the full sentence in the help popover. Build mass and motor distance: caption under their input.
- **Tests touched:** none expected: scenarios.spec.ts:91-97 checks '> li' count, help dialog contains-text, link names; keep testids

### scen-2: Scenarios: conditions

- **Problem:** A full 'Conditions' section with two ruled lines precedes the list when everything is ready.
- **Where:** src/features/scenarios/ScenariosPage.tsx:201-218
- **Change:** When gate.ok, show one row: green Ready mark and short text (full sentence sr-only/title) plus the conditions text and Flight setup link; keep the full checklist layout when blocked.
- **Where things move:** Ready sentence and conditions share one row under the Conditions heading.
- **Tests touched:** none expected; keep testids scenarios-ready and scenarios-conditions

## Tuning

### tune-1: Tuning: parameter rows

- **Problem:** Every parameter takes two lines, mostly repeating 'Unit not documented · Range No documented bounds', with 'PX4 default' on each row and very wide inputs.
- **Where:** src/features/tuning/TuningPanel.tsx:127-148
- **Change:** Make each group one aligned table-like grid with a header (Parameter, Value, PX4 default, Unit, Range, Reset), one line per parameter and a ~7rem input; show '—' for undocumented unit/range with the words kept sr-only and a single footnote, and highlight the default only when the value differs.
- **Correction:** Use the grid table only at section @min-[560px], and a compact two-line stacked row below that. The label contains only the parameter name. Do not repeat 'Reset' as a header. Keep aria-label 'Reset X', one input per parameter, 'PX4 default <value>' and the documented range in the DOM. Related-value errors span the full row. Update tuning-panel.test.ts near line 66 for the markup it asserts.
- **Why:** In the two-column page the editor is only about 390-580px wide at main widths of 900-1230px. Six columns need roughly 540px or more. tuning.spec uses getByLabel('MC_ROLL_P', exact), so the unit, default or range must not become part of the label.
- **Where things move:** 'PX4 default' label: column header (sr-only prefix per row for aria-describedby). Unit/Range: columns. source.locator title: on the row. Errors: full-width line under the row.
- **Tests touched:** tests/unit/tuning-panel.test.ts:66 asserts 'PX4 default <span class="num text-fg">' and must be updated; :67 range text must stay in markup

### tune-2: Tuning: save bar and step test column

- **Problem:** Save/Reset and the step test scroll away while editing a long parameter list.
- **Where:** src/features/tuning/TuningPanel.tsx:84-118,157
- **Change:** Make the Save / Reset all / status row sticky under the PageHeader (top-12, bg-bg), and at @min-[900px] make the step-test column sticky with its own scroll (relative, because it holds sr-only text).
- **Correction:** Move the Save/status row to be a direct child of the editor column and make it 'sticky top-12 z-[5] bg-bg'. Add scroll-margin-top to the inputs. Make the step-test column sticky only from 900px main width on tall windows, with 'self-start relative overflow-y-auto' and a dvh-based max-height. Keep 'All changes saved' and the save error roles.
- **Why:** The Save row sits inside the short 'Controller tuning' Section, so position:sticky would release as soon as that section scrolls away. Container height units do not work either, because main is only an inline-size container.
- **Where things move:** none
- **Tests touched:** none

## Input

### input-1: Input: calibration form

- **Problem:** Selects and dead-zone inputs stretch about 500 px and the four sticks need a tall 2x2 stack.
- **Where:** src/features/input/CalibrationPanel.tsx:132-205
- **Change:** Use auto-fit columns (minmax(220px,1fr), four across when room), cap selects at about 16rem and dead zone at 7rem, and put Reverse and Live preview on one row.
- **Correction:** Use @[560px]:grid-cols-2 and @[940px]:grid-cols-4. Cap select and dead-zone widths as proposed. Keep 'Live preview <value>' in one element, and keep error paragraphs directly under their fields.
- **Why:** auto-fit minmax(220px) gives a 3+1 layout at about 784px. input.spec needs 'Live preview 1.000' as the exact text of one element.
- **Where things move:** none (same fieldsets, tighter)
- **Tests touched:** none; keep fieldset legends and labels (input.spec.ts)

### input-2: Input: device readings

- **Problem:** Axis and button values wrap as one run of mono text while the column below stays empty.
- **Where:** src/features/input/InputPage.tsx:54-68
- **Change:** Lay each dl out as a two-column grid with name left and value right, hairline separated, using text-fg-muted sans for names.
- **Where things move:** none
- **Tests touched:** none; keep dl aria-label Axes/Buttons and dt/dd

## Components

### components-1: Components detail spec list

- **Problem:** Every value prints a full second line with source, host, locator and read date; on MN3110 it is the same text about 14 times and it doubles the height.
- **Where:** src/features/components/ComponentsPage.tsx:418-436; test-results/before/components.png
- **Change:** Keep per row the condition and a single link 'Manufacturer [1] ↗' (full citation in title and an sr-only span inside the link); add a numbered 'Sources' list under spec-list that prints each unique reference once. Rows with no condition fit label, source marker and value on one line.
- **Correction:** Keep 'Manufacturer' in spec-source and put a single link '[1]' beside it with the full citation as sr-only text inside the link. Number by the full reference (URL, locator and date). References without a URL get a plain marker, not a link. Number the references in InactiveSpecs too. Put the Sources list outside the dl. Leave the fill row, conflict warning, curves and tables unchanged, and run the before/after import comparison of spec-list.
- **Why:** components.spec requires exactly one link per spec row, spec-source text exactly 'Manufacturer', and a link containing 'example.com · p. 2 · read 20...'. A bare '[1]' link fails, and grouping by URL loses the page locator and the read date.
- **Where things move:** Host, locator and read date: to the Sources list under the specs (still linked, still in the row link's accessible text). Source class and condition stay in the row. Gap-fill line and Remove unchanged.
- **Tests touched:** tests/e2e/components.spec.ts:139-144 (spec-source text and link toContainText still pass if the citation is sr-only inside the link); tests/e2e/components.spec.ts:156,197 (spec-list innerText compare); tests/e2e/propulsion.spec.ts:144; tests/unit/component-library.test.ts:205 (formatReference unchanged)

### components-2: Components detail header and spec hierarchy

- **Problem:** Four meta rows with full hairlines and a muted small 'Specifications' heading look the same as the spec rows.
- **Where:** src/features/components/ComponentsPage.tsx:315-337, 341-348
- **Change:** Collapse Category, Manufacturer and Origin/updated into one muted subline under the title (dt kept sr-only), show Notes as a paragraph, and make 'Specifications' a body-size semibold heading with fg colour.
- **Where things move:** Meta values move to the subline; Notes below it
- **Tests touched:** tests/e2e/components.spec.ts (component-detail toContainText name / 'Imported'); tests/e2e/links.spec.ts (component-detail)

### components-3: Components two-column page

- **Problem:** List and detail share the page scroll, so reading a long spec list moves the library away and picking a lower row leaves the detail off screen.
- **Where:** src/features/components/ComponentsPage.tsx:157-158, 238-258
- **Change:** At the two-column breakpoint make the detail column sticky below the page header with its own overflow-y-auto (relative) and max height; make the category chip row and search part of a compact header. Single column unchanged.
- **Correction:** Only when the container is at least 960px: detail pane 'self-start relative sticky top-14 overflow-y-auto' with max-height calc(100dvh minus page header and status bar). Check that scrollIntoView from ?id=&field= links still reveals the field. Drop the compact-header item or specify it exactly.
- **Why:** Main is an inline-size container, so a container-height limit is invalid. A sticky pane without 'relative' lets sr-only content stretch the page (DESIGN.md rule). The 'compact header' part is too vague to check.
- **Where things move:** none
- **Tests touched:** tests/e2e/propulsion.spec.ts (highlight scrollIntoView); tests/e2e/guide-screenshots.spec.ts:43-46; tests/e2e/layout.spec.ts

## Workshop

### workshop-1: Workshop toolbar

- **Problem:** About 20 equal 28 px controls in one strip mix edit tools, view settings, output and panel toggles; Measure sits in the 'Output' group with the panel toggles.
- **Where:** src/features/workshop/WorkshopToolbar.tsx:103-136
- **Change:** Toolbar keeps History, then tools (Move, Rotate, Resize, Snap, Measure), and at the far right Save image, Full screen and the two panel toggles. Projection, view presets, Fit, Grid, CoM, Wires and Exploded move to a compact wrapping cluster overlaid top-left in the viewport, with the explode slider next to Exploded; keep every accessible name.
- **Correction:** Render the cluster as a sibling of viewport-3d inside viewport-drop, starting at least 8px in from both edges, with pointer-events-none on the wrapper and pointer-events-auto on the buttons. One row only. Below about 520px viewport width, keep these controls in the toolbar's More popover. Keep all accessible names and titles ('Orthographic projection (P toggles)', 'Top view ...'). Do not cover mount labels, dimension labels or drop markers. Build it together with workshop-2.
- **Why:** About 14 e2e steps deselect by clicking viewport-3d at x:5,y:5, so a cluster at the top-left corner would swallow them. The viewport can be 320px wide and the full cluster is about 440px. inspection.spec:78 needs explode-spread inside viewport-drop, and workshop.spec:99 needs 'Enter full screen' in 'More workshop tools' at 932x560.
- **Where things move:** Persp/Ortho, Top/Front/Right/Iso, Fit, Grid, CoM, Wires, Exploded and the explode slider: viewport cluster. Measure: tools group. The 'More' popover keeps overflow only, keyed to available width.
- **Tests touched:** tests/e2e/workshop.spec.ts:99-101 (More dialog holds Enter full screen at 932x560); tests/e2e/inspection.spec.ts (Ortho, Exploded view on, explode-spread, Save image); tests/e2e/parts.spec.ts (Ortho); tests/e2e/shortcuts-setting.spec.ts

### workshop-2: Right panel View / Axes / Controls

- **Problem:** CoM and Wires Show/Hide repeat toolbar toggles, Projection repeats the toolbar and status strip, Grid cell repeats the status strip; Axes and Controls reference text is always appended under the inspector.
- **Where:** src/features/workshop/WorkshopPage.tsx:596-620, 638-677, 426; WorkshopToolbar.tsx:122-123
- **Change:** Keep only Parts Detailed/Simple and Collision shapes Show/Hide in View. Delete the two duplicate rows and move the fixed facts, axis key and shortcut list into one 'Help: Viewport controls' HelpTip in the View header.
- **Correction:** First make sure the CoM and Wires toggles are always in the toolbar, the viewport cluster or More, then remove the panel rows. Help states 'Vertical FOV 35° in perspective, none in orthographic'. Add W/E/R/S, Delete, arrows, Page Up/Down and Ctrl+Z/Y/D to the shortcut list.
- **Why:** The duplicates are real, but the panel rows can go only if CoM and Wires stay reachable at every width. The shortcut help also omits working keys.
- **Where things move:** CoM and Wires: existing toolbar/viewport toggles (C key stays). Projection: segmented control and status strip. Vertical FOV 35 deg, grid cell 10 mm, major line 100 mm, axis colours and the 11 shortcuts: HelpTip.
- **Tests touched:** tests/e2e/inspection.spec.ts (group Part display, Detailed, Simple stay); tests/e2e/collisions.spec.ts (collision toggle stays)

### workshop-3: Part inspector Shape and Placement

- **Problem:** Position, rotation and size take one full-width row per axis (nine or more rows), pushing Mass and Specifications far below the fold.
- **Where:** src/features/workshop/PartPanels.tsx:438-467, 784-797
- **Change:** Render Position, Rotation and box size each as one labelled row of three compact inputs with visible X/Y/Z prefixes, falling back to stacked rows under about 230 px container width. Keep ids, and keep 'Position X' etc. as accessible names (sr-only prefix); add a compact variant to NumberField.
- **Correction:** Use a threshold of about 200px, put the unit in the row label and use smaller input padding. Do not widen the default panel. Keep element ids, accessible names 'Position X' and so on, and one role=alert per invalid field, shown full width under the row. The compact NumberField belongs to the shared package.
- **Why:** The default right panel is 260px, about 228px after padding and less with a scrollbar. The proposed 230px fallback would therefore apply by default and the change would do nothing.
- **Where things move:** none (same fields, same ids, errors shown under the row)
- **Tests touched:** tests/e2e/inspection.spec.ts (part-pos-*); tests/e2e/parts.spec.ts; tests/e2e/acceptance.spec.ts

### workshop-4: Left panel scroll and Add part

- **Problem:** Two stacked scroll regions (Add part capped at 60 %, sections below) and two-column buttons that truncate 'Flight controller' and 'Landing gear'.
- **Where:** src/features/workshop/WorkshopPage.tsx:518,525-528; PartPanels.tsx:157,177-181
- **Change:** Make project-panel one scroller (put data-testid project-sections on it) with Add part as its first section. Give kind buttons two-line wrapping (min-h-8, no truncate) or a one-column fallback below 220 px, and raise the default panel width from 240 to 264 px.
- **Correction:** Keep the 240px default and let the labels wrap to two lines ('Flight controller', 'Landing gear') instead of truncating. One scroller for the left panel is fine if data-flight-field-group='add-part', the add-part-<kind> ids and the direct-child header styles stay, and a placement error is scrolled into view. Re-run prop-on-mount.spec, which drags from a button's bounding box.
- **Why:** A 264px default does not fit the minimum window: 264 + 260 + 320 + 2 = 846px against 828px of main. Today's 240px gives 822px and fits.
- **Where things move:** none; the 'New parts start with a placeholder shape and no mass' sentence moves to a HelpTip on Add part, 'Adds to X, or drag onto a mount' stays
- **Tests touched:** tests/e2e/layout.spec.ts; tests/e2e/guide-screenshots.spec.ts:40; tests/e2e/parts.spec.ts:51 (add-target); tests/e2e/prop-on-mount.spec.ts:66

### workshop-5: Left panel section order

- **Problem:** Ten equal-weight sections; Project (name and frame already in the toolbar) is first and open, while Checks starts closed at the bottom edge.
- **Where:** src/features/workshop/WorkshopPage.tsx:529-564; test-results/before/workshop.png
- **Change:** Order under two small group captions: Build (Assembly, Frame, Motors, Project) and Verify (Checks, Ready to fly, Mass, Propulsion, Interference, Environment). Default Project to closed, keeping the frame name as its summary.
- **Correction:** Order: Checks, Ready to fly, Propulsion, Mass, Interference, Environment, or split PropulsionSections explicitly. Group captions are siblings, not wrappers. A new defaultOpen affects only users with no saved state. Collapsed sections must still show their issue count or warning in the summary. project-panel must still contain 'Hex X' (workshop.spec:43).
- **Why:** Ready to fly and Propulsion are both rendered by PropulsionSections, so Mass cannot be placed between them without splitting that component. Wrapper elements around groups break the '[&>section>header]' styles.
- **Where things move:** Project section moves to the end of Build; all others reorder only (saved open state is kept by persistKey)
- **Tests touched:** tests/e2e/workshop.spec.ts:43 (project-panel contains 'Hex X'; summary keeps it)

### workshop-6: Part inspector selects and helper text

- **Problem:** Fixed 150 px selects clip component names ('Tattu Tattu G-Tech') and permanent paragraphs explain normal states.
- **Where:** src/features/workshop/PartPanels.tsx:331,350,485,641,657-665
- **Change:** Let Kind, Attached to, Component and Attachment selects flex to the panel width (Component on its own line under its label). Move only the 'linked' explanation into a HelpTip beside Component; keep the missing, empty-library and not-linked messages visible.
- **Where things move:** 'Stated size and mass come from this component…' goes to the Component HelpTip (keep part-component-note testid there or sr-only)
- **Tests touched:** none found for part-component-note; select option labels unchanged

### workshop-7: Part inspector actions

- **Problem:** Duplicate and Delete sit after every section, far below the fold.
- **Where:** src/features/workshop/PartPanels.tsx:560-581
- **Change:** Make the Duplicate/Delete row a sticky footer of the view-panel scroller (bg-chrome, top hairline), or render them as named icon buttons in the inspector header beside Clear selection.
- **Correction:** Use only the sticky footer: bg-chrome, top hairline, z-10, scroll-padding-bottom on view-panel. Delete keeps its text and '(+N)' count.
- **Why:** The option with an icon Delete beside 'Clear selection' invites mis-clicks and loses the '(+N)' count. The cited tests cover the component library detail, not this inspector.
- **Where things move:** Duplicate and Delete (+N) stay with the same names, pinned
- **Tests touched:** tests/e2e/components.spec.ts and links.spec.ts (Delete/Duplicate roles)

## Electrical

### electrical-1: Electrical schematic default layout

- **Problem:** Columns are fixed at x = 0/260/540/840, so absent roles (no power module or ESC) leave a wide empty middle.
- **Where:** src/features/electrical/ElectricalPage.tsx:273-282
- **Change:** Compute column x from only the roles present (about 260 px pitch, order unchanged) and set fitViewOptions maxZoom 1.2. Positions saved in doc.schematic are untouched.
- **Correction:** Drop empty columns but keep the present gaps (260/280/300), and only when the schematic has no saved positions. fitView maxZoom 1.2 is fine.
- **Why:** Boxes have a 200px minimum and no maximum width, so a 260px pitch can overlap wide ones. Compacting columns when some boxes were placed by hand moves the others onto them.
- **Where things move:** none
- **Tests touched:** tests/e2e/electrical.spec.ts and phase3-performance.spec.ts (schematic-node; check only)

### electrical-2: Electrical toolbar and status strip

- **Problem:** Navigation (Workshop) sits in the same button row as actions, and the footer repeats the 'Wires N' heading.
- **Where:** src/features/electrical/ElectricalPage.tsx:181-194, 237-242, 231
- **Change:** Order the toolbar as title, Workshop link (ghost) next to it, spacer, undo/redo, PCB and Calculations as ghost toggles, then primary Auto-wire. Keep the footer for save state and wire count only if tests need it; otherwise show only SaveIndicator.
- **Correction:** Keep the link name 'Workshop' (phase3-acceptance:110) and sr-only labels below 460px. Change the PCB button in BoardPanel.tsx. Keep the wire count in the footer.
- **Why:** Moving Workshop beside the title is fine. The PCB button lives in BoardPanel.tsx, not in the page. The footer wire count is the only one visible without scrolling, because the Wires heading is at the bottom of the aside.
- **Where things move:** Workshop link: beside the title; footer wire count: the Wires heading count
- **Tests touched:** tests/e2e/phase3-acceptance.spec.ts:110; tests/e2e/electrical.spec.ts (toggle-calculations, auto-wire)

## Shared

### shared-1: Every page: PageHeader, Section, subheadings

- **Problem:** Page title 15px, section title 13px (same as body), subheading 12.5px and labels 12.5px, so nothing leads.
- **Where:** src/styles/globals.css:28-32; src/components/section.tsx:54; src/components/page-header.tsx:11; src/features/analysis/AnalysisPage.tsx:197,208,224,309,331,397,405
- **Change:** Raise --text-page to 18px and set Section h2 to text-title (14px) or a new 14.5px step; add a SubHeading component in section.tsx (caption size, medium, fg-muted, mt-4 mb-1) and use it for the hand-written h3s. Update the type table in DESIGN.md.
- **Correction:** --text-page 18px (check the run-title h2, which also uses it) and h2 text-title (14px). SubHeading accepts id, title, className and children, at label size rather than caption because 11.5px is hard to scan. h2 text stays a direct child. Check wrapping with summaries in the 200-240px workshop panels, for example 'Torque (body X / Y / Z)', which already wraps. Update the DESIGN.md type table and 'text-title: Dialog titles'.
- **Why:** The tokens are confirmed at globals.css:28-32, and h2 is 13px, the same as body text. The h3 list is incomplete, though: the same hand-written class is also in MassPanel, EnvironmentPanel, InterferencePanel, FlightEnvironmentSections and TerrainSection. Some h3s carry a title tooltip, an id used by aria-labelledby, or a unit span. Tests match '>Data</h2>' and '>label</h2>' directly.
- **Where things move:** none
- **Tests touched:** none (layout.spec.ts and app.spec.ts overflow checks must still pass)

### shared-2: Byte counts and decimals (Telemetry, Settings, Dashboard)

- **Problem:** Raw counts such as '1,106,086 B', three duplicate formatters, locale date in Telemetry vs formatTimestamp elsewhere, raw seconds '3.136 s'.
- **Where:** src/features/telemetry/TelemetryPage.tsx:22-24,117,247-248; src/features/settings/SettingsSections.tsx:47-49; src/features/dashboard/DashboardPage.tsx:123; src/features/flight/FlightSidePanel.tsx:79; src/lib/utils.ts:16
- **Change:** Add formatBytes to lib/utils (B below 1024, else KiB/MiB with one decimal), put the exact byte count in title, and use it in all four places. Use formatTimestamp in Telemetry list, run facts and comparison options.
- **Correction:** Add an optional seconds argument to formatTimestamp and use it for the Telemetry list, run facts and comparison options. formatBytes: 'N B' below 1024, else KiB/MiB. Keep the dash for null and undefined, and keep the exact count visible in 'Recording details'. Settings tests use values below 1024 and stay valid.
- **Why:** Confirmed: formatTimestamp drops seconds (utils.ts:16-19), while the current toLocaleString output shows them. Two runs in one minute, which is normal for step tests and scenarios, would look the same in the run list and in Compare with. An exact byte count only in a title is out of reach for keyboard users. There are four byte formatters, not three.
- **Where things move:** Exact byte counts move to hover title (copy them to a visible detail line in 'Recording details' for the run page).
- **Tests touched:** settings-render.test.ts (values under 1024 keep the 'N B' form); grep e2e for ' B' before merging (none found)

### shared-3: Form controls app-wide

- **Problem:** Native inputs carry their own class strings with different height, background and border from Select and Input.
- **Where:** src/features/telemetry/ChannelPicker.tsx:6; src/features/tuning/tuning-values.ts:3; src/features/electrical/BoardStudy.tsx:23; src/features/flight/FirmwarePanel.tsx:74-88; src/components/ui/field.tsx:8; src/components/ui/select.tsx:6
- **Change:** Export one compact field variant (h-7, bg-chrome, border-field-line, aria-invalid) from ui/field.tsx, add size='sm' to Input, and point these class strings at it. Do not change element types or ids.
- **Correction:** The shared package only exports the compact field class and Input size='sm'. Each area package then adopts it in its own files. Keep aria-invalid styling, ids and element types.
- **Why:** The idea is right, but it edits telemetry, tuning, electrical and flight files, so as one work item it crosses every fence.
- **Where things move:** none
- **Tests touched:** telemetry.spec.ts; tuning.spec.ts; electrical.spec.ts; board.spec.ts

### shared-4: Text buttons and links

- **Problem:** Inline actions are underlined grey in Analysis, accent no-underline in Telemetry and Flight, and fg-muted elsewhere, against the 'cyan means interactive' rule.
- **Where:** src/features/analysis/AnalysisPage.tsx:95,164,168; src/features/telemetry/TelemetryPage.tsx:134,237; documentation/DESIGN.md colour table
- **Change:** Add Button variant='link' (and an equivalent link class): accent, underline on hover or always inside prose; use it for LinkButton, Report, Telemetry, View all.
- **Correction:** The shared package adds Button variant='link' and a matching link class, always underlined inside prose and underlined on hover or focus only when standing alone. Each area adopts it. Keep link versus button semantics and existing names.
- **Why:** The colour inconsistency is confirmed, but the change crosses fences, and links inside sentences marked by colour alone fail WCAG 1.4.1.
- **Where things move:** none
- **Tests touched:** button.test.ts; analysis.spec.ts

## Telemetry

### telemetry-1: Telemetry run page

- **Problem:** Metadata, export, a full-width 320px replay, transport, verify and two toolbars stack, so the first graph starts near y=870 of 1080.
- **Where:** src/features/telemetry/RunGraphs.tsx:192-252; src/features/telemetry/ReplayPanel.tsx:88-122
- **Change:** Wrap ReplayPanel+VerifyPanel and the Telemetry layout section in a grid, @min-[1200px]:grid-cols-[minmax(0,5fr)_minmax(0,7fr)], with the replay column sticky top-14 self-start (not sticky below that width or on short windows). Single column below the breakpoint; the shared cursor is unchanged.
- **Where things move:** Replay, transport and Verify go to the left column; Graphs toolbar, comparison and graph cards to the right column.
- **Tests touched:** replay.spec.ts and telemetry.spec.ts (selectors unchanged; re-run, plot widths change)

### telemetry-2: Telemetry run header

- **Problem:** Thirteen equal-weight facts in an auto-fit grid, provenance (versions, protocol, hash) as loud as duration and status.
- **Where:** src/features/telemetry/TelemetryPage.tsx:114-145
- **Change:** Show Project, Kind, Started, Duration, Samples, Size, Status in one compact wrapped row (label above value, caption label). Put Engine, App, Protocol, Sample period, Run ended, State hash in a native <details> 'Recording details'. A native details keeps the text in the DOM.
- **Correction:** Keep Run ended in the visible row. Put Engine, App, Protocol, Sample period, State hash and the exact byte count in native details 'Recording details'. Integrity and incomplete warnings stay outside it. 'test-engine' stays in the DOM text.
- **Why:** 'Run ended' is the outcome (why the run stopped), not provenance. Hiding it makes a crash or cut-off reason harder to find.
- **Where things move:** Six provenance facts one click away under 'Recording details'.
- **Tests touched:** telemetry.spec.ts:64 (region 'Selected run' contains 'test-engine'; textContent still passes with native details)

### telemetry-3: Telemetry run actions

- **Problem:** Report link and Back sit top right, Export CSV with two checkboxes on its own row, Verify alone below the replay.
- **Where:** src/features/telemetry/TelemetryPage.tsx:58-68,131-137,153; src/features/telemetry/VerifyPanel.tsx:49-59
- **Change:** Make one action row under the title: Export CSV plus its two checkboxes on the left, Report (styled as a secondary Button asChild) and Back to runs on the right; put Back first next to the title. Keep the checkboxes visible and move Verify onto the replay transport row.
- **Correction:** Back beside the run title, the CSV button with its two checkboxes as one group, Report on the right as a link named 'Report'. Keep focus on the run heading when it opens and focus return to the row on close. Keep the roles of the CSV and Verify messages and 'Verification result'. Do 3 and 5 in one package.
- **Why:** The proposal puts Back both on the right and first beside the title. Moving Verify also touches the same file as telemetry-5.
- **Where things move:** CSV group into the header row; Verify, Cancel verification and result beside the transport.
- **Tests touched:** replay.spec.ts, phase7-acceptance.spec.ts (names unchanged)

### telemetry-4: Graphs toolbar and graph cards

- **Problem:** Graphs, Compare with, Align and two 'Missing from … None' lines take separate rows, and each card ends with Edit channels and Remove graph below a full legend.
- **Where:** src/features/telemetry/RunGraphs.tsx:124-137,197-242
- **Change:** One wrapping toolbar (title, layout select, Add graph, Compare with, Align by); join the two Missing lines into one caption line. In the card put Edit channels and Remove graph on one footer row.
- **Where things move:** Compare with and Align by into the toolbar; Remove graph beside Edit channels.
- **Tests touched:** telemetry.spec.ts (graph combobox must stay only inside ChannelPicker); packaged.spec.ts

### telemetry-5: Replay transport

- **Problem:** The hold-last-sample sentence repeats the Replay help tip and the slider takes its own row.
- **Where:** src/features/telemetry/ReplayPanel.tsx:88-91,103-125
- **Change:** Put the slider inline as flex-1 between the buttons and time, and replace the paragraph with a muted '250 Hz · held samples' beside the time; the full explanation stays in the Replay help tip, which must also show whenever transportReady.
- **Correction:** Slider on its own row by default, inline only from about 700px with a minimum width of 160px. Show Help whenever the transport is ready, and include the saved-build sentence only when a scene exists. Keep the names 'Replay position' and 'Replay time'.
- **Why:** In telemetry-1's left column (about 480px) the buttons, speed and time already use about 470px, so an inline slider would be crushed. replay.spec needs the sentence 'the viewport uses those for its parts' in the Replay help.
- **Where things move:** Paragraph merges into the transport row and help tip.
- **Tests touched:** replay.spec.ts; phase7-acceptance.spec.ts

### telemetry-6: Telemetry run list

- **Problem:** Hand-built table with different row height and header style from Dashboard and Projects, and a lone 'Total on disk' line above a rule.
- **Where:** src/features/telemetry/TelemetryPage.tsx:214,221-262
- **Change:** Use Table/Th/Td from components/table and move Total on disk into PageHeader actions beside Refresh runs.
- **Correction:** Put Table inside the existing overflow-x-auto wrapper, made 'relative' with px-3 so the bleed is not clipped. Keep the sr-only caption, 'th scope=row' for the project, the sr-only Actions header and the focus-return ref. Total on disk in PageHeader actions is fine, but keep its error state visible.
- **Why:** components/table.tsx supports the props needed, but Table adds a -mx-3 wrapper with no overflow handling, and Td is nowrap. Dropping the present overflow-x-auto wrapper would make the page overflow at 880px and at 200 % zoom.
- **Where things move:** Total on disk to the page header, visible in list and run views.
- **Tests touched:** telemetry.spec.ts; replay.spec.ts; phase7-acceptance.spec.ts (keep the sr-only caption)

## Settings

### settings-1: Settings grid

- **Problem:** Two-column row grid with max-w-prose cells leaves tall holes (Database copies next to Data, Graphics next to Diagnostics) and wide right-hand gaps.
- **Where:** src/features/settings/SettingsPage.tsx:122-138
- **Change:** Replace the row grid with two independent flex columns at @min-[880px], container max-w-[1100px] centred: left Data, Database copies, Logs and diagnostics; right Graphics, Recording, Keyboard, About.
- **Where things move:** Diagnostics moves to left column below Database copies; DOM and tab order change to column order.
- **Tests touched:** settings-render.test.ts (heading presence only); settings.spec.ts

## Report

### report-1: Flight report

- **Problem:** All table headers and row headers are bold at body size, h3s have no size, and tables stretch 1550px with every row ruled, so it reads as a spreadsheet.
- **Where:** src/features/telemetry/report/report.css:11-13,34-35,37-49
- **Change:** Screen CSS only: h2 16px with more top padding, h3 13px fg-muted, column th caption-size fg-subtle medium, row th normal weight, .report-table max-width 960px with numeric cells tabular and right aligned, .flight-report max-width 1100px. Leave the @media print block as is and check the PDF.
- **Correction:** Add the new rules inside '@media screen' and leave the base and print rules alone. Right-align only cells and headers explicitly marked numeric; headers have no class today, so add one in ReportPage.tsx. Keep scope attributes. Keep the figures grid and heading levels. Compare a PDF before and after.
- **Why:** The rules at report.css:8-52 are not inside a media query, so they also produce the PDF. Editing them in place changes the print output. A 960px table cap can also squeeze the eight-column Impacts table. Only some numeric cells carry the num class.
- **Where things move:** none
- **Tests touched:** telemetry-report.test.ts; telemetry-report-pdf.test.ts; report.spec.ts

## Analysis

### analysis-1: Analysis layout

- **Problem:** Window media query drives the columns, readouts span 750px between label and value, and short sections (Hover balance, Electrical) leave large holes.
- **Where:** src/features/analysis/AnalysisPage.tsx:154-167
- **Change:** Use @min-[880px]: instead of min-[1100px]: and two independent column stacks with max-w about 1200px: left Mass, Propulsion; right Readiness, Hover balance, Electrical, Scenarios. Readiness first puts the verdict above the fold.
- **Correction:** Put the Readiness stack first in the DOM and first on screen: left Readiness, Hover balance, Electrical, Scenarios; right Mass, Propulsion. Do not reorder with CSS alone, so tab order matches. Everything else as proposed.
- **Why:** The window media query at AnalysisPage.tsx:155 is confirmed and breaks the design rule. But with left stack Mass, Propulsion and right stack Readiness first, a single-column window still shows Readiness after Mass and Propulsion, so 'verdict above the fold' is untrue at 880px (main is 828px).
- **Where things move:** Readiness to top of the right column; other sections keep their content.
- **Tests touched:** analysis.spec.ts (testids unchanged); guide-screenshots.spec.ts

### analysis-2: Analysis Propulsion missing-data text

- **Problem:** The missing ambient altitude is explained three times (amber line, thrust line, max-thrust line).
- **Where:** src/features/analysis/AnalysisPage.tsx:292-300,326-329
- **Change:** When noAltitude, render the altitude-missing block as a short link line directly under the thrust sentence ('Enter it under Flight setup') and hide the motor-max-none paragraph in that case only. Keep both testids and the button.
- **Correction:** The link line names the value: 'Ambient altitude is not entered. Enter it under Flight setup.' Keep both testids and the button. Hide motor-max-none only when altitude is the sole cause.
- **Why:** On an incomplete project the thrust sentence can be about a different missing value, so 'Enter it under Flight setup' directly below would point at the wrong thing.
- **Where things move:** The 'Maximum T/W needs…' wording merges with the thrust detail; the max-thrust sentence stays for other causes.
- **Tests touched:** analysis.spec.ts:115-134,159

## Easy to lose

Check that each of these still works.

- [ ] **FlightPage:** 'Reset damage for next flight' behaviour: the Damage switch returns to on for the next flight after each start, and starting moves focus to the flight view (`src/features/flight/FlightPage.tsx (start handler and damage state, 380-580)`)
- [ ] **FlightToolbar / FlightControls:** Attitude hold option is disabled while running or when a device is selected; the reason ('Attitude hold uses keyboard only') is only in the Flight controls help (`src/features/flight/FlightToolbar.tsx; src/features/flight/FlightControls.tsx`)
- [ ] **FlightSetup:** 'Next flight uses' line including the terrain file name; blockers that have no link; blockers list opens by default only when short (4 or fewer) (`src/features/flight/FlightSetup.tsx`)
- [ ] **DebugPanel:** Values shown in the summaries of collapsed sections: time and end reason, warning count, mass, altitude, thrust, ground-effect thrust, torque, hover estimate validity, pack voltage, contact and damage counts (`src/features/flight/DebugPanel.tsx; test-results/before/flight.png`)
- [ ] **DebugPanel:** 'Rate loop: true rates' line, body-axes note, 'World X / Y / Z · — = inactive' note, contact start and end times, damage partner object and time (`src/features/flight/DebugPanel.tsx; test-results/before/flight.png`)
- [ ] **PartPanels:** Assembly tree group labels per mount ('Motor 1 · Front right', 'Free'), explanatory text for copy to mounts, a linked part's own kept values in the popover, source info buttons beside linked sizes (`src/features/workshop/PartPanels.tsx; test-results/before/workshop.png`)
- [ ] **PropulsionPanel:** Validation notes ('*' outside map steps, held-out versus in-sample), J propeller and J rotor method tooltips, 'Shown for comparison; not pooled.', throttle-map median and exclusions, count of unvalidated I0 rows (`src/features/workshop/PropulsionPanel.tsx`)
- [ ] **EnvironmentPanel:** Ground fields are replaced by terrain fields when a terrain is selected; Add obstacle is disabled at MAX_OBSTACLES with no reason; 'more not recorded' contacts line; focus targets for deep links (SectionFieldLinks) (`src/features/workshop/EnvironmentPanel.tsx; src/features/workshop/SectionFieldLinks.tsx`)
- [ ] **ElectricalPage:** 'Set the gauge to calculate resistance. Leave length empty to use the workshop route.', the '(missing)' port option, 'Removed part' label, Backspace as well as Delete removes a wire (`src/features/electrical/ElectricalPage.tsx`)
- [ ] **ComponentsPage:** 'Created <name>' note after duplicate, delete refusal ('used by N parts') in the same note, deep link ?id=&field= that opens the fill editor, columns hidden by width (`src/features/components/ComponentsPage.tsx`)
- [ ] **ScenariosPage:** Run all disabled reason 'No scenario has every value it needs.', 'Saved tuning: ...' error text, 'Pass: the predicted failure happened', runs are saved when Record runs is on (`src/features/scenarios/ScenariosPage.tsx`)
- [ ] **TuningPanel:** Unsaved drafts are kept per project while navigating; a collapsed group must still show 'Check parameter values' when it holds an error (`src/features/tuning/TuningPanel.tsx`)
- [ ] **StepTestPanel:** Run step test is disabled without a stated reason; start-imbalance note 'The controller trims it during the hold'; note that metrics use the true motion; tests are saved when Record runs is on (`src/features/tuning/StepTestPanel.tsx`)
- [ ] **TelemetryPage / RunGraphs:** Failed-status colour, comparison list leaves out the open run and missing runs, per-graph sample query errors, 'Move channels using a third unit to another graph' warning, empty 'Choose channels to plot.' state (`src/features/telemetry/TelemetryPage.tsx; src/features/telemetry/RunGraphs.tsx:124-137`)
- [ ] **ReportPage:** Warnings: incomplete recording (status), damaged recording (alert), engine error (alert), header unavailable, engine request details unreadable, notices; invalid recording ID; Recording API unavailable; PDF saved / could not save the PDF (`src/features/telemetry/report/ReportPage.tsx (FlightReport, ReportRoute, ReportPage)`)
- [ ] **ReportPage:** Collapsed on screen but always printed: Controller and Model limits. Screen only: 'Engine response details' and 'Values as sent to the engine'. Limit source note exists only as a title tooltip in the Damage events table (`src/features/telemetry/report/ReportPage.tsx:21-31,134 and the two details elements in FlightReport`)
- [ ] **Workshop shortcuts list:** Working keys missing from the Controls list: W, E, R, S, Delete, arrow keys, Page Up/Down, Ctrl+Z, Ctrl+Y, Ctrl+D (`src/features/workshop/WorkshopPage.tsx`)

## Edits that collide

Each group has one owner and is built together.

- flight-1 and flight-2 both change FlightViewport.tsx (top overlay); do them together. ReplayPanel and DigitalTwin reuse that component, so telemetry replay must be checked too.
- flight-3 and flight-8 both change the FlightPage, FlightToolbar and FlightControls layout; one owner.
- flight-4, flight-5 and shared-2 all change FlightSidePanel.tsx.
- flight-5, tune-1 and tune-2 share the tuning page; flight-5's component must land in the shared package first.
- flight-6, scen-1 and scen-2 share ScenariosPage.tsx, and flight-6 also touches FlightSetup.tsx: each area applies its own half.
- workshop-1 and workshop-2 both decide where the CoM and Wires toggles live; if done apart, both could remove them.
- workshop-1, 2, 4 and 5 share WorkshopPage.tsx; workshop-3, 4, 6 and 7 share PartPanels.tsx.
- workshop-4's wider left panel contradicts the 880px minimum window and workshop-1's need for viewport width; keep 240px.
- workshop-3's compact NumberField and shared-3's compact field must be one design in the shared package.
- shared-1 raises heading weight while components-2 lowers its headings; use SubHeading for both.
- telemetry-1's narrow left column conflicts with telemetry-5's inline slider; the slider keeps its own row there.
- telemetry-1, 3, 4 and 5 share RunGraphs, ReplayPanel and VerifyPanel; telemetry-2, 3, 6 and shared-2 share TelemetryPage.tsx.
- telemetry-3 contradicts itself on the position of Back; use beside the title.
- analysis-1, analysis-2, shared-1 and shared-4 all change AnalysisPage.tsx.
- settings-1 and shared-2 both change the settings folder.
- shared-3 and shared-4 name files in every area; only the exports belong to the shared package.
- report-1 changes base rules that also feed the PDF, against its own 'print as is' aim; put its rules in @media screen.
