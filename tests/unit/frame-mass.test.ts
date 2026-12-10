/**
 * Frame mass distribution from the drawn 2D outlines (src/three/frame-mass.ts)
 * through massBodies and massProperties.
 *
 * The reference plate masses and moments of inertia in the table below come from
 * a separate 0.1 mm grid integration of the same plate and arm outlines.
 */
import { describe, expect, it } from 'vitest'
import type { AssemblyDocument, FrameParams, FrameType } from '../../electron/ipc/contract'
import { massProperties } from '../../src/domain/mass'
import { frameBoxes, massBodies } from '../../src/features/workshop/mass-input'
import { buildFrame } from '../../src/three/frame-geometry'
import { frameSections } from '../../src/three/frame-mass'
import { armShape } from '../../src/three/frame-shapes'

const close = (a: number, b: number, tol = 1e-12) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol)
const relClose = (a: number, b: number, rel = 0.002) => expect(Math.abs(a - b) / Math.abs(b)).toBeLessThanOrEqual(rel)

const docFor = (frame: FrameParams, massKg: number): AssemblyDocument => ({
  frame,
  frameMass: { valueKg: massKg, source: 'user' },
  motors: {},
  parts: [],
})

const REFERENCES: {
  layout: FrameType
  frame: FrameParams
  massKg: number
  plateKg: number
  ixx: number
  iyy: number
  izz: number
}[] = [
  {
    layout: 'quad-x',
    frame: { motorDiagonal: 0.45, armWidth: 0.02, armThickness: 0.004, plateSize: 0.1 },
    massKg: 0.3,
    plateKg: 0.09803,
    ixx: 2.941211e-3,
    iyy: 2.944745e-3,
    izz: 5.885157e-3,
  },
  {
    layout: 'hex-x',
    frame: { motorDiagonal: 0.55, armWidth: 0.02, armThickness: 0.004, plateSize: 0.15 },
    massKg: 0.4,
    plateKg: 0.15677,
    ixx: 5.419567e-3,
    iyy: 5.407886e-3,
    izz: 1.082639e-2,
  },
  {
    layout: 'octo-x',
    frame: { motorDiagonal: 0.8, armWidth: 0.022, armThickness: 0.005, plateSize: 0.2 },
    massKg: 0.8,
    plateKg: 0.28559,
    ixx: 2.226882e-2,
    iyy: 2.230991e-2,
    izz: 4.45754e-2,
  },
]

describe('frame mass from drawn outlines', () => {
  for (const ref of REFERENCES) {
    it(`${ref.layout} matches the 0.1 mm grid reference within 0.2 % and centres on [0, 0, t/2]`, () => {
      const geo = buildFrame(ref.layout, ref.frame)
      const mp = massProperties(massBodies(docFor(ref.frame, ref.massKg), geo, {}))
      close(mp.totalMassKg, ref.massKg, 1e-12)
      close(mp.com![0], 0, 1e-12)
      close(mp.com![1], 0, 1e-12)
      close(mp.com![2], ref.frame.armThickness / 2, 1e-12)

      const plate = mp.parts.find((p) => p.partId === 'frame:plate')!
      relClose(plate.massKg, ref.plateKg, 0.002)
      relClose(mp.inertia![0], ref.ixx, 0.002)
      relClose(mp.inertia![1], ref.iyy, 0.002)
      relClose(mp.inertia![2], ref.izz, 0.002)
    })
  }

  it('quad 0.45 arm centroid is 0.158 m from the centre', () => {
    const ref = REFERENCES[0]!
    const geo = buildFrame(ref.layout, ref.frame)
    const sections = frameSections(geo, ref.frame)
    expect(sections).not.toBeNull()
    for (const arm of sections!.arms) relClose(Math.hypot(arm.cx, arm.cy), 0.158, 0.002)
  })

  it('the arm outline shaft hole is centred on motorDiagonal / 2', () => {
    const { motorDiagonal, armWidth, plateSize } = REFERENCES[0]!.frame
    const { holes } = armShape(motorDiagonal / 2, armWidth, plateSize).shape.extractPoints(24)
    // Shaft clearance hole is pushed right before the four motor bolt holes.
    const shaft = holes[holes.length - 5]!
    const closed = shaft.length > 1 && Math.hypot(shaft[0]!.x - shaft[shaft.length - 1]!.x, shaft[0]!.y - shaft[shaft.length - 1]!.y) < 1e-12
    const pts = closed ? shaft.slice(0, -1) : shaft
    const meanX = pts.reduce((s, p) => s + p.x, 0) / pts.length
    const meanY = pts.reduce((s, p) => s + p.y, 0) / pts.length
    close(meanX, motorDiagonal / 2, 1e-9)
    close(meanY, 0, 1e-9)
  })

  it('an arm with no straight part returns null, and massBodies falls back without an override', () => {
    const frame: FrameParams = { motorDiagonal: 0.1, armWidth: 0.06, armThickness: 0.004, plateSize: 0.05 }
    const geo = buildFrame('quad-x', frame)
    expect(frameSections(geo, frame)).toBeNull()
    const bodies = massBodies(docFor(frame, 0.3), geo, {})
    expect(bodies.length).toBeGreaterThan(0)
    for (const b of bodies) expect(b.override).toBeUndefined()
  })

  it('frame body collision shapes and positions match frameBoxes', () => {
    const ref = REFERENCES[0]!
    const geo = buildFrame(ref.layout, ref.frame)
    const boxes = frameBoxes(geo, ref.frame.plateSize, ref.frame.armWidth, ref.frame.armThickness)
    const bodies = massBodies(docFor(ref.frame, ref.massKg), geo, {})
    expect(bodies).toHaveLength(boxes.length)
    bodies.forEach((b, i) => {
      const box = boxes[i]!
      expect(b.id).toBe(box.id)
      expect(b.position).toEqual(box.center)
      expect(b.shape).toEqual({ type: 'box', halfExtents: box.size.map((v) => v / 2) })
    })
  })
})
