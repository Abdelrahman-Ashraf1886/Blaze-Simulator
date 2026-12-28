/**
 * Ready-to-fly presets: each builds a valid, fully linked and wired assembly from the
 * catalog that opens the flight gate, and a real engine flies it.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Box3, Vector3 } from 'three'
import seed from '../../database/seed/components.v1.json'
import type { Component, QuantityValue } from '../../electron/ipc/component-fields'
import type { AssemblyDocument } from '../../electron/ipc/contract'
import { saveAssemblySchema } from '../../electron/ipc/schemas'
import { loadBuiltIns } from '../../electron/main/components/seed'
import { openDatabase } from '../../electron/main/db/database'
import { createRepositories } from '../../electron/main/db/repositories'
import { scenarioRun } from '../../electron/main/engine/scenario-run'
import { EngineSupervisor } from '../../electron/main/engine/supervisor'
import { conditionsOf, enginePayload, flightGate } from '../../src/features/flight/readiness'
import { toSI } from '../../src/domain/units'
import { wireIndex } from '../../src/domain/wiring'
import { mnProp } from '../../src/features/projects/preset-definitions'
import { DRONE_PRESETS, presetAssembly, presetEstimates, type DronePreset } from '../../src/features/projects/presets'
import mn3110Physics from '../../src/three/catalog/mn3110.physics.json'
import { BUILTINS, scenarioRunInput } from '../../src/features/scenarios/scenarios'
import { allFindings } from '../../src/features/workshop/findings'
import { effectiveShape, KIND_CATEGORIES, type ComponentIndex } from '../../src/features/workshop/links'
import { shapeExtent, subtreeIds, worldMatrix } from '../../src/features/workshop/assembly-ops'
import { assemblyOverlaps } from '../../src/features/workshop/interference-input'
import { massState } from '../../src/features/workshop/mass-input'
import { buildFrame } from '../../src/three/frame-geometry'
import { plateReach } from '../../src/three/frame-shapes'

const components: ComponentIndex = Object.fromEntries((seed.components as unknown as Component[]).map((c) => [c.id, c]))
const endurance = DRONE_PRESETS.find((preset) => preset.id === 'endurance-quad-15')!

function build(preset: DronePreset) {
  let n = 0
  const doc = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components, () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`)
  const geo = buildFrame(preset.frameType, doc.frame, doc.motors)
  return { doc, geo, gate: flightGate(enginePayload(doc, geo, components, {}, {}), conditionsOf(doc)) }
}

function expectedFindings(doc: AssemblyDocument, library: ComponentIndex) {
  const usesPm02 = doc.parts.some((p) => p.componentId && library[p.componentId]?.name === 'PM02 V3')
  return usesPm02 ? [expect.objectContaining({
    rule: 'power-module-current', severity: 'warning', message: expect.stringContaining('60 A combined, above the 30 A continuous limit'),
  })] : []
}

describe('ready drone presets', () => {
  it.each(DRONE_PRESETS.map((p) => [p.name, p] as const))('%s is valid, linked, wired and ready to fly', (_name, preset) => {
    const { doc, geo, gate } = build(preset)
    expect(doc.parts).toHaveLength(4 * 2 + preset.parts.length)
    for (const part of doc.parts) {
      if (part.kind === 'custom') continue
      const c = components[part.componentId!]
      expect(c, part.name).toBeDefined()
      expect(KIND_CATEGORIES[part.kind]).toContain(c!.category)
      // Every value the preset adds is marked as the user's estimate.
      for (const spec of Object.values(part.overrides ?? {})) expect(spec).toMatchObject({ source: 'user', condition: expect.stringMatching(/^Preset estimate/) })
    }
    // The assembly-level estimates have no condition field: the dialog lists each value.
    const estimates = presetEstimates(preset)
    const listed = estimates.join(' ')
    for (const estimate of ['GPS mast 100 mm, 11 g (carbon tube and base, estimate)', 'Battery strap 20 mm hook-and-loop, 6 g (estimate)']) {
      expect(estimates.filter((text) => text === estimate)).toHaveLength(1)
    }
    expect(estimates.filter((text) => text === 'Stack standoffs M3 × 10 mm nylon, 0.3 g each (estimate)')).toHaveLength(preset === endurance ? 0 : 1)
    for (const value of [doc.frameMass!.valueKg, ...doc.bodyDrag!.cd, doc.environment!.ground!.friction, doc.environment!.ground!.restitution, doc.flight!.ambientAltitudeM, doc.flight!.cutoffValue]) {
      const number = String(value).replaceAll('.', '[.]')
      expect(listed).toMatch(new RegExp(`(?<![0-9.])${number}(?![0-9.])`))
    }
    expect(doc.parts.filter((p) => p.kind === 'propeller').every((p) => p.parentId)).toBe(true)
    const rotor = mn3110Physics.calculated.rotorInertiaGcm2
    for (const motor of doc.parts.filter((p) => p.kind === 'motor')) {
      const spec = motor.overrides?.rotorInertia as QuantityValue | undefined
      expect(spec?.value).toBe(Math.round(rotor.value))
      expect(spec?.unit).toBe('g·cm²')
      expect(spec?.condition).toContain(`${Math.round(rotor.low)} to ${Math.round(rotor.high)}`)
    }
    for (const prop of doc.parts.filter((p) => p.kind === 'propeller')) {
      const c = components[prop.componentId!]!
      const massSpec = c.specs.mass as QuantityValue
      const diamSpec = c.specs.diameter as QuantityValue
      const inertiaSpec = prop.overrides?.momentOfInertia as QuantityValue | undefined
      const mKg = toSI(massSpec.value, massSpec.unit)
      const rM = toSI(diamSpec.value, diamSpec.unit) / 2
      const expectedSi = 0.19 * mKg * rM * rM
      const actualSi = toSI(inertiaSpec!.value, inertiaSpec!.unit)
      expect(Math.abs(actualSi - expectedSi) / expectedSi).toBeLessThanOrEqual(0.005)
    }
    expect(doc.parts.filter((p) => p.componentId && components[p.componentId]?.category === 'power-module').map((p) => p.name)).toEqual(['Power module 1'])
    expect(doc.wires?.length).toBeGreaterThan(0)
    expect(saveAssemblySchema.safeParse({ ...doc, projectId: '00000000-0000-4000-8000-000000000000', baseRevision: 0 }).error).toBeUndefined()
    expect(allFindings(doc, geo, components, 10)).toEqual(expectedFindings(doc, components))
    expect(gate.ok ? [] : gate.blockers.map((b) => b.id)).toEqual([])
  })

  it('uses identical mass, inertia and engine input with a legacy power-module name', () => {
    const { doc, geo } = build(endurance)
    const legacy = { ...doc, parts: doc.parts.map((part) => part.name === 'Power module 1' ? { ...part, name: 'Payload 1' } : part) }
    expect(massState(doc, geo, components)).toEqual(massState(legacy, geo, components))
    expect(enginePayload(doc, geo, components, {})).toEqual(enginePayload(legacy, geo, components, {}))
    expect(legacy.parts.some((part) => part.name === 'Payload 1')).toBe(true)
  })

  it('an unknown propeller gets only the bore', () => {
    const overrides = mnProp('unknown-propeller')
    expect(overrides.boreDiameter).toBeDefined()
    expect(overrides.momentOfInertia).toBeUndefined()
  })
})

describe('ready drone presets on the plates', () => {
  it.each(DRONE_PRESETS.filter((p) => p !== endurance).map((p) => [p.name, p] as const))('%s supports the flight controller above the ESC on four standoffs', (_name, preset) => {
    const { doc, geo } = build(preset)
    const esc = doc.parts.find((p) => p.kind === 'esc')!
    const fc = doc.parts.find((p) => p.kind === 'flight-controller')!
    const standoffs = doc.parts.filter((p) => p.name === 'Nylon standoff')
    const escCentre = new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, esc.id))
    const fcCentre = new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, fc.id))
    const escTop = escCentre.z + shapeExtent(effectiveShape(esc, components))![2] / 2
    const fcBottom = fcCentre.z - shapeExtent(effectiveShape(fc, components))![2] / 2

    expect(doc.parts.filter((p) => p.kind === 'esc')).toEqual([esc])
    expect(esc.componentId).toBe('b80c76e1-16e2-5694-84f6-7231953becc4')
    expect(fc.parentId).toBe(esc.id)
    expect(fcBottom).toBeGreaterThan(escTop)
    expect(standoffs).toHaveLength(4)
    expect(standoffs.map((p) => p.position.slice(0, 2))).toEqual(expect.arrayContaining([[-0.01525, -0.01525], [-0.01525, 0.01525], [0.01525, -0.01525], [0.01525, 0.01525]]))
    for (const standoff of standoffs) {
      expect(standoff).toMatchObject({
        kind: 'custom',
        shape: { type: 'cylinder', radius: 0.0025, height: 0.01 },
        mass: { valueKg: 0.0003, source: 'user' },
        parentId: esc.id,
      })
      const centre = new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, standoff.id))
      const halfHeight = shapeExtent(effectiveShape(standoff, components))![2] / 2
      expect(Math.abs(centre.z - halfHeight - escTop)).toBeLessThanOrEqual(1e-9)
      expect(Math.abs(centre.z + halfHeight - fcBottom)).toBeLessThanOrEqual(1e-9)
    }
  })

  it('rests the endurance Pixhawk directly on the top plate without standoffs', () => {
    const { doc, geo } = build(endurance)
    const fc = doc.parts.find((part) => part.kind === 'flight-controller')!
    expect(fc).toMatchObject({ componentId: 'cfaa5fdd-37eb-56ed-a221-ef1f57b05567', parentId: null, mountId: 'plate-top' })
    expect(doc.parts.some((part) => part.name === 'Nylon standoff')).toBe(false)
    const centre = new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, fc.id))
    const height = shapeExtent(effectiveShape(fc, components))![2]
    expect([centre.x, centre.y]).toEqual([0, 0])
    expect(centre.z - height / 2).toBeCloseTo(geo.plates[0]!.position[2], 12)
  })

  it.each(DRONE_PRESETS.map((p) => [p.name, p] as const))('%s raises the forward-facing GPS above the flight controller', (_name, preset) => {
    const { doc, geo } = build(preset)
    const mast = doc.parts.find((p) => p.name === 'GPS mast')!
    const gps = doc.parts.find((p) => p.kind === 'gps')!
    const fc = doc.parts.find((p) => p.kind === 'flight-controller')!
    const gpsMatrix = worldMatrix(doc, geo, gps.id)
    const gpsCentre = new Vector3().setFromMatrixPosition(gpsMatrix)
    const fcCentre = new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, fc.id))
    const gpsBottom = gpsCentre.z - shapeExtent(effectiveShape(gps, components))![2] / 2
    const fcTop = fcCentre.z + shapeExtent(effectiveShape(fc, components))![2] / 2

    expect(gps.parentId).toBe(mast.id)
    expect(new Vector3(1, 0, 0).transformDirection(gpsMatrix).toArray()).toEqual([1, 0, 0])
    expect(gpsBottom - fcTop).toBeGreaterThanOrEqual(0.06)
    expect(Math.abs(gpsCentre.x)).toBeLessThanOrEqual(preset.frame.plateSize / 2)
    expect(Math.abs(gpsCentre.y)).toBeLessThanOrEqual(preset.frame.plateSize / 2)

    expect(mast).toMatchObject({
      kind: 'custom',
      shape: { type: 'cylinder', radius: 0.005, height: 0.10 },
      mass: { valueKg: 0.011, source: 'user' },
      parentId: null,
      mountId: 'plate-top',
    })
    expect(mast.componentId).toBeUndefined()
    const mastCentre = new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, mast.id))
    expect(mastCentre.x).toBeCloseTo(-0.05, 9)
    expect(mastCentre.y).toBeCloseTo(0, 9)
  })

  it.each(DRONE_PRESETS.map((p) => [p.name, p] as const))('%s mounts the power module and radio on the top plate', (_name, preset) => {
    const { doc, geo } = build(preset)
    const top = preset.frame.armThickness + (preset.frame.plateThickness ?? 0)
    const onPlate = doc.parts.filter((p) => p.kind === 'payload' || p.kind === 'sensor')
    expect(onPlate.length).toBeGreaterThan(0)
    for (const part of onPlate) {
      expect(part.mountId).toBe('plate-top')
      expect(part.parentId).toBeNull()
      const extent = shapeExtent(effectiveShape(part, components))
      expect(extent).not.toBeNull()
      const bottom = new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, part.id)).z - extent![2] / 2
      expect(Math.abs(bottom - top)).toBeLessThanOrEqual(1e-9)
    }
  })

  it.each(DRONE_PRESETS.map((p) => [p.name, p] as const))('%s places the RC receiver clear of the top plate avionics and wires it to Telem2', (_name, preset) => {
    const { doc, geo } = build(preset)
    const receiver = doc.parts.find((part) => components[part.componentId!]?.specs.role?.value === 'rc-receiver')!
    const fc = doc.parts.find((part) => part.kind === 'flight-controller')!
    expect(preset.parts.find((part) => part.key === 'rx')?.componentId).toBe(receiver.componentId)
    expect(receiver).toMatchObject({ kind: 'sensor', mountId: 'plate-top', parentId: null, rotation: [0, 0, 0, 1] })
    expect(doc.wires).toContainEqual(expect.objectContaining({
      from: { partId: receiver.id, port: 'data' },
      to: { partId: fc.id, port: 'Telem2' },
    }))

    // The target is already on the 5 mm grid, so it is the nearest spot if it fits.
    const centre = new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, receiver.id))
    expect([centre.x, centre.y]).toEqual([-0.045, 0.035])
    expect(Math.hypot(centre.x, centre.y)).toBeLessThanOrEqual(plateReach(preset.frame.plateSize, Math.atan2(centre.y, centre.x)))

    // Compare conservative XY footprints, including parts stacked above the plate.
    const bounds = (part: typeof receiver) => {
      const halfSize = new Vector3(...shapeExtent(effectiveShape(part, components))!).multiplyScalar(0.5)
      return new Box3(halfSize.clone().negate(), halfSize).applyMatrix4(worldMatrix(doc, geo, part.id))
    }
    const rx = bounds(receiver)
    const topIds = new Set(doc.parts.filter((part) => part.mountId === 'plate-top').flatMap((part) => [...subtreeIds(doc, part.id)]))
    for (const part of doc.parts.filter((part) => part.id !== receiver.id && topIds.has(part.id))) {
      const other = bounds(part)
      const dx = Math.max(0, other.min.x - rx.max.x, rx.min.x - other.max.x)
      const dy = Math.max(0, other.min.y - rx.max.y, rx.min.y - other.max.y)
      expect(Math.hypot(dx, dy), part.name).toBeGreaterThanOrEqual(0.002)
    }
  })

  it.each(DRONE_PRESETS.map((p) => [p.name, p] as const))('%s centres the strap across the underside of the battery', (_name, preset) => {
    const { doc, geo } = build(preset)
    const battery = doc.parts.find((p) => p.kind === 'battery')!
    const straps = doc.parts.filter((p) => p.name === 'Battery strap')
    expect(straps).toHaveLength(1)
    const strap = straps[0]!
    const batteryCentre = new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, battery.id))
    const strapMatrix = worldMatrix(doc, geo, strap.id)
    const strapCentre = new Vector3().setFromMatrixPosition(strapMatrix)
    const [, batteryWidth, batteryHeight] = shapeExtent(effectiveShape(battery, components))!
    const strapHeight = shapeExtent(effectiveShape(strap, components))![2]
    const batteryBottom = batteryCentre.z - batteryHeight / 2
    const strapTop = strapCentre.z + strapHeight / 2

    expect(strap).toMatchObject({
      kind: 'custom',
      shape: { type: 'box', size: [0.02, batteryWidth + 0.002, 0.0015] },
      mass: { valueKg: 0.006, source: 'user' },
      parentId: battery.id,
    })
    expect(Math.hypot(strapCentre.x - batteryCentre.x, strapCentre.y - batteryCentre.y)).toBeLessThanOrEqual(1e-9)
    expect(Math.abs(strapTop - batteryBottom)).toBeLessThanOrEqual(1e-9)
    expect(new Vector3(0, 1, 0).transformDirection(strapMatrix).distanceTo(new Vector3(0, -1, 0))).toBeLessThanOrEqual(1e-9)
  })

  it.each(DRONE_PRESETS.map((p) => [p.name, p] as const))('%s is balanced within 12 mm of centre plus the receiver correction', (_name, preset) => {
    const { doc, geo } = build(preset)
    const { com, parts } = massState(doc, geo, components).mp
    expect(Math.hypot(com![0], com![1])).toBeLessThan(1e-12)
    const battery = doc.parts.find((p) => p.kind === 'battery')!
    const [x, y] = battery.position
    expect(Math.hypot(x, y)).toBeGreaterThan(1e-4)

    // Remove the receiver's share of the battery correction to keep the original balance bound.
    const receiver = doc.parts.find((part) => components[part.componentId!]?.specs.role?.value === 'rc-receiver')!
    const batteryIds = subtreeIds(doc, battery.id)
    const batteryMass = parts.reduce((mass, part) => batteryIds.has(part.partId) ? mass + part.massKg : mass, 0)
    const ratio = parts.find((part) => part.partId === receiver.id)!.massKg / batteryMass
    const [rxX, rxY] = receiver.position
    expect(Math.hypot(x + rxX * ratio, y - rxY * ratio)).toBeLessThan(0.012)
  })
})

describe('endurance quad with separate ESCs', () => {
  it('rests one 45A ESC under each arm with its long side aligned and no interference', () => {
    const { doc, geo } = build(endurance)
    const escs = doc.parts.filter((part) => part.kind === 'esc')
    expect(endurance.description).toContain('four Tekko32 45A ESCs')
    expect(endurance.parts.filter((part) => part.kind === 'esc').map((part) => part.key)).toEqual(['esc1', 'esc2', 'esc3', 'esc4'])
    expect(escs).toHaveLength(4)
    for (const arm of geo.armMounts) {
      const onArm = escs.filter((part) => part.mountId === arm.id)
      expect(onArm).toHaveLength(1)
      const esc = onArm[0]!
      expect(esc).toMatchObject({ componentId: 'e739b0af-1cdb-5887-9f28-b23d0f538d87', parentId: null })
      expect(components[esc.componentId!]!.specs).toMatchObject({
        format: { value: 'single' }, continuousCurrent: { value: 45, unit: 'A' }, mass: { value: 5.8, unit: 'g' },
      })
      const [length, width, height] = shapeExtent(effectiveShape(esc, components))!
      expect(length).toBeCloseTo(0.0173, 12)
      expect(width).toBeCloseTo(0.0343, 12)
      expect(height).toBeCloseTo(0.0045, 12)
      const matrix = worldMatrix(doc, geo, esc.id)
      const centre = new Vector3().setFromMatrixPosition(matrix)
      expect(centre.distanceTo(new Vector3(arm.position[0], arm.position[1], -height / 2))).toBeLessThan(1e-12)
      expect(Math.abs(new Vector3(0, 1, 0).transformDirection(matrix).dot(new Vector3(...arm.armDirection)))).toBeCloseTo(1, 12)
    }
    expect(assemblyOverlaps(doc, geo, components, {})).toEqual([])
  })

  it('auto-wires one ESC output and Pixhawk signal per motor, with power to every ESC', () => {
    const { doc, geo } = build(endurance)
    const battery = doc.parts.find((part) => part.kind === 'battery')!
    const power = doc.parts.find((part) => components[part.componentId!]?.category === 'power-module')!
    const fc = doc.parts.find((part) => part.kind === 'flight-controller')!
    const at = wireIndex(doc.wires ?? [])
    expect(at({ partId: power.id, port: 'in' })).toEqual([
      expect.objectContaining({ from: { partId: battery.id, port: 'power' } }),
    ])
    expect(at({ partId: power.id, port: 'out' })).toHaveLength(4)
    for (const mount of geo.motors) {
      const motor = doc.parts.find((part) => part.kind === 'motor' && part.mountId === mount.id)!
      const esc = doc.parts.find((part) => part.kind === 'esc' && part.mountId === `arm-${mount.number}`)!
      expect(at({ partId: motor.id, port: 'phases' })).toEqual([
        expect.objectContaining({ from: { partId: esc.id, port: 'out1' } }),
      ])
      expect(at({ partId: esc.id, port: 'sig1' })).toEqual([
        expect.objectContaining({ from: { partId: fc.id, port: `PWM${mount.number}` } }),
      ])
      expect(at({ partId: esc.id, port: 'power' })).toEqual([
        expect.objectContaining({ from: { partId: power.id, port: 'out' } }),
      ])
    }
  })
})

describe('ready drone presets through the database', () => {
  it.each(DRONE_PRESETS.map((p) => [p.name, p] as const))('%s saves and reloads unchanged', (_name, preset) => {
    const dir = mkdtempSync(join(tmpdir(), 'blazeuav-preset-'))
    const db = openDatabase(join(dir, 'test.db'))
    try {
      const repos = createRepositories(db)
      loadBuiltIns(repos)
      const library = Object.fromEntries(repos.components.list().map((c) => [c.id, c]))
      const project = repos.projects.create({ name: preset.name, frameType: preset.frameType })
      const { projectId, revision, updatedAt, ...base } = repos.assemblies.load(project.id)
      void updatedAt
      const doc = presetAssembly(preset, base, library)
      repos.assemblies.save(saveAssemblySchema.parse({ ...doc, projectId, baseRevision: revision }))
      const { projectId: _p, revision: _r, updatedAt: _u, ...saved } = repos.assemblies.load(project.id)
      void [_p, _r, _u]
      expect(saved.parts).toEqual(doc.parts)
      expect(saved.wires).toEqual(doc.wires)
      expect(saved.flight).toEqual(doc.flight)
      const geo = buildFrame(preset.frameType, saved.frame, saved.motors)
      expect(allFindings(saved, geo, library, 10)).toEqual(expectedFindings(saved, library))
      const gate = flightGate(enginePayload(saved, geo, library, {}, {}), conditionsOf(saved))
      expect(gate.ok ? [] : gate.blockers.map((b) => b.id)).toEqual([])
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

const binaryPath = join(__dirname, '../../simulation-engine/target/release', process.platform === 'win32' ? 'drone-engine.exe' : 'drone-engine')
const sup = new EngineSupervisor({ binaryPath })
afterAll(() => sup.stop())

describe('ready drone presets in a real engine', () => {
  beforeAll(async () => {
    sup.start()
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`engine start timed out: ${JSON.stringify(sup.status)}`)), 8000)
      const check = () => {
        if (sup.status.state === 'connected') { clearTimeout(timer); sup.off('status', check); resolve() }
        if (sup.status.state === 'failed') { clearTimeout(timer); reject(new Error(sup.status.lastError ?? 'engine failed')) }
      }
      sup.on('status', check)
      check()
    })
  })

  const scenarios = BUILTINS.filter(({ name }) => name === 'balanced_hover' || name === 'takeoff_hold_land')
  it.each(DRONE_PRESETS.flatMap((p) => scenarios.map((s) => [p.name, s.name, p, s] as const)))('%s passes %s', async (_p, _s, preset, info) => {
    const { gate } = build(preset)
    const input = scenarioRunInput(gate, info, { payloadMassKg: null, comOffsetM: null })
    if (!input) throw new Error('No scenario input')
    const result = await scenarioRun(sup, input)
    if (!result.ok) throw new Error(result.error.message)
    if (info.name === 'balanced_hover') {
      const throttle = result.data.report.meanThrottle
      const mean = throttle.reduce((sum, value) => sum + value, 0) / throttle.length
      console.log(`${preset.id} mean hover throttle ${(100 * mean).toFixed(2)}%`)
    }
    const failed = result.data.report.checks.filter((c) => !c.passed)
    expect(result.data.report.endReason).toBe('duration')
    expect(failed).toEqual([])
    expect(result.data.report.passed).toBe(true)
  }, 120_000)
})
