import { describe, expect, it } from 'vitest'
import wing from '../../src/domain/alamein-registration.json'
import rows from '../../src/domain/alamein-colliders.json'
import { alameinLook, HIP_Z, pitch, STRIDE_M, walkerParts, walkerStep, type Part } from '../../src/domain/alamein-look'
import people from '../../unreal-renderer/campus_v9/people/people.json'
import { ALAMEIN_MOVERS } from '../../src/domain/movers'

const campus = alameinLook()
const parts = campus.flatMap(item => item.parts)
const triangles = { box: 12, column: 128, net: 12, wheel: 128, oval: 216 }

describe('Alamein procedural visuals', () => {
  it('keeps a single matching solid for every measured collider', () => {
    expect(campus.map(item => item.id)).toEqual(rows.map(row => row.id))
    campus.forEach(({ center, yaw, parts }, i) => {
      const row = i === wing.row ? { ...rows[i]!, center: wing.center, size: wing.size } : rows[i]!
      const bodies = parts.filter(p => p.role === 'body')
      expect(bodies).toHaveLength(1)
      const body = bodies[0]!
      expect(body.at).toEqual([0, 0, 0])
      expect(body.shape === 'column').toBe(row.type === 'cylinder')
      expect(body.size).toEqual(row.size ?? [2 * row.radius!, 2 * row.radius!, row.height])
      expect(yaw).toBe(row.yaw ?? 0)
      center.forEach((v, axis) => expect(v).toBeCloseTo(row.center[axis]!, 9))
    })
  })

  it('bounds every detail, allowing only wheels below coach bodies', () => {
    for (const { id, center, parts, kind } of campus) {
      const size = parts[0]!.size
      for (const p of parts) {
        p.size.forEach((length, axis) => {
          const extent = size[axis]! / 2 + 0.030001
          const lo = p.at[axis]! - length / 2
          const hi = p.at[axis]! + length / 2
          const wheel = axis === 2 && kind === 'vehicle' && p.role === 'wheel'
          if (length <= 0 || hi > extent || lo < (wheel ? -center[2] - 1e-6 : -extent)) {
            throw new Error(id + JSON.stringify(p))
          }
        })
      }
    }
  })

  it('keeps five glazed upper floors facing launch and on the sides, with bare worksites', () => {
    for (const n of [335, 337, 340]) {
      const windows = campus.find(c => c.id === 'alm-B1-' + n)!.parts.filter(p => p.role === 'window')
      const levels = [...new Set(windows.map(p => p.at[2]))]
      expect(levels).toHaveLength(5)
      levels.forEach((z, i) => expect(z - levels[0]!).toBeCloseTo(i * 3.9))
      for (const p of windows) expect(n === 335 ? -p.at[1] : n === 337 ? -p.at[0] : p.at[0]).toBeGreaterThan(0)
    }
    expect(campus.filter(c => /^[NE]\d/.test(c.zone)).flatMap(c => c.parts).some(p => p.role === 'window')).toBe(false)
  })

  it('replaces only the designated coach and keeps tyres on the ground', () => {
    const vehicles = rows.filter(r => r.kind === 'vehicle')
    expect(vehicles).toHaveLength(22)
    const replaced = ALAMEIN_MOVERS.flatMap(m => m.replaces ?? [])
    const active = alameinLook(replaced).filter(c => c.kind === 'vehicle')
    expect(active).toHaveLength(vehicles.length - replaced.length)
    expect(active.some(c => c.id === 'alm-Boarding-1237')).toBe(false)
    for (const c of campus.filter(c => c.kind === 'vehicle')) {
      const tyres = c.parts.filter(p => p.role === 'wheel' && p.size[2] > 1)
      expect(tyres).toHaveLength(4)
      for (const p of tyres) expect(c.center[2] + p.at[2] - p.size[2] / 2).toBeCloseTo(0)
    }
  })

  it('is deterministic and fits the geometry budget', () => {
    expect(alameinLook()).toEqual(campus)
    const { torso, legs } = walkerParts('#ffffff')
    const walker = [...torso, ...legs.flat()]
    for (const p of walker) {
      const stride = torso.includes(p) ? 0 : 0.055
      expect(Math.hypot(Math.abs(p.at[0]) + p.size[0] / 2 + stride, Math.abs(p.at[1]) + p.size[1] / 2)).toBeLessThanOrEqual(0.25)
      expect(Math.abs(p.at[2]) + p.size[2] / 2).toBeLessThanOrEqual(0.900001)
    }
    const count = (list: Part[]) => list.reduce((sum, p) => sum + triangles[p.shape], 0)
    const total = 2 + count(parts) + count(pitch().parts) + 2 * count(walker)
    const batches = (list: Part[]) => new Set(list.map(p => `${p.shape}-${p.role === 'body' || p.role === 'window' ? p.role : 'detail'}`)).size
    const calls = 1 + batches(parts) + batches(campus.find(c => c.kind === 'vehicle')!.parts)
      + 2 * (batches(torso) + legs.length)
    expect(calls).toBeLessThan(120)
    expect(total).toBeLessThan(400000)
  })
})

describe('walking people', () => {
  // Where the sole of leg i is, seen from the middle of a body of 1.8 m.
  const sole = (distance: number, i: number) => {
    const { sink, legs } = walkerStep(distance)
    const { angle, longer } = legs[i]!
    const reach = 0.9 + HIP_Z + longer
    return { x: reach * Math.sin(angle), z: HIP_Z - sink - reach * Math.cos(angle) }
  }

  it('uses the stride of the Unreal students', () => {
    for (const student of Object.values(people)) expect(student.stride_m).toBe(STRIDE_M)
  })

  it.each([0.9, 1.3, 1.5])('keeps a planted foot still at %s m/s', (speed) => {
    for (const height of [1.56, 1.75, 1.87]) for (const i of [0, 1]) {
      const scale = height / 1.8
      let start: number | undefined
      let planted = 0
      const samples = 1200
      for (let n = 0; n < samples; n++) {
        const walked = speed * n / 60
        const { x, z } = sole(walked / scale, i)
        expect(z).toBeGreaterThan(-0.9 - 1e-9)
        if (z > -0.9 + 1e-9) { start = undefined; continue }
        planted++
        const ground = walked + x * scale
        start ??= ground
        expect(Math.abs(ground - start)).toBeLessThan(0.001)
      }
      expect(planted / samples).toBeCloseTo(0.6, 1)
    }
  })

  it('swings from the hip without a jump, one leg half a cycle after the other', () => {
    const stride = STRIDE_M * 1.8 / 1.75
    for (let n = 0; n < 1000; n++) {
      const now = walkerStep(n / 1000 * stride)
      const next = walkerStep((n + 1) / 1000 * stride)
      const later = walkerStep((n / 1000 + 0.5) * stride)
      expect(Math.abs(next.legs[0]!.angle - now.legs[0]!.angle)).toBeLessThan(0.006)
      expect(later.legs[1]!.angle).toBeCloseTo(now.legs[0]!.angle, 9)
    }
  })
})
