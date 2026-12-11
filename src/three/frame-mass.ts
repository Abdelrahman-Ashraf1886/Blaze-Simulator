/**
 * Exact 2D section properties (area, centroid, centroidal second moments) of the
 * drawn carbon frame outlines (src/three/frame-shapes.ts). Pure (no React or WebGL).
 *
 * Outlines are sampled with `extractPoints(24)` — the same curve subdivision used by
 * the rendered extrusion — and integrated by Green's theorem. A flat frame has each arm
 * share the plate's height, so only the part of an arm outside the plate's chamfered
 * corners is counted; plate holes that an arm passes under stay empty. A frame with
 * `plateThickness` has two plates (one section, used for both) clamping the whole
 * arms, so each arm is its entire outline from its clamp root, unclipped.
 */
import type { Shape } from 'three'
import type { FrameParams } from '../../electron/ipc/contract'
import type { FrameGeometry } from './frame-geometry'
import { armShape, clampRoot, plateCorners, plateShape, sandwichPlateShape } from './frame-shapes'

export interface Section {
  area: number
  cx: number
  cy: number
  /** Mean of (x − cx)² over the area. */
  xx: number
  /** Mean of (y − cy)² over the area. */
  yy: number
  /** Mean of (x − cx)(y − cy) over the area. */
  xy: number
}

type Pt = readonly [number, number]

interface Extracted {
  shape: Pt[]
  holes: Pt[][]
}

/** Raw integrals ∫ 1, ∫ x, ∫ y, ∫ x², ∫ y², ∫ xy dA about the origin. */
interface RawMoments {
  a: number
  x: number
  y: number
  xx: number
  yy: number
  xy: number
}

const ZERO_RAW: RawMoments = { a: 0, x: 0, y: 0, xx: 0, yy: 0, xy: 0 }

const CURVE_DIVISIONS = 24

function extract(shape: Shape): Extracted {
  const { shape: outer, holes } = shape.extractPoints(CURVE_DIVISIONS)
  return {
    shape: outer.map((p) => [p.x, p.y] as const),
    holes: holes.map((h) => h.map((p) => [p.x, p.y] as const)),
  }
}

/** Exact area, first and second moments about the origin (winding-independent). */
function polyMoments(pts: readonly Pt[]): RawMoments {
  const n = pts.length
  if (n < 3) return ZERO_RAW
  let a = 0
  let x = 0
  let y = 0
  let xx = 0
  let yy = 0
  let xy = 0
  for (let i = 0; i < n; i++) {
    const [x0, y0] = pts[i]!
    const [x1, y1] = pts[(i + 1) % n]!
    const c = x0 * y1 - x1 * y0
    a += c
    x += c * (x0 + x1)
    y += c * (y0 + y1)
    xx += c * (x0 * x0 + x0 * x1 + x1 * x1)
    yy += c * (y0 * y0 + y0 * y1 + y1 * y1)
    xy += c * (2 * x0 * y0 + x0 * y1 + x1 * y0 + 2 * x1 * y1)
  }
  if (a === 0) return ZERO_RAW
  const s = a < 0 ? -1 : 1
  return {
    a: (s * a) / 2,
    x: (s * x) / 6,
    y: (s * y) / 6,
    xx: (s * xx) / 12,
    yy: (s * yy) / 12,
    xy: (s * xy) / 24,
  }
}

const subRaw = (a: RawMoments, b: RawMoments): RawMoments => ({
  a: a.a - b.a,
  x: a.x - b.x,
  y: a.y - b.y,
  xx: a.xx - b.xx,
  yy: a.yy - b.yy,
  xy: a.xy - b.xy,
})

function extractedMoments(e: Extracted): RawMoments {
  let m = polyMoments(e.shape)
  for (const h of e.holes) m = subRaw(m, polyMoments(h))
  return m
}

const side = (a: Pt, b: Pt, p: Pt) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])

const intersect = (a: Pt, b: Pt, da: number, db: number): Pt => {
  const t = da / (da - db)
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
}

/** Sutherland-Hodgman clip of `subject` against a counter-clockwise convex `clip` polygon. */
function clipPolygon(subject: readonly Pt[], clip: readonly Pt[]): Pt[] {
  let pts = subject
  if (pts.length < 3) return []
  for (let i = 0; i < clip.length; i++) {
    const a = clip[i]!
    const b = clip[(i + 1) % clip.length]!
    const out: Pt[] = []
    let prev = pts[pts.length - 1]!
    let dPrev = side(a, b, prev)
    for (const curr of pts) {
      const dCurr = side(a, b, curr)
      if (dCurr >= 0) {
        if (dPrev < 0) out.push(intersect(prev, curr, dPrev, dCurr))
        out.push(curr)
      } else if (dPrev >= 0) {
        out.push(intersect(prev, curr, dPrev, dCurr))
      }
      prev = curr
      dPrev = dCurr
    }
    pts = out
    if (pts.length < 3) return []
  }
  return pts as Pt[]
}

function toSection(m: RawMoments): Section | null {
  if (!Number.isFinite(m.a) || m.a <= 0) return null
  const cx = m.x / m.a
  const cy = m.y / m.a
  const xx = m.xx / m.a - cx * cx
  const yy = m.yy / m.a - cy * cy
  const xy = m.xy / m.a - cx * cy
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(xx) || !Number.isFinite(yy) || !Number.isFinite(xy)) return null
  return { area: m.a, cx, cy, xx, yy, xy }
}

/**
 * 2D section properties of the plate (in frame axes) and each arm outside the plate
 * (in its own axes, x from the frame centre along the arm; the whole arm for a sandwich frame). Returns null when the
 * arm has no straight part or any section has non-positive or non-finite area.
 */
export function frameSections(geo: FrameGeometry, params: FrameParams): { plate: Section; arms: Section[] } | null {
  const motorRadius = params.motorDiagonal / 2
  const w = params.armWidth
  const s = params.plateSize
  if (!(motorRadius > 0) || !(w > 0) || !(s > 0)) return null
  const padOffset = Math.sqrt((1.05 * w) ** 2 - (w / 2) ** 2)
  const sandwich = (params.plateThickness ?? 0) > 0
  const root = sandwich ? clampRoot(s, w, geo.arms.length) : 0.3 * s
  if (!(motorRadius - padOffset > root)) return null

  if (sandwich) {
    const plate = toSection(extractedMoments(extract(sandwichPlateShape(s))))
    if (!plate) return null
    const arms: Section[] = []
    for (const arm of geo.arms) {
      const sec = toSection(extractedMoments(extract(armShape(motorRadius, w, s, { root, angle: arm.angle }).shape)))
      if (!sec) return null
      arms.push(sec)
    }
    return { plate, arms }
  }

  const plate = toSection(extractedMoments(extract(plateShape(s))))
  if (!plate) return null

  const corners = plateCorners(s)
  const armOutline = extract(armShape(motorRadius, w, s).shape)
  const fullArm = extractedMoments(armOutline)
  const arms: Section[] = []
  for (const arm of geo.arms) {
    const c = Math.cos(arm.angle)
    const sn = Math.sin(arm.angle)
    // Rotate plate corners into the arm's local axes by -arm.angle.
    const plateInArm: Pt[] = corners.map(([x, y]) => [x * c + y * sn, -x * sn + y * c])
    const clipped: Extracted = {
      shape: clipPolygon(armOutline.shape, plateInArm),
      holes: armOutline.holes.map((h) => clipPolygon(h, plateInArm)),
    }
    const sec = toSection(subRaw(fullArm, extractedMoments(clipped)))
    if (!sec) return null
    arms.push(sec)
  }
  return { plate, arms }
}
