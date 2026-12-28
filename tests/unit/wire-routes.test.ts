import { Matrix4, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import seed from '../../database/seed/components.v1.json'
import type { Component } from '../../electron/ipc/component-fields'
import { boardOfComponent, contactsOfPort } from '../../src/domain/boards'
import { calculate, cableResistance, DEFAULT_LOAD_CASE } from '../../src/domain/electrical'
import { benchLayout, drawnWires } from '../../src/features/electrical/bench-layout'
import type { Board } from '../../src/domain/boards'
import motorModel from '../../src/three/boards/library/tmotor-mn5008.json'
import { DRONE_PRESETS, presetAssembly, type DronePreset } from '../../src/features/projects/presets'
import { shapeExtent, worldMatrix } from '../../src/features/workshop/assembly-ops'
import { effectiveShape, type ComponentIndex } from '../../src/features/workshop/links'
import { wireHarness, wireRoutes, type HarnessRoute } from '../../src/features/workshop/wire-routes'
import { wiringParts } from '../../src/features/workshop/wiring-input'
import { connectorFinish, partConnectors } from '../../src/three/wire-connectors'
import { buildFrame } from '../../src/three/frame-geometry'
import { armShape, clampRoot, plateCorners, plateReach } from '../../src/three/frame-shapes'

const components: ComponentIndex = Object.fromEntries((seed.components as unknown as Component[]).map((c) => [c.id, c]))
const endurance = DRONE_PRESETS.find((p) => p.id === 'endurance-quad-15')!
const largerFrames = (['hex-x', 'octo-x'] as const).map((frameType, i): DronePreset => ({
  ...endurance,
  name: frameType,
  frameType,
  frame: { ...endurance.frame, motorDiagonal: i ? 1.04 : 0.86 },
  parts: [...endurance.parts, ...Array.from({ length: i ? 4 : 2 }, (_, j) => ({ ...endurance.parts[0]!, key: `esc${j + 5}`, on: `arm-${j + 5}` }))],
}))

function build(preset: DronePreset) {
  let n = 0
  const doc = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components, () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`)
  const geo = buildFrame(preset.frameType, doc.frame, doc.motors)
  return { doc, geo, routes: wireHarness(doc, geo, components, {}) }
}

function inOutline(x: number, y: number, outline: readonly (readonly [number, number])[]) {
  let inside = false
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [ax, ay] = outline[i]!
    const [bx, by] = outline[j]!
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside
  }
  return inside
}

const EPS = 1e-8

function edgeDistance(x: number, y: number, outline: readonly (readonly [number, number])[]) {
  let distance = Infinity
  for (let i = 0; i < outline.length; i++) {
    const [ax, ay] = outline[i]!
    const [bx, by] = outline[(i + 1) % outline.length]!
    const dx = bx - ax
    const dy = by - ay
    if (dx === 0 && dy === 0) continue
    const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
    distance = Math.min(distance, Math.hypot(x - ax - u * dx, y - ay - u * dy))
  }
  return distance
}

function adjacentOverlap(a: HarnessRoute, b: HarnessRoute) {
  const shared = (end: HarnessRoute['ends'][number], other: HarnessRoute) => other.ends.some((p) =>
    end.partId === p.partId && (end.port === p.port || !!end.group && end.group === p.group))
  const runs = (route: HarnessRoute, other: HarnessRoute) => {
    const lo = shared(route.ends[0], other) ? 0.015 : 0
    const hi = (route.lengthMm - 20) / 1000 - (shared(route.ends[1], other) ? 0.015 : 0)
    let travelled = 0
    return route.points.slice(1).flatMap((p, i) => {
      const start = new Vector3(...route.points[i]!)
      const dir = new Vector3(...p).sub(start)
      const length = dir.length()
      const first = Math.max(0, lo - travelled)
      const last = Math.min(length, hi - travelled)
      travelled += length
      if (length < 0.001 || last <= first) return []
      return [{ start: start.addScaledVector(dir.normalize(), first), dir, length: last - first }]
    })
  }
  const br = runs(b, a)
  return runs(a, b).some(({ start, dir, length }) => br.some((other) => {
    if (Math.abs(dir.dot(other.dir)) < Math.cos(Math.PI / 180)) return false
    const sample = new Vector3()
    const offset = new Vector3()
    for (let i = 0; i <= Math.ceil(length / 0.001); i++) {
      sample.copy(start).addScaledVector(dir, Math.min(length, i * 0.001))
      offset.subVectors(sample, other.start)
      const along = offset.dot(other.dir)
      if (along > EPS && along < other.length - EPS && offset.addScaledVector(other.dir, -along).length() < a.radius + b.radius - EPS) return true
    }
    return false
  }))
}

describe('Pixhawk 6C sockets', () => {
  it('puts every port on the opening Holybro prints its name beside', () => {
    const id = 'cfaa5fdd-37eb-56ed-a221-ef1f57b05567'
    const { doc, geo } = build(endurance)
    const index = doc.parts.findIndex((p) => p.componentId === id)
    const sockets = partConnectors(wiringParts(doc, geo, components)[index]!, effectiveShape(doc.parts[index]!, components), new Matrix4(), geo)
    const board = boardOfComponent(id)!
    expect(sockets.size).toBeGreaterThan(20)
    for (const [port, { anchor }] of sockets) {
      if (port === 'USB') continue // On the side of the case, with one marker.
      const contacts = contactsOfPort(board, port).filter((c) => !port.startsWith('PWM') || !c.id.endsWith('_GND'))
      expect(contacts.length, port).toBeGreaterThan(0)
      const { min, max } = board.connectors.find((c) => c.id === contacts[0]!.connector)!.bounds
      // An output has its own contact; any other plug fills its socket.
      const middle = port.startsWith('PWM') ? contacts[0]!.position : [0, 1].map((axis) => (min[axis]! + max[axis]!) / 2)
      expect(Math.hypot(anchor[0] * 1000 - middle[0]!, anchor[1] * 1000 - middle[1]!), port).toBeLessThan(0.4)
    }
  })
})

describe('workshop wire routes', () => {
  it.each([...DRONE_PRESETS, ...largerFrames])('routes every cable clear of the frame and parts on $name', (preset) => {
    const { doc, geo, routes } = build(preset)
    const { plateSize, plateThickness: tp = 0, armThickness: t, armWidth, motorDiagonal } = doc.frame
    const plate = plateCorners(plateSize)
    const arms = geo.motors.map((m) => ({
      direction: m.armDirection,
      outline: armShape(motorDiagonal / 2, armWidth, plateSize, tp ? { root: clampRoot(plateSize, armWidth, geo.motors.length), angle: m.angle } : undefined).shape.getPoints(64).map((v) => v.toArray()),
    }))
    const electricalParts = wiringParts(doc, geo, components)
    const boxes = new Map(doc.parts.map((part, index) => {
      const shape = effectiveShape(part, components)
      const half = new Vector3(...shapeExtent(shape)!).multiplyScalar(0.5)
      const matrix = worldMatrix(doc, geo, part.id)
      const arm = geo.armMounts.find((m) => part.mountId === m.id || part.mountId === 'motor-' + m.number)
      const sockets = partConnectors(electricalParts[index]!, shape, matrix, geo, arm?.number)
      return [part.id, { half, shape, kind: part.kind, matrix, inverse: matrix.clone().invert(), name: part.name, sockets }]
    }))
    const wires = doc.wires!
    expect(wires.filter((wire) => wire.to.port === 'phases')).toHaveLength(geo.motors.length)
    for (const wire of wires) {
      const { from, to } = wire
      const label = `${boxes.get(from.partId)!.name} → ${boxes.get(to.partId)!.name}`
      const route = routes.get(wire.id)
      expect(route, label).toBeDefined()
      const points = route!.points.map((p) => new Vector3(...p))
      for (const [i, end] of route!.ends.entries()) {
        const face = i === 0 ? points[0]! : points.at(-1)!
        const { sockets, matrix, half, shape } = boxes.get(end.partId)!
        const socket = sockets.get(end.port)!
        expect(face.distanceTo(new Vector3(...socket.anchor).applyMatrix4(matrix)), label).toBeLessThan(0.0005)
        const [x, y, z] = socket.anchor
        if (socket.catalog) {
          if (end.port === 'data') expect(z, label).toBeCloseTo(-half.z + 0.0014, 10)
          else expect(z, label).toBeCloseTo(0.0042, 10)
        } else if (socket.kind === 'pad') {
          expect(z, label).toBeCloseTo(-half.z * 0.4 + 0.00035, 10)
        } else if (socket.kind === 'gland') {
          expect(shape.type, label).toBe('cylinder')
          expect(Math.hypot(x, y), label).toBeCloseTo(0.01752, 10)
        } else {
          expect(Math.min(half.x - Math.abs(x), half.y - Math.abs(y), half.z - Math.abs(z)), label).toBeCloseTo(0, 10)
        }
        expect(end.kind, label).toBe(socket.kind)
        const finish = connectorFinish(end)
        if (end.kind === 'pad') expect(finish).toEqual({ kind: 'fillet', pitch: 0.0015 })
        else if (end.kind === 'gland') expect(finish.kind).toBe('gland')
        else {
          expect(finish.kind, label).toBe('plug')
          if (finish.kind !== 'plug') throw new Error(label + ' has no plug')
          expect(finish.seat).toBeCloseTo(0.001, 10)
          expect(finish.neckWidth).toBeLessThan(finish.width)
          expect(finish.neckHeight).toBeLessThan(finish.height)
        }
      }
      const routedMetres = points.slice(1).reduce((sum, p, i) => sum + p.distanceTo(points[i]!), 0)
      const diameter = 2 * route!.radius
      const bend = (4 + route!.conductors) * route!.radius
      const samplesAlong: { point: Vector3; along: number }[] = []
      let nextSample = 0
      let travelled = 0
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!
        const b = points[i]!
        const length = a.distanceTo(b)
        for (; nextSample <= travelled + length; nextSample += 0.001) {
          if (length > EPS) samplesAlong.push({ point: a.clone().lerp(b, (nextSample - travelled) / length), along: nextSample })
        }
        const samples = Math.max(1, Math.ceil(length / 0.001))
        for (let j = 0; j <= samples; j++) {
          const p = a.clone().lerp(b, j / samples)
          const onPlateEdge = edgeDistance(p.x, p.y, plate) <= bend + diameter + EPS && p.z >= -(tp + bend + diameter + EPS) && p.z <= t + tp + bend + diameter + EPS
          if (!inOutline(p.x, p.y, plate) && !onPlateEdge) {
            const band = diameter + 0.001
            const onArm = arms.some(({ direction: [dx, dy], outline }) => {
              const along = p.x * dx + p.y * dy
              const across = p.y * dx - p.x * dy
              return (Math.abs(p.z) <= band && inOutline(along, across, outline)) ||
                (p.z >= -band && p.z <= t + band && edgeDistance(along, across, outline) <= band)
            })
            const onPart = [...boxes.values()].some(({ half, inverse, shape, kind }) => {
              if (kind === 'propeller') return false
              const { x, y, z } = p.clone().applyMatrix4(inverse)
              const horizontal = shape.type === 'cylinder' ? Math.max(0, Math.hypot(x, y) - half.x) : Math.hypot(Math.max(0, Math.abs(x) - half.x), Math.max(0, Math.abs(y) - half.y))
              return Math.hypot(horizontal, Math.max(0, Math.abs(z) - half.z)) <= bend + diameter + EPS
            })
            if (!onArm && !onPart) throw new Error(`${label} leaves the frame at ${p.toArray().map((v) => (v * 1000).toFixed(1))} mm`)
          }
          const nearStart = travelled + length * j / samples <= 0.002 + EPS
          const nearEnd = routedMetres - travelled - length * j / samples <= 0.002 + EPS
          const inPlateHeight = tp ? (p.z > -tp + EPS && p.z < -EPS) || (p.z > t + EPS && p.z < t + tp - EPS) : p.z > EPS && p.z < t - EPS
          if (inPlateHeight && inOutline(p.x, p.y, plate)) throw new Error(`${label} crosses a plate at ${p.toArray()}`)
          if (p.z > EPS && p.z < t - EPS && arms.some(({ direction: [dx, dy], outline }) => inOutline(p.x * dx + p.y * dy, p.y * dx - p.x * dy, outline))) {
            throw new Error(`${label} crosses an arm at ${p.toArray()}`)
          }
          for (const [id, { half, inverse, shape, name }] of boxes) {
            if ((nearStart && id === from.partId) || (nearEnd && id === to.partId)) continue
            const local = p.clone().applyMatrix4(inverse)
            const inside = shape.type === 'cylinder' ? Math.hypot(local.x, local.y) < half.x - EPS : Math.abs(local.x) < half.x - EPS && Math.abs(local.y) < half.y - EPS
            if (inside && Math.abs(local.z) < half.z - EPS) {
              throw new Error(`${label} crosses ${name} at ${p.toArray()}`)
            }
          }
        }
        travelled += length
      }
      samplesAlong.push({ point: points.at(-1)!, along: routedMetres })
      for (let i = 0; i < samplesAlong.length; i++) {
        const a = samplesAlong[i]!
        for (let j = i + 1; j < samplesAlong.length; j++) {
          const b = samplesAlong[j]!
          if (b.along - a.along >= 3 * bend && a.point.distanceToSquared(b.point) < (diameter - EPS) ** 2) {
            throw new Error(`${label} doubles back at ${a.along * 1000} and ${b.along * 1000} mm`)
          }
        }
      }
      expect(route!.lengthMm).toBeCloseTo(travelled * 1000 + 20, 8)
      if (route!.kind === 'phases') {
        expect(route!.conductors).toBe(3)
        expect(route!.ties.length, label).toBeGreaterThan(0)
        if (!route!.ends[0].arm) {
          expect(points.some((p) => p.z > EPS && p.z < t - EPS && inOutline(p.x, p.y, plate)), label).toBe(true)
        }
      }
      const arcs = new Set<number>()
      for (const { first, last } of route!.bends) {
        for (let i = first + 1; i <= last; i++) arcs.add(i)
        for (let i = first + 1; i < last; i++) {
          const a = points[i - 1]!
          const b = points[i]!
          const c = points[i + 1]!
          const area = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2
          const radius = a.distanceTo(b) * b.distanceTo(c) * c.distanceTo(a) / (4 * area)
          const insideRadius = radius - route!.conductors * route!.radius
          expect(insideRadius, label).toBeGreaterThanOrEqual(4 * route!.radius - EPS)
        }
      }
      const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), ...geo.armMounts.map((arm) => new Vector3(...arm.armDirection))]
      for (let i = 1; i < points.length; i++) {
        if (arcs.has(i)) continue
        const a = points[i - 1]!
        const b = points[i]!
        const plateHeight = Math.abs(a.z - (t + tp + route!.radius)) < EPS || Math.abs(a.z + tp + route!.radius) < EPS
        if (!plateHeight || !inOutline((a.x + b.x) / 2, (a.y + b.y) / 2, plate) || Math.abs(a.z - b.z) > EPS || a.distanceTo(b) < EPS) continue
        const axis = b.clone().sub(a).normalize()
        expect(axes.some((candidate) => Math.abs(axis.dot(candidate)) >= Math.cos(Math.PI / 180)), label).toBe(true)
      }
    }
    expect(routes.size).toBe(wires.length)
    expect(wireRoutes(structuredClone(doc), geo, components, {})).toEqual(routes)
  })

  it('runs each 15-inch motor lead along its own arm to its ESC', () => {
    const { doc, geo, routes } = build(endurance)
    for (const arm of geo.armMounts) {
      const motor = doc.parts.find((p) => p.mountId === `motor-${arm.number}` && p.kind === 'motor')!
      const esc = doc.parts.find((p) => p.mountId === arm.id && p.kind === 'esc')!
      const wire = doc.wires!.find((w) => w.from.partId === esc.id && w.to.partId === motor.id)!
      const route = routes.get(wire.id)!
      const [dx, dy] = arm.armDirection
      const radius = doc.frame.motorDiagonal / 2
      const hasArmRun = route.points.some(([x, y, z], i) => {
        const next = route.points[i + 1]
        if (!next) return false
        const [nx, ny, nz] = next
        return Math.abs(x * dy - y * dx) < EPS && Math.abs(nx * dy - ny * dx) < EPS && Math.abs(z - nz) < EPS && Math.abs(z + route.radius) < EPS
          && Math.hypot(x - nx, y - ny) > arm.freeLength * 0.25 && Math.min(x * dx + y * dy, nx * dx + ny * dy) > plateReach(doc.frame.plateSize, Math.atan2(dy, dx))
      })
      expect(hasArmRun, arm.name).toBe(true)
      expect(route.ties.length, arm.name).toBeGreaterThan(0)
      expect(route.lengthMm).toBeLessThan(radius * 1000)
    }
  })

  it.each(DRONE_PRESETS)('keeps adjacent runs apart and routes $name in under 30 ms', (preset) => {
    const { doc, geo, routes } = build(preset)
    const measurements = Array.from({ length: 9 }, () => {
      const start = performance.now()
      wireRoutes(doc, geo, components, {})
      return performance.now() - start
    }).sort((a, b) => a - b)
    const all = [...routes.values()]
    for (let i = 1; i < all.length; i++) for (let j = 0; j < i; j++) {
      const a = all[i]!
      const b = all[j]!
      expect(adjacentOverlap(a, b), a.ends.map((e) => e.port).join('/') + ' and ' + b.ends.map((e) => e.port).join('/')).toBe(false)
    }
    // The fastest of nine runs: the routing's own cost. Under a parallel full-suite run, other test files only add to it.
    expect(measurements[0]).toBeLessThan(30)
  })

  it('uses and identifies a routed length for resistance unless a length was entered', () => {
    const { doc, geo, routes } = build(endurance)
    const parts = wiringParts(doc, geo, components)
    const wires = doc.wires!.map((w) => ({ ...w }))
    const lengths = new Map([...routes].map(([id, r]) => [id, r.lengthMm]))
    const wire = wires[0]!
    const temp = DEFAULT_LOAD_CASE.conductorTempC
    const resistance = () => calculate(parts, wires, DEFAULT_LOAD_CASE, lengths).cables.find((c) => c.wireId === wire.id)!.resistance
    const length = lengths.get(wire.id)!
    expect(resistance()).toMatchObject({ value: null, reason: expect.stringContaining('Set the gauge of the cable') })
    wire.gaugeAwg = 14
    expect(resistance()).toMatchObject({ value: cableResistance(14, length, temp), formula: expect.stringContaining(`routed ${Math.round(length)} mm`) })
    wire.lengthMm = 212
    expect(resistance()).toMatchObject({ value: cableResistance(14, 212, temp), formula: expect.stringContaining('212 mm') })
    expect(resistance()).not.toMatchObject({ formula: expect.stringContaining('routed') })
    expect(doc.wires![0]!.lengthMm).toBeNull()
  })
})


it('moves the existing motor cable endpoints to physical contacts when the model arrives', () => {
  const { doc, geo } = build(endurance)
  const motor = doc.parts.find((p) => p.kind === 'motor')!
  const componentId = Object.values(components).find((c) => c?.name.includes('MN5008'))!.id
  const assembly = { ...doc, parts: doc.parts.map((p) => p.id === motor.id ? { ...p, componentId } : p) }
  const wiring = wiringParts(assembly, geo, components)
  const fallback = benchLayout(assembly, wiring, geo, components, {})
  const loaded = benchLayout(assembly, wiring, geo, components, {}, new Map([['library/tmotor-mn5008', motorModel as unknown as Board]]))
  const placed = loaded.parts.find((p) => p.bench.id === motor.id)!
  const start = fallback.parts.find((p) => p.bench.id === motor.id)!
  expect(placed.pins.map((pin) => pin.id)).toEqual(start.pins.map((pin) => pin.id))
  const [pin] = placed.pins
  const contact = motorModel.contacts.find((c) => c.id === 'PHASE_1')!
  const expected = new Vector3(...contact.position).multiplyScalar(0.001)
    .applyAxisAngle(new Vector3(0, 0, 1), placed.yaw)
    .add(new Vector3(placed.position[0], placed.position[1], 0))
  expect(new Vector3(...pin!.at).distanceTo(expected)).toBeLessThan(EPS)
  expect(pin!.at).not.toEqual(start.pins[0]!.at)
  expect(loaded.index.pin({ partId: motor.id, pin: 'phases:A' })!.notVerified).toContain('positionXY')
  expect(drawnWires(assembly, loaded).map((wire) => wire.key)).toEqual(drawnWires(assembly, fallback).map((wire) => wire.key))
})
