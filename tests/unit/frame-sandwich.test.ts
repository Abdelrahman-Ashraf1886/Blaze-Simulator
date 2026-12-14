/**
 * The two-plate frame: plates clamping the arms (src/three/frame-shapes.ts, frame-mass.ts,
 * mass-input.ts). The frames are literals, so the tests do not move with the presets.
 */
import { describe, expect, it } from 'vitest'
import type { AssemblyDocument, FrameParams, FrameType } from '../../electron/ipc/contract'
import { frameParamsSchema } from '../../electron/ipc/schemas'
import { massProperties } from '../../src/domain/mass'
import { addPart, halfHeight } from '../../src/features/workshop/assembly-ops'
import { frameBodyName, frameBoxes, massBodies } from '../../src/features/workshop/mass-input'
import { placeClear, supportOf } from '../../src/features/workshop/placement'
import { buildFrame } from '../../src/three/frame-geometry'
import { frameSections } from '../../src/three/frame-mass'
import { armShape, clampRoot, padHoles, sandwichPlateShape } from '../../src/three/frame-shapes'

const TP = 0.002
type Pt = readonly [number, number]

const PRESET_FRAMES: { name: string; frame: FrameParams }[] = [
  { name: 'survey', frame: { motorDiagonal: 0.55, armWidth: 0.02, armThickness: 0.004, plateSize: 0.12, plateThickness: TP } },
  { name: 'endurance', frame: { motorDiagonal: 0.65, armWidth: 0.022, armThickness: 0.005, plateSize: 0.14, plateThickness: TP } },
  { name: 'light', frame: { motorDiagonal: 0.55, armWidth: 0.018, armThickness: 0.004, plateSize: 0.11, plateThickness: TP } },
]
const STARTING: { type: FrameType; frame: FrameParams }[] = [
  { type: 'quad-x', frame: { motorDiagonal: 0.45, armWidth: 0.02, armThickness: 0.004, plateSize: 0.12, plateThickness: TP } },
  { type: 'hex-x', frame: { motorDiagonal: 0.55, armWidth: 0.02, armThickness: 0.004, plateSize: 0.15, plateThickness: TP } },
  { type: 'octo-x', frame: { motorDiagonal: 0.8, armWidth: 0.022, armThickness: 0.005, plateSize: 0.2, plateThickness: TP } },
]

const docFor = (frame: FrameParams, massKg: number | null): AssemblyDocument => ({
  frame,
  frameMass: massKg === null ? undefined : { valueKg: massKg, source: 'user' },
  motors: {},
  parts: [],
})

const outline = (shape: ReturnType<typeof armShape>['shape']): Pt[] => shape.extractPoints(24).shape.map((p) => [p.x, p.y] as const)

function inside(pts: readonly Pt[], x: number, y: number) {
  let c = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]!
    const [xj, yj] = pts[j]!
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
const segmentsCross = (a: Pt, b: Pt, c: Pt, d: Pt) => cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0

/** Arm outlines in body axes. */
function armOutlines(type: FrameType, frame: FrameParams) {
  const geo = buildFrame(type, frame)
  const root = clampRoot(frame.plateSize, frame.armWidth, geo.arms.length)
  return geo.arms.map((arm) => {
    const local = outline(armShape(frame.motorDiagonal / 2, frame.armWidth, frame.plateSize, { root, angle: arm.angle }).shape)
    const c = Math.cos(arm.angle)
    const s = Math.sin(arm.angle)
    return { angle: arm.angle, local, body: local.map(([x, y]) => [x * c - y * s, x * s + y * c] as const) }
  })
}

describe('sandwich frame outlines', () => {
  it.each(STARTING)('$type: no strap slot or hole of the plate lies under an arm', ({ type, frame }) => {
    const { holes } = sandwichPlateShape(frame.plateSize).extractPoints(24)
    expect(holes.length).toBeGreaterThanOrEqual(6)
    for (const arm of armOutlines(type, frame)) {
      const c = Math.cos(arm.angle)
      const s = Math.sin(arm.angle)
      for (const hole of holes) for (const p of hole) expect(inside(arm.local, p.x * c + p.y * s, -p.x * s + p.y * c)).toBe(false)
    }
  })

  it.each(STARTING)('$type: neighbouring arms do not cross each other', ({ type, frame }) => {
    const arms = armOutlines(type, frame).sort((a, b) => a.angle - b.angle)
    arms.forEach((a, i) => {
      const b = arms[(i + 1) % arms.length]!
      for (let k = 0; k < a.body.length; k++) {
        const p = a.body[k]!
        const q = a.body[(k + 1) % a.body.length]!
        expect(inside(b.body, p[0], p[1])).toBe(false)
        for (let m = 0; m < b.body.length; m++) expect(segmentsCross(p, q, b.body[m]!, b.body[(m + 1) % b.body.length]!)).toBe(false)
      }
    })
  })

  it('pad holes turned back to body axes are the MN3110 pattern, inside the pad, for every motor of every preset', () => {
    const expected: Pt[] = [[0.008, 0], [-0.008, 0], [0.0125, 0], [-0.0125, 0], [0, 0.0095], [0, -0.0095]]
    for (const { frame } of PRESET_FRAMES) {
      const geo = buildFrame('quad-x', frame)
      const r = frame.motorDiagonal / 2
      const root = clampRoot(frame.plateSize, frame.armWidth, geo.arms.length)
      for (const arm of geo.arms) {
        const { holes } = armShape(r, frame.armWidth, frame.plateSize, { root, angle: arm.angle }).shape.extractPoints(24)
        const centres = holes.slice(-7).map((h) => {
          const first = h[0]!
          const last = h[h.length - 1]!
          const pts = Math.hypot(first.x - last.x, first.y - last.y) < 1e-12 ? h.slice(0, -1) : h
          return [pts.reduce((s, p) => s + p.x, 0) / pts.length - r, pts.reduce((s, p) => s + p.y, 0) / pts.length] as const
        })
        expect(Math.hypot(centres[0]![0], centres[0]![1])).toBeLessThan(1e-9) // shaft hole first
        const c = Math.cos(arm.angle)
        const s = Math.sin(arm.angle)
        const body = centres.slice(1).map(([x, y]) => [x * c - y * s, x * s + y * c] as const)
        for (const e of expected) expect(body.some(([x, y]) => Math.hypot(x - e[0], y - e[1]) < 1e-9)).toBe(true)
        for (const h of padHoles(frame.armWidth, arm.angle)) expect(Math.hypot(h.x, h.y) + h.r).toBeLessThan(1.05 * frame.armWidth)
      }
    }
  })

  it('a flat arm keeps the four diagonal bolt holes', () => {
    const holes = padHoles(0.02, null)
    expect(holes).toHaveLength(5)
    expect(holes[0]).toEqual({ x: 0, y: 0, r: 0.02 * 0.18 })
    expect(padHoles(0.02, 0.3)).toHaveLength(7)
    expect(padHoles(0.005, 0.3)).toHaveLength(5) // pad too small for the MN3110 pattern
  })
})

describe('sandwich frame mass', () => {
  const all = [...PRESET_FRAMES.map(({ frame }) => ({ type: 'quad-x' as FrameType, frame })), ...STARTING]
  const t = (frame: FrameParams) => frame.armThickness

  it.each(all.map((a, i) => ({ ...a, i })))('frame $i keeps its mass, centres on [0, 0, t/2] and has two equal plates', ({ type, frame }) => {
    const geo = buildFrame(type, frame)
    const bodies = massBodies(docFor(frame, 0.4), geo, {})
    const mp = massProperties(bodies)
    expect(Math.abs(mp.totalMassKg - 0.4)).toBeLessThanOrEqual(1e-12)
    expect(Math.abs(mp.com![0])).toBeLessThanOrEqual(1e-12)
    expect(Math.abs(mp.com![1])).toBeLessThanOrEqual(1e-12)
    expect(Math.abs(mp.com![2] - t(frame) / 2)).toBeLessThanOrEqual(1e-12)
    const top = bodies.find((b) => b.id === 'frame:plate-top')!
    const bottom = bodies.find((b) => b.id === 'frame:plate-bottom')!
    expect(top.massKg).toBe(bottom.massKg)
  })

  it.each(all.map((a, i) => ({ ...a, i })))('frame $i: plate and arm masses are in the ratio of area x thickness', ({ type, frame }) => {
    const geo = buildFrame(type, frame)
    const sections = frameSections(geo, frame)!
    expect(sections).not.toBeNull()
    const bodies = massBodies(docFor(frame, 0.4), geo, {})
    const plate = bodies.find((b) => b.id === 'frame:plate-top')!.massKg!
    geo.arms.forEach((_, i) => {
      const arm = bodies.find((b) => b.id === `frame:arm-${i + 1}`)!.massKg!
      const want = (sections.plate.area * frame.plateThickness!) / (sections.arms[i]!.area * t(frame))
      expect(Math.abs(plate / arm / want - 1)).toBeLessThan(1e-12)
    })
  })

  it('a frame without plateThickness keeps the old body ids and names', () => {
    const frame: FrameParams = { motorDiagonal: 0.45, armWidth: 0.02, armThickness: 0.004, plateSize: 0.12 }
    const bodies = massBodies(docFor(frame, 0.3), buildFrame('quad-x', frame), {})
    expect(bodies.map((b) => [b.id, b.name])).toEqual([
      ['frame:plate', 'Frame plate'],
      ['frame:arm-1', 'Frame arm 1'],
      ['frame:arm-2', 'Frame arm 2'],
      ['frame:arm-3', 'Frame arm 3'],
      ['frame:arm-4', 'Frame arm 4'],
    ])
    const sandwich = massBodies(docFor({ ...frame, plateThickness: TP }, 0.3), buildFrame('quad-x', { ...frame, plateThickness: TP }), {})
    expect(sandwich.slice(0, 3).map((b) => [b.id, b.name])).toEqual([
      ['frame:plate-top', 'Frame top plate'],
      ['frame:plate-bottom', 'Frame bottom plate'],
      ['frame:arm-1', 'Frame arm 1'],
    ])
    expect(frameBodyName('frame:other')).toBe('frame:other')
  })
})

describe('sandwich frame boxes and placement', () => {
  it.each(STARTING)('$type: the boxes touch but do not overlap', ({ type, frame }) => {
    const geo = buildFrame(type, frame)
    const t = frame.armThickness
    const boxes = frameBoxes(geo, frame.plateSize, frame.armWidth, t, TP)
    expect(boxes).toHaveLength(geo.arms.length + 2)
    const z = (b: (typeof boxes)[number]) => [b.center[2] - b.size[2] / 2, b.center[2] + b.size[2] / 2] as const
    const [top, bottom, ...arms] = boxes
    expect(Math.abs(z(top!)[0] - t)).toBeLessThan(1e-12)
    expect(Math.abs(z(bottom!)[1])).toBeLessThan(1e-12)
    for (const a of arms) {
      expect(Math.abs(z(a)[0])).toBeLessThan(1e-12)
      expect(Math.abs(z(a)[1] - t)).toBeLessThan(1e-12)
    }
    // Arms share one height range: they must not overlap in plan (separating axis test on the rectangles).
    const corners = (b: (typeof boxes)[number]) => {
      const c = Math.cos(b.angle)
      const s = Math.sin(b.angle)
      return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i, j]) => {
        const x = (i * b.size[0]) / 2
        const y = (j * b.size[1]) / 2
        return [b.center[0] + x * c - y * s, b.center[1] + x * s + y * c] as const
      })
    }
    const gap = (p: Pt[], q: Pt[]) => {
      let best = -Infinity
      for (const poly of [p, q]) {
        for (let i = 0; i < 4; i++) {
          const a = poly[i]!
          const b = poly[(i + 1) % 4]!
          const n: Pt = [b[1] - a[1], a[0] - b[0]]
          const len = Math.hypot(n[0], n[1])
          const proj = (r: Pt[]) => r.map((v) => (v[0] * n[0] + v[1] * n[1]) / len)
          const [pa, qa] = [proj(p), proj(q)]
          best = Math.max(best, Math.max(Math.min(...pa) - Math.max(...qa), Math.min(...qa) - Math.max(...pa)))
        }
      }
      return best
    }
    for (let i = 0; i < arms.length; i++) {
      for (let j = i + 1; j < arms.length; j++) expect(gap(corners(arms[i]!) as Pt[], corners(arms[j]!) as Pt[])).toBeGreaterThanOrEqual(-1e-12)
    }
  })

  it('a part added with no target rests on the top plate', () => {
    const frame = STARTING[0]!.frame
    const geo = buildFrame('quad-x', frame)
    const top = frame.armThickness + TP
    const base = docFor(frame, null)
    const added = addPart(base, 'esc', { kind: 'none' }, top, 'e1')
    const sup = supportOf(added.doc, geo, added.part, {}, {})
    expect(sup.restZ).toBeCloseTo(top + halfHeight(added.part.shape), 12)
    const placed = placeClear(added.doc, geo, 'e1', {}, {})
    expect(placed.ok).toBe(true)
    if (placed.ok) expect(placed.doc.parts[0]!.position[2]).toBeCloseTo(top + halfHeight(added.part.shape), 12)
  })
})

describe('frame schema', () => {
  const flat = { motorDiagonal: 0.45, armWidth: 0.02, armThickness: 0.004, plateSize: 0.12 }
  it('accepts a frame without plateThickness and does not invent the key', () => {
    const r = frameParamsSchema.safeParse(flat)
    expect(r.success).toBe(true)
    if (r.success) expect('plateThickness' in r.data).toBe(false)
  })
  it('accepts a plate thickness in range and rejects 0 and 0.03', () => {
    expect(frameParamsSchema.safeParse({ ...flat, plateThickness: 0.002 }).success).toBe(true)
    expect(frameParamsSchema.safeParse({ ...flat, plateThickness: 0 }).success).toBe(false)
    expect(frameParamsSchema.safeParse({ ...flat, plateThickness: 0.03 }).success).toBe(false)
  })
})
