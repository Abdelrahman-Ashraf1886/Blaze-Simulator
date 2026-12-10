/**
 * Ready-to-fly presets: each builds a valid, fully linked and wired assembly from the
 * catalog that opens the flight gate with no workshop findings, and a real engine flies it.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import seed from '../../database/seed/components.v1.json'
import type { Component, QuantityValue } from '../../electron/ipc/component-fields'
import { saveAssemblySchema } from '../../electron/ipc/schemas'
import { loadBuiltIns } from '../../electron/main/components/seed'
import { openDatabase } from '../../electron/main/db/database'
import { createRepositories } from '../../electron/main/db/repositories'
import { scenarioRun } from '../../electron/main/engine/scenario-run'
import { EngineSupervisor } from '../../electron/main/engine/supervisor'
import { conditionsOf, enginePayload, flightGate } from '../../src/features/flight/readiness'
import { toSI } from '../../src/domain/units'
import { mnProp } from '../../src/features/projects/preset-definitions'
import { DRONE_PRESETS, presetAssembly, presetEstimates, type DronePreset } from '../../src/features/projects/presets'
import mn3110Physics from '../../src/three/catalog/mn3110.physics.json'
import { BUILTINS, scenarioRunInput } from '../../src/features/scenarios/scenarios'
import { allFindings } from '../../src/features/workshop/findings'
import { KIND_CATEGORIES, type ComponentIndex } from '../../src/features/workshop/links'
import { buildFrame } from '../../src/three/frame-geometry'

const components: ComponentIndex = Object.fromEntries((seed.components as unknown as Component[]).map((c) => [c.id, c]))

function build(preset: DronePreset) {
  let n = 0
  const doc = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components, () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`)
  const geo = buildFrame(preset.frameType, doc.frame, doc.motors)
  return { doc, geo, gate: flightGate(enginePayload(doc, geo, components, {}, {}), conditionsOf(doc)) }
}

describe('ready drone presets', () => {
  it.each(DRONE_PRESETS.map((p) => [p.name, p] as const))('%s is valid, linked, wired, checked clean and ready to fly', (_name, preset) => {
    const { doc, geo, gate } = build(preset)
    expect(doc.parts).toHaveLength(4 * 2 + preset.parts.length)
    for (const part of doc.parts) {
      const c = components[part.componentId!]
      expect(c, part.name).toBeDefined()
      expect(KIND_CATEGORIES[part.kind]).toContain(c!.category)
      // Every value the preset adds is marked as the user's estimate.
      for (const spec of Object.values(part.overrides ?? {})) expect(spec).toMatchObject({ source: 'user', condition: expect.stringMatching(/^Preset estimate/) })
    }
    // The assembly-level estimates have no condition field: the dialog lists each value.
    const listed = presetEstimates(preset).join(' ')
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
    expect(doc.wires?.length).toBeGreaterThan(0)
    expect(saveAssemblySchema.safeParse({ ...doc, projectId: '00000000-0000-4000-8000-000000000000', baseRevision: 0 }).error).toBeUndefined()
    expect(allFindings(doc, geo, components, 10)).toEqual([])
    expect(gate.ok ? [] : gate.blockers.map((b) => b.id)).toEqual([])
  })

  it('an unknown propeller gets only the bore', () => {
    const overrides = mnProp('unknown-propeller')
    expect(overrides.boreDiameter).toBeDefined()
    expect(overrides.momentOfInertia).toBeUndefined()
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
      expect(allFindings(saved, geo, library, 10)).toEqual([])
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
    const failed = result.data.report.checks.filter((c) => !c.passed)
    expect(result.data.report.endReason).toBe('duration')
    expect(failed).toEqual([])
    expect(result.data.report.passed).toBe(true)
  }, 120_000)
})
