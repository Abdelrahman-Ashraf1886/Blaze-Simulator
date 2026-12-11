import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { FRAME_PART_ID, FRAME_TYPES, type AssemblyDocument, type FrameParams, type MotorMount } from '../../electron/ipc/contract'
import { addPart, attach, mountFrames, updatePart, worldMatrix } from '../../src/features/workshop/assembly-ops'
import { mountPoints, snapMount } from '../../src/features/workshop/inspection'
import { interferenceInput } from '../../src/features/workshop/interference-input'
import { massState } from '../../src/features/workshop/mass-input'
import { placeClear, supportOf } from '../../src/features/workshop/placement'
import { buildFrame } from '../../src/three/frame-geometry'

const frame: FrameParams = { motorDiagonal: 0.55, armWidth: 0.02, armThickness: 0.004, plateSize: 0.12 }
const layouts = FRAME_TYPES.flatMap((type, index) => [
  { type, style: 'flat', params: frame, armCount: 4 + 2 * index },
  { type, style: 'two-plate', params: { ...frame, plateThickness: 0.002 }, armCount: 4 + 2 * index },
])

describe('arm mounts', () => {
  it.each(layouts)('$type $style mounts are centred between the plate outline and the motor pads', ({ type, params, armCount }) => {
    const geo = buildFrame(type, params)
    const frames = mountFrames(geo)
    const padEdge = params.motorDiagonal / 2 - params.armWidth * 0.9
    expect(geo.armMounts).toHaveLength(armCount)
    geo.armMounts.forEach((arm, index) => {
      const motor = geo.motors[index]!
      const [dx, dy] = motor.armDirection
      // The chamfered square is bounded by |x|, |y| <= size/2 and |x| + |y| <= 0.8 size.
      const plateEdge = Math.min(params.plateSize / 2 / Math.max(Math.abs(dx), Math.abs(dy)), params.plateSize * 0.8 / (Math.abs(dx) + Math.abs(dy)))
      const distance = Math.hypot(...arm.position)
      expect(arm).toMatchObject({ id: `arm-${motor.number}`, name: `Arm ${motor.number} underside`, number: motor.number })
      expect(distance).toBeGreaterThan(plateEdge)
      expect(distance).toBeLessThan(padEdge)
      expect(arm.freeLength).toBeCloseTo(padEdge - 0.005 - plateEdge, 12)
      expect(distance).toBeCloseTo((plateEdge + padEdge - 0.005) / 2, 12)
      expect(arm.position[0]).toBeCloseTo(dx * distance, 12)
      expect(arm.position[1]).toBeCloseTo(dy * distance, 12)
      expect(arm.position[2]).toBe(0)

      const mount = frames.get(arm.id)!
      expect(mount.position).toEqual(arm.position)
      expect(new Vector3(1, 0, 0).applyQuaternion(mount.quaternion).distanceTo(new Vector3(dx, dy, 0))).toBeLessThan(1e-12)
      expect(new Vector3(0, 0, 1).applyQuaternion(mount.quaternion).distanceTo(new Vector3(0, 0, -1))).toBeLessThan(1e-12)
      expect(mountPoints(geo)).toContainEqual({ id: arm.id, label: arm.name, position: arm.position })
      expect(snapMount(geo, arm.position, 0, null)).toBe(arm.id)
    })
  })

  it.each(layouts)('$type $style holds a part against the underside and places its centre inside the arm rectangle', ({ type, params }) => {
    const geo = buildFrame(type, params)
    const arm = geo.armMounts[0]!
    const base: AssemblyDocument = { frame: params, motors: {}, parts: [] }
    const { doc, part } = addPart(base, 'custom', { kind: 'none' }, geo.plates[0]!.position[2], 'test-part')
    const h = 0.003
    const sized = updatePart(doc, part.id, { shape: { type: 'box', size: [0.018, 0.008, 2 * h] } })
    const attached = attach(sized, geo, part.id, { kind: 'mount', id: arm.id })
    const supported = attached.parts[0]!
    const matrix = worldMatrix(attached, geo, part.id)
    expect(new Vector3().setFromMatrixPosition(matrix).z + h).toBeCloseTo(0, 12)
    expect(new Vector3(0, 0, -h).applyMatrix4(matrix).distanceTo(new Vector3(...arm.position))).toBeLessThan(1e-12)
    expect(interferenceInput(attached, geo, {}, {}).attached).toContainEqual([part.id, FRAME_PART_ID])

    const support = supportOf(attached, geo, supported, {}, {})
    const hx = arm.freeLength / 2
    const hy = params.armWidth / 2
    expect(support).toMatchObject({ label: arm.name, fixed: false, restZ: h, half: [hx, hy] })
    expect(support.contains(hx, -hy)).toBe(true)
    expect(support.contains(hx + 0.001, 0)).toBe(false)
    expect(support.contains(0, -hy - 0.001)).toBe(false)
    const outside = updatePart(attached, part.id, { position: [hx + 0.02, -hy - 0.02, h] })
    const placed = placeClear(outside, geo, part.id, {}, {})
    if (!placed.ok) throw new Error(placed.reason)
    const [x, y, z] = placed.doc.parts[0]!.position
    expect(placed.moved).toBe(true)
    expect(Math.abs(x)).toBeLessThanOrEqual(hx)
    expect(Math.abs(y)).toBeLessThanOrEqual(hy)
    expect(z).toBe(h)
  })

  it.each(layouts)('$type $style keeps the other mount frames and frame mass when arm mounts are available', ({ type, params }) => {
    const motors: Record<string, MotorMount> = { 'motor-1': { spin: 'cw', tilt: 0.1 } }
    const geo = buildFrame(type, params, motors)
    const withoutArmMounts = { ...geo, armMounts: [] }
    const frames = mountFrames(geo)
    for (const [id, mount] of mountFrames(withoutArmMounts)) expect(frames.get(id)).toEqual(mount)

    const doc: AssemblyDocument = { frame: params, motors, parts: [], frameMass: { valueKg: 0.4, source: 'user' } }
    const { mp } = massState(doc, geo, {})
    expect(mp.totalMassKg).toBeCloseTo(0.4, 12)
    expect(mp).toEqual(massState(doc, withoutArmMounts, {}).mp)
  })
})
