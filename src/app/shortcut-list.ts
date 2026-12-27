export type Keys = readonly (readonly [action: string, key: string])[]

export const FLIGHT_KEYS: Keys = [
  ['Throttle and yaw', 'W S, A D'], ['Pitch and roll', 'Arrows'], ['Pause or resume', 'Space'], ['Menu', 'Esc'], ['Flight data', 'F'],
  ['Next camera', 'C'], ['Take off', 'T'], ['Land', 'L'], ['Return and land', 'H'],
]

export const WORKSHOP_KEYS: Keys = [
  ['Orbit', 'Left drag'],
  ['Pan', 'Right drag'],
  ['Zoom', 'Wheel'],
  ['Views', '1 – 4'],
  ['Fit', 'F'],
  ['Projection', 'P'],
  ['Grid', 'G'],
  ['Exploded view', 'X'],
  ['Measure', 'M'],
  ['Centre of mass', 'C'],
  ['Collision shapes', 'B'],
  ['Drag notes (ML model)', 'D'],
  ['Move / Rotate / Resize', 'W / E / R'],
  ['Snap', 'S'],
  ['Delete part', 'Delete / Backspace'],
  ['Nudge X / Y', 'Arrows'],
  ['Nudge Z', 'Page Up / Down'],
  ['Undo / Redo', 'Ctrl+Z / Ctrl+Y'],
  ['Duplicate part', 'Ctrl+D'],
  ['Clear selection', 'Esc'],
]
