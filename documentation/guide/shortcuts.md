# Keyboard shortcuts

## Anywhere

| Key | Action |
| --- | --- |
| **F1** or **?** | List the keys that work on this page |
| **F11** | Full screen on or off |
| **Ctrl+1** to **Ctrl+6** | Dashboard, Drone Workshop, Electrical Designer, Engineering Analysis, Flight Simulator, Tuning |

[Page keys](../../src/app/shortcuts.tsx)

## Drone Workshop

The question mark beside **View** shows these keys in the app.

| Key | Action |
| --- | --- |
| **1**, **2**, **3**, **4** | Top, front, right, isometric views |
| **F**, **P**, **G**, **X** | Fit, switch projection, toggle grid, toggle exploded view |
| **M**, **C**, **B** | Toggle measurement, centre-of-mass marker, collision shapes |
| **Esc** | Clear a measurement first, then exit measurement mode or clear selection |
| **W**, **E**, **R**, **S** | Move, rotate, scale, toggle snap |
| **Arrow keys**, **Page Up**, **Page Down** | Nudge the selected part horizontally or vertically in its attachment axes |
| **Delete** or **Backspace** | Delete the selected part |
| **Ctrl+Z**, **Ctrl+Y** or **Ctrl+Shift+Z**, **Ctrl+D** | Undo, redo, duplicate the selected part |

Workshop shortcuts are ignored while editing a text input. Electrical Designer also uses **Ctrl+Z** for undo and **Ctrl+Y** or **Ctrl+Shift+Z** for redo. [Preset order](../../src/features/workshop/WorkshopPage.tsx#L75) · [View and history keys](../../src/features/workshop/WorkshopPage.tsx#L261) · [Part keys](../../src/features/workshop/WorkshopPage.tsx#L688) · [Electrical keys](../../src/features/electrical/ElectricalPage.tsx#L117)

Letter and digit shortcuts, here and in a flight, can be turned off in **Settings › Keyboard**, for example when using speech input. The stick keys stay on. Ctrl shortcuts, **Esc**, **Delete**, the arrow keys and **Page Up**/**Page Down** keep working.

## Flight Simulator

| Key | Action |
| --- | --- |
| **W/S**, **A/D** | Throttle up and down, yaw left and right |
| **↑/↓**, **←/→** | Forward and back, left and right |
| **Space** | Pause or resume |
| **Esc** | Menu |
| **F** | Show or hide the flight data |
| **C** | Next camera: follow, onboard (if the drone has a camera part), free |
| **T**, **L**, **H** | Take off, land, return to the start and land (PX4 modes only) |

The stick keys need the focus on the flight view, which it has when the flight starts. Release them to centre. Losing the focus clears them. With an autopilot, your ground station flies: the stick keys, **Space**, **T**, **L** and **H** do nothing. **Ctrl+R** is off during a flight, because it would end it. [Flight keys](../../src/features/flight/use-game-mode.ts)

## Telemetry and menu

On a focused graph, **←/→** moves between samples. Where the graph supports zoom, press **Enter** at each end of the range. **Esc** clears the cursor and range anchor. Press **Alt** to show the Windows menu. [Graph keys](../../src/features/telemetry/TelemetryGraph.tsx#L318) · [Menu](../../electron/main/index.ts#L157)
