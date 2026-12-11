/**
 * Outlines of the carbon frame, in metres, for extrusion. Pure (three.js Shape
 * only), so the outlines can be tested without WebGL.
 *
 * Centre plate: a square of `plateSize` with chamfered corners, two battery-strap
 * slots, four lightening holes and — when the plate is large enough — the common
 * 30.5 × 30.5 mm flight-controller bolt pattern.
 *
 * Arm (local x from the frame centre towards the motor): starts under the plate,
 * tapers from 1.35 × to 1 × the arm width, has lightening slots, and ends in a
 * round motor pad centred on the motor axis (`motorRadius`, radius 1.05 × arm
 * width) with a shaft clearance hole and four motor bolt holes. These are visual
 * details of a typical frame, not measurements of any product; the frame's stated
 * parameters (diagonal, arm width/thickness, plate size) are unchanged.
 *
 * Sandwich frame (`plateThickness` set): two plates (`sandwichPlateShape`) clamp the
 * arms between them, so each arm starts at `clampRoot` and runs under the plates whole.
 * Its pad then carries the MN3110 pattern (six M3 holes) turned into the arm's axes
 * (`padHoles`), plus the positions of the clamp screws and corner spacers.
 */
import { Path, Shape } from 'three'

const circle = (x: number, y: number, r: number) => {
  const p = new Path()
  p.absarc(x, y, r, 0, Math.PI * 2, false)
  return p
}

/** A rounded slot (stadium) along x or y. */
function slot(cx: number, cy: number, length: number, width: number, alongX: boolean) {
  const r = width / 2
  const h = Math.max(0, length / 2 - r)
  const p = new Path()
  if (alongX) {
    p.moveTo(cx - h, cy - r)
    p.lineTo(cx + h, cy - r)
    p.absarc(cx + h, cy, r, -Math.PI / 2, Math.PI / 2, false)
    p.lineTo(cx - h, cy + r)
    p.absarc(cx - h, cy, r, Math.PI / 2, (3 * Math.PI) / 2, false)
  } else {
    p.moveTo(cx + r, cy - h)
    p.lineTo(cx + r, cy + h)
    p.absarc(cx, cy + h, r, 0, Math.PI, false)
    p.lineTo(cx - r, cy - h)
    p.absarc(cx, cy - h, r, Math.PI, Math.PI * 2, false)
  }
  return p
}

/** The eight corners of the chamfered centre plate, counter-clockwise. */
export function plateCorners(size: number): [number, number][] {
  const h = size / 2
  const k = size * 0.2 // chamfer
  return [
    [-h + k, -h],
    [h - k, -h],
    [h, -h + k],
    [h, h - k],
    [h - k, h],
    [-h + k, h],
    [-h, h - k],
    [-h, -h + k],
  ]
}

/** Distance from the plate centre to its outline along a direction in the plate's plane (angle from +X, radians). */
export function plateReach(size: number, angle: number): number {
  const dx = Math.cos(angle)
  const dy = Math.sin(angle)
  const corners = plateCorners(size)
  let best = 0
  corners.forEach(([ax, ay], i) => {
    const [bx, by] = corners[(i + 1) % corners.length]!
    const ex = bx - ax
    const ey = by - ay
    const det = dx * -ey - dy * -ex
    if (Math.abs(det) < 1e-12) return
    // Solve t (dx, dy) = (ax, ay) + u (ex, ey) for the ray parameter t and the edge parameter u.
    const t = (ax * -ey - ay * -ex) / det
    const u = (dx * ay - dy * ax) / det
    if (t > 0 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.max(best, t)
  })
  return best
}

export function plateShape(size: number): Shape {
  const s = new Shape()
  plateCorners(size).forEach(([x, y], i) => (i === 0 ? s.moveTo(x, y) : s.lineTo(x, y)))
  s.closePath()
  // Battery-strap slots either side of the centre.
  s.holes.push(slot(0, size * 0.3, size * 0.42, size * 0.07, true), slot(0, -size * 0.3, size * 0.42, size * 0.07, true))
  // Lightening holes on the diagonals.
  for (const [x, y] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) s.holes.push(circle(x * size * 0.25, y * size * 0.1, size * 0.045))
  // Flight-controller stack pattern, when it fits between the slots.
  if (size >= 0.07) for (const [x, y] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) s.holes.push(circle(x * 0.01525, y * 0.01525, 0.0016))
  return s
}

/**
 * Where a clamped arm starts: well inside the plate, but never so close to the centre
 * that neighbouring arms overlap each other between the plates.
 */
export function clampRoot(plateSize: number, armWidth: number, arms: number): number {
  return Math.min(0.44 * plateSize, Math.max(0.3 * plateSize, (1.35 * armWidth) / 2 / Math.tan(Math.PI / arms)))
}

/**
 * Plate of a sandwich frame: the chamfered outline with two strap slots, four
 * lightening holes and the 30.5 × 30.5 mm pattern. The slots and holes stay within
 * 0.3 size of the centre along every arm's side, so no arm blocks them on any layout.
 */
export function sandwichPlateShape(size: number): Shape {
  const s = new Shape()
  plateCorners(size).forEach(([x, y], i) => (i === 0 ? s.moveTo(x, y) : s.lineTo(x, y)))
  s.closePath()
  s.holes.push(slot(0, size * 0.21, size * 0.36, size * 0.06, true), slot(0, -size * 0.21, size * 0.36, size * 0.06, true))
  for (const [x, y] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) s.holes.push(circle(x * size * 0.22, y * size * 0.08, size * 0.045))
  if (size >= 0.1) for (const [x, y] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) s.holes.push(circle(x * 0.01525, y * 0.01525, 0.0016))
  return s
}

/**
 * Holes of a motor pad relative to the motor axis, in the arm's axes; the shaft
 * clearance hole is first. `angle` null (flat frame): four bolt holes on the diagonals.
 * With the arm's angle from +X and a pad radius of 1.05 × width in [15.5, 30] mm: the
 * six M3 holes of the MN3110 (16, 25 and 19 mm apart), which lie in body axes, so they
 * are turned by -angle into the arm's axes. Any other pad: the four diagonal holes.
 */
export function padHoles(width: number, angle: number | null): { x: number; y: number; r: number }[] {
  const holes = [{ x: 0, y: 0, r: width * 0.18 }]
  const pr = 1.05 * width
  if (angle !== null && pr >= 0.0155 && pr <= 0.03) {
    const c = Math.cos(angle)
    const sn = Math.sin(angle)
    for (const [bx, by] of [[0.008, 0], [-0.008, 0], [0.0125, 0], [-0.0125, 0], [0, 0.0095], [0, -0.0095]] as const) {
      holes.push({ x: bx * c + by * sn, y: -bx * sn + by * c, r: 0.0016 })
    }
    return holes
  }
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2
    holes.push({ x: Math.cos(a) * width * 0.48, y: Math.sin(a) * width * 0.48, r: Math.max(width * 0.055, 0.0008) })
  }
  return holes
}

/** Distances along an arm's centre line of its two clamp screws, between the root and the plate edge. */
export function clampScrews(plateSize: number, root: number): [number, number] {
  const span = 0.5 * plateSize - root
  return [root + span * 0.25, root + span * 0.75]
}

/**
 * Spacer posts between neighbouring arms, [x, y] at 0.42 plateSize from the centre
 * midway between each pair; left out where the gap between the arms is too narrow.
 */
export function spacers(angles: readonly number[], plateSize: number, armWidth: number): [number, number][] {
  const sorted = [...angles].sort((a, b) => a - b)
  const out: [number, number][] = []
  const d = 0.42 * plateSize
  sorted.forEach((a, i) => {
    const next = i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + Math.PI * 2
    const half = (next - a) / 2
    if (d * Math.sin(half) < (1.35 * armWidth) / 2 + 0.003) return
    out.push([Math.cos(a + half) * d, Math.sin(a + half) * d])
  })
  return out
}

export interface ArmOutline {
  shape: Shape
  /** Where the arm starts under the plate, and the motor pad radius (for hardware placement). */
  root: number
  padRadius: number
  rootWidth: number
}

export function armShape(motorRadius: number, width: number, plateSize: number, clamp?: { root: number; angle: number }): ArmOutline {
  const root = clamp ? clamp.root : plateSize * 0.3
  const wr = width * 1.35
  const wt = width
  const pr = width * 1.05
  const cx = Math.sqrt(pr * pr - (wt / 2) ** 2)
  const s = new Shape()
  s.moveTo(root, -wr / 2)
  s.lineTo(motorRadius - cx, -wt / 2)
  s.absarc(motorRadius, 0, pr, Math.atan2(-wt / 2, -cx), Math.atan2(wt / 2, -cx), false)
  s.lineTo(root, wr / 2)
  s.closePath()
  // Lightening slots between the plate edge and the pad.
  const from = plateSize * 0.6
  const to = motorRadius - pr * 1.7
  const pitch = width * 1.9
  const n = Math.max(0, Math.floor((to - from) / pitch))
  for (let i = 0; i < n; i++) s.holes.push(slot(from + (i + 0.5) * ((to - from) / n), 0, width * 1.1, width * 0.36, true))
  // Motor pad: shaft clearance, then the bolt holes (four on the diagonals, or the MN3110 six when clamped).
  for (const h of padHoles(width, clamp ? clamp.angle : null)) s.holes.push(circle(motorRadius + h.x, h.y, h.r))
  return { shape: s, root, padRadius: pr, rootWidth: wr }
}
