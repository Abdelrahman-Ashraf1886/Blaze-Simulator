import { TWIN_WORLDS } from '../../src/domain/twin-worlds'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
/**
 * 4.9 part B: running the scenarios from the app. The protocol schemas check what is sent and what the engine
 * answers; the IPC handler validates everything before the engine and passes its refusals through; and a real
 * engine flies a built-in through the same handler (the engine's own tests fly every built-in).
 */
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { Quaternion, Vector3 } from 'three'
import physics from '../../database/reference/physics.v1.json'
import seed from '../../database/seed/components.v1.json'
import type { Component } from '../../electron/ipc/component-fields'
import type { AssemblyDocument, FlightSensorsDoc, IpcResult, ObstacleDoc, StepTestInput } from '../../electron/ipc/contract'
import {
  BodyDragSchema,
  BUILTIN_SCENARIO_NAMES,
  FlightSessionStartParamsSchema,
  FlightSessionStepParamsSchema,
  PropulsionDefinitionSchema,
  VehicleDefinitionSchema,
  MAX_SESSION_STEPS,
  ScenarioReportSchema,
  ScenarioRunParamsSchema,
  ScenarioRunResultSchema,
  type Scenario,
  type ScenarioRunResult,
  type FlightSessionStepParams,
} from '../../electron/main/engine/protocol'
import { dropTest, type EngineForDropTest } from '../../electron/main/engine/drop-test'
import { flightStart, flightStartSchema, flightStep } from '../../electron/main/engine/flight-session'
import { scenarioRun, scenarioRunSchema, type EngineForScenario } from '../../electron/main/engine/scenario-run'
import { stepTest } from '../../electron/main/engine/step-test'
import { EngineSupervisor, MAX_ENGINE_REPLY_BYTES } from '../../electron/main/engine/supervisor'
import { lowestPoint } from '../../src/domain/collisions'
import { RECOMMENDED_STEP_METRICS_OPTIONS, stepMetrics } from '../../src/domain/step-response'
import { noiseDensityToSampleSigma, resolveSensorSpecs } from '../../src/domain/sensor-specs'
import { buildSensorPayload, type SensorPayload } from '../../src/domain/sensors'
import { toSI } from '../../src/domain/units'
import { thrustFactor, thrustFactorReadout } from '../../src/domain/thrust-curve'
import { damageForFlight } from '../../src/features/flight/EngineFlightSource'
import { damageConfig } from '../../src/features/workshop/damage-input'
import { enginePayload, flightGate, terrainLandingWarning } from '../../src/features/flight/readiness'
import { px4GyroDefaults, sensorSources } from '../../src/features/flight/sensors/settings'
// @ts-expect-error The Node tsconfig omits JSX. Vitest applies the Vite React transform.
import { FlightSetup } from '../../src/features/flight/FlightSetup'
// @ts-expect-error The Node tsconfig omits JSX. Vitest applies the Vite React transform.
import { ScenarioCard } from '../../src/features/scenarios/ScenariosPage'
import { BUILTINS, NO_ENTRIES, scenarioRequest, scenarioRunInput } from '../../src/features/scenarios/scenarios'
import { measuredSamples, stepTestInput } from '../../src/features/tuning/step-test-input'
import { maxThrust } from '../../src/features/flight/indicators'
import { addModelPart, addPart, deletePart, updatePart, type AttachTarget } from '../../src/features/workshop/assembly-ops'
import { effectiveShape } from '../../src/features/workshop/links'
import { placeClear, reseat } from '../../src/features/workshop/placement'
import { buildFrame } from '../../src/three/frame-geometry'

// The 4.7 test quad (engine-core's test motor, not a catalogue part): 1 kg on 0.15 m arms, as the sidecar tests fly it.
const A = 0.15
const mount = (id: string, x: number, y: number, spin: 'cw' | 'ccw') => ({ partId: id, position: [x, y, 0], thrustAxis: [0, 0, 1], spin })
const quad = {
  vehicle: {
    version: 1,
    parts: [{ partId: 'body', massKg: 1, com: [0, 0, 0], inertia: [0.01, 0.01, 0.02, 0, 0, 0], pose: { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }, shape: { type: 'box', halfExtents: [0.05, 0.05, 0.02] } }],
    motors: [mount('m1', A, -A, 'ccw'), mount('m2', -A, A, 'ccw'), mount('m3', A, A, 'cw'), mount('m4', -A, -A, 'cw')],
    totalMassKg: 1, com: [0, 0, 0], inertia: [0.01, 0.01, 0.02, 0, 0, 0], missingMass: [],
  },
  propulsion: {
    version: 1,
    motors: ['m1', 'm2', 'm3', 'm4'].map((partId) => ({ partId, kvRadPerSV: 100, resistanceOhm: 0.1, noLoadCurrentA: 0.5, thrustCoefNs2: 2e-5, torqueCoefNms2: 1e-7, inertiaKgM2: 2e-5, referenceDensityKgM3: 1.225 })),
    battery: { openCircuitVoltageV: 10, internalResistanceOhm: 0.01, capacityC: 18720 },
  },
  aero: { cdBody: [1, 1, 1], areaM2: [0.01, 0.01, 0.01] },
}
const config = { airDensityKgM3: 1.225, cutoff: { type: 'chargeMah', value: 1000 } }
const hover = { type: 'builtin', name: 'balanced_hover' }
const request = (over: Record<string, unknown> = {}) => ({ ...quad, scenario: hover, config, ...over })

// Headless copy of the 4.9 catalogue quad and its user entries in
// tests/e2e/scenarios.spec.ts:33–65,104,115,142,164.
function catalogueAssembly() {
  const named = (name: string) => (seed.components as unknown as Component[]).find((c) => c.name === name)!
  const motor = named('MN3110 KV470')
  const prop = named('P13*4.4 CF propeller')
  const battery = named('Tattu G-Tech 5200mAh 4S 35C')
  const components = {
    [motor.id]: { ...motor, specs: { ...motor.specs,
      rotorInertia: { value: 150, unit: 'g·cm²', source: 'measured', condition: 'bifilar pendulum, bell and shaft' },
      referenceDensity: { value: 1.225, unit: 'kg/m³', source: 'user', condition: 'bench air, as stated by the user' },
    } },
    [prop.id]: prop,
    [battery.id]: { ...battery, specs: { ...battery.specs,
      internalResistance: { value: 12, unit: 'mΩ', source: 'measured', condition: '4-wire AC, 1 kHz, 25 °C' },
    } },
  } satisfies Record<string, Component>
  const frame = { motorDiagonal: 0.55, armWidth: 0.02, armThickness: 0.004, plateSize: 0.12 } // flat: saved hashes were taken with one plate level with the arms
  const geo = buildFrame('quad-x', frame)
  const frameTop = geo.plates.find(({ id }) => id === 'plate-top')!.position[2]
  let doc: AssemblyDocument = {
    frame, frameMass: { valueKg: 0.3, source: 'user' }, motors: {}, parts: [],
    bodyDrag: { cd: [1.1, 1.1, 1.1], source: 'user' }, // FrameEditor.tsx:90–95
    environment: { ground: { friction: 0.6, restitution: 0.1 }, obstacles: [] },
  }
  const attach = (kind: 'motor' | 'propeller' | 'battery', target: AttachTarget, id: string, componentId: string) => {
    const added = addPart(doc, kind, target, frameTop, id, {}, (part) => effectiveShape(part, components))
    const placed = placeClear(added.doc, geo, id, components, {})
    if (!placed.ok) throw new Error(placed.reason)
    doc = reseat(placed.doc, updatePart(placed.doc, id, { componentId }), geo, id, components, {})
    const linked = placeClear(doc, geo, id, components, {})
    if (linked.ok) doc = linked.doc
  }
  for (const mount of geo.motors) {
    attach('motor', { kind: 'mount', id: mount.id }, mount.id, motor.id)
    attach('propeller', { kind: 'part', id: mount.id }, `prop-${mount.number}`, prop.id)
  }
  attach('battery', { kind: 'none' }, 'battery', battery.id)
  return { doc, geo, components, prop }
}

const conditions = { ambientAltitudeM: 0, temperatureC: null, cutoffType: 'voltageV', cutoffValue: 12 } as const

it('uses a mounted board once for trim, maximum thrust and flight, and drops it on removal', () => {
  const { doc, geo, components } = catalogueAssembly()
  const asset = {
    id: 'c'.repeat(64), filename: 'board.glb', format: 'glb' as const, bytes: 1, triangles: 12,
    bounds: { min: [0, 0, 0] as [number, number, number], max: [0.04, 0.0016, 0.02] as [number, number, number] }, importedAt: '', warnings: [],
  }
  const assets = { [asset.id]: asset }
  const added = addModelPart(doc, asset, { kind: 'payload', units: 'm', upAxis: 'y' }, { kind: 'none' }, 0.01, assets)
  const assembly = updatePart(added.doc, added.part.id, { mass: { valueKg: 0.005, source: 'user' } })
  const boardFeed = {
    partId: added.part.id, assetId: asset.id, resistanceOhm: 0.014778, tempC: 20,
    positivePad: 'J1.1', returnPad: 'J1.2', outputPositivePad: 'J2.1', outputReturnPad: 'J2.2',
  }
  const saved = { ...assembly, boardFeed }
  const baseline = enginePayload(assembly, geo, components, assets)
  const active = enginePayload(saved, geo, components, assets)
  if (!baseline.ok || !active.ok) throw new Error(JSON.stringify([baseline, active]))
  const normal = baseline.payload.propulsion
  const powered = PropulsionDefinitionSchema.parse(active.payload.propulsion)
  expect(powered).toEqual({ ...normal, boardResistanceOhm: boardFeed.resistanceOhm })
  expect(active.payload.thrustFit).not.toEqual(baseline.payload.thrustFit)
  const withBoard = maxThrust(active.payload.propulsion, 1.225, 1)
  expect(withBoard.totalThrustN).toBeLessThan(maxThrust(normal, 1.225, 1).totalThrustN)
  expect(withBoard.packVoltageV).toBeCloseTo(normal.battery.openCircuitVoltageV - withBoard.packCurrentA * 0.012, 9)
  expect(deletePart(saved, boardFeed.partId).boardFeed).toBeUndefined()
  const outputs = [...geo.motors].reverse().map(m => ({ mountId: m.id, positivePad: m.id + '+', returnPad: m.id + '-' }))
  const portsOhm = outputs.map((_, i) => outputs.map((_, j) => i === j ? .01 + i * .005 : .004))
  const taps = { partId: added.part.id, assetId: asset.id, tempC: 20, positivePad: 'in+', returnPad: 'in-', outputs, portsOhm }
  const separate = enginePayload({ ...assembly, boardFeed: taps }, geo, components, assets)
  if (!separate.ok) throw new Error(JSON.stringify(separate))
  const drive = PropulsionDefinitionSchema.parse(separate.payload.propulsion)
  expect(drive.boardPortsOhm).toEqual(portsOhm.map(row => [...row].reverse()).reverse())
  expect(drive.boardResistanceOhm).toBeUndefined()
  expect(separate.payload.thrustFit).not.toBeNull()
  expect(separate.payload.thrustFit).not.toEqual(baseline.payload.thrustFit)
  expect(maxThrust(drive, 1.225, 1).totalThrustN).toBeLessThan(maxThrust(normal, 1.225, 1).totalThrustN)
  expect(PropulsionDefinitionSchema.safeParse({ ...powered, boardPortsOhm: portsOhm }).success).toBe(false)
  expect(PropulsionDefinitionSchema.safeParse({ ...normal, boardPortsOhm: [[1, 0], [0, 1]] }).success).toBe(false)
  expect(enginePayload({ ...assembly, boardFeed: { ...taps, outputs: outputs.slice(1) } }, geo, components, assets).ok).toBe(false)
  expect(enginePayload({ ...saved, parts: doc.parts }, geo, components, assets).ok).toBe(false)
  expect(PropulsionDefinitionSchema.safeParse({ ...powered, boardResistanceOhm: 0 }).success).toBe(false)
  const boardThermal = { solvedTempC: 20, ambientC: 25, thermalResistanceKPerW: 25, heatCapacityJPerK: 2.6 }
  const heated = (extra: object) => PropulsionDefinitionSchema.safeParse(extra).success
  expect(heated({ ...powered, boardThermal })).toBe(true)
  expect(heated({ ...drive, boardThermal })).toBe(true)
  expect(heated({ ...normal, boardThermal })).toBe(false)
  expect(heated({ ...powered, boardThermal: { ...boardThermal, heatCapacityJPerK: 0 } })).toBe(false)
  expect(heated({ ...powered, boardThermal: null })).toBe(false)
})

it('renders the Damage switch on by default and reflects an explicit off setting', () => {
  const markup = (damage?: boolean) => renderToStaticMarkup(createElement(FlightSetup, {
    conditions: { ...conditions, ...(damage === undefined ? {} : { damage }) },
    onChange: vi.fn(), blockers: [], locked: false, sensorSources: sensorSources([], {}), sensorMountOf: () => undefined,
  })).match(/<input[^>]*role="switch"[^>]*>/)?.[0]
  expect(markup()).toContain('checked=""')
  expect(markup(false)).toMatch(/role="switch"/)
  expect(markup(false)).not.toContain('checked=""')
})

describe('saved sensor payloads', () => {
  // The headless catalogue quad above and the step fixture from engine-core/src/step_test/tests.rs:40–47.
  const test: StepTestInput['test'] = {
    step: { type: 'rate', axis: 'roll', amplitudeRadps: Math.PI / 18 }, holdS: 1, durationS: 10, decimationSteps: 10,
  }
  const entries = { payloadMassKg: null, comOffsetM: null }
  const library = (seed.components as unknown as Component[]).find(({ name }) => name === 'Pixhawk 6C')!
  const { doc, geo, components } = catalogueAssembly()
  const part = addPart(doc, 'flight-controller', { kind: 'none' }, geo.plates.find(({ id }) => id === 'plate-top')!.position[2], 'fc').part
  const linked = { ...part, componentId: library.id }
  const build = { ...doc, parts: [...doc.parts, linked] }
  const catalog = { ...components, [library.id]: library }
  const settings = {
    seed: 1, gyro: { bias: null, randomWalk: null, range: null, delayMs: null, vibrationSigma: null },
    accelerometer: null, gps: null, barometer: null, gyroFilters: px4GyroDefaults(),
  } as const

  it.each([null, 'off', 'recorded', 'flyOnGyro'] as const)('uses the same %s sensor payload for every entry point', (mode) => {
    const sensors = mode === null ? null : { ...settings, mode }
    const active = mode === 'recorded' || mode === 'flyOnGyro'
    const flight = { ...conditions, sensors }
    const saved = { ...build, flight }
    const expected = buildSensorPayload(resolveSensorSpecs(build, catalog), active
      ? { ...settings, flightControllerPartId: linked.id, flyOnGyro: mode === 'flyOnGyro' } : null, flight)
    expect(expected.missing).toEqual([])

    const liveAndScenario = flightGate(enginePayload(saved, geo, catalog, {}, {}), flight)
    const tuning = flightGate(enginePayload(saved, geo, catalog, {}), flight)
    if (!liveAndScenario.ok || !tuning.ok) throw new Error('Fixture should be ready')
    const scenario = scenarioRunInput(liveAndScenario, BUILTINS[0]!, entries)!
    const step = stepTestInput(tuning, test, {})!
    for (const request of [liveAndScenario.input, scenario.config, step.config]) {
      if (active) expect(request.sensors).toEqual(expected.payload)
      else expect(request).not.toHaveProperty('sensors')
    }
    if (!active) expect(liveAndScenario).toStrictEqual(flightGate(enginePayload(build, geo, catalog, {}, {}), conditions))
  })

  it('blocks each run at the specific fields and asks which controller when several exist', () => {
    const flight = { ...conditions, sensors: {
      mode: 'flyOnGyro', gyro: { range: null }, accelerometer: {}, gps: null, barometer: null,
    } satisfies FlightSensorsDoc }
    const saved = { ...build, parts: [...build.parts, { ...linked, id: 'second-fc' }], flight }
    const ids = [
      'flightControllerPartId', 'seed', 'gyro-noiseSigma', 'gyro-vibrationSigma', 'gyro-bias', 'gyro-randomWalk', 'gyro-delayMs',
      'flyOnGyro-gyroCutoffHz', 'flyOnGyro-dgyroCutoffHz', 'flyOnGyro-notch0-frequencyHz', 'flyOnGyro-notch1-frequencyHz',
      'accelerometer-noiseSigma', 'accelerometer-vibrationSigma', 'accelerometer-bias', 'accelerometer-randomWalk',
      'accelerometer-delayMs', 'accelerometer-range', 'accelerometer-mountPositionM',
    ].map((id) => `flight-sensor-${id}`)
    for (const environment of [undefined, {}]) {
      const gate = flightGate(enginePayload(saved, geo, catalog, {}, environment), flight)
      if (gate.ok) throw new Error('Missing sensor entries should block the run')
      expect(gate.blockers.map(({ link }) => link)).toEqual(ids.map((elementId) => ({ to: 'flight-field', elementId })))
      expect(scenarioRunInput(gate, BUILTINS[0]!, entries)).toBeNull()
      expect(stepTestInput(gate, test, {})).toBeNull()
    }
  })
})

function catalogueQuad() {
  const { doc, geo, components } = catalogueAssembly()
  const gate = flightGate(enginePayload(doc, geo, components, {}), conditions)
  if (!gate.ok) throw new Error(gate.blockers.map(({ id }) => id).join(', '))
  return gate
}

const grid = { rows: 2, columns: 2, cellSizeM: 2, cornerM: [-2, -2] as [number, number], heightsM: new Float64Array([3, 5, 1, 3]) }
const terrain = { assetId: 'slope', friction: 0.4, restitution: 0.2 }
const cylinder = {
  id: 'column', name: 'Column', type: 'cylinder',
  center: [2, 3, 4], yaw: 0, friction: 0.2, restitution: 0.3, radius: 0.25, height: 0.5,
} satisfies ObstacleDoc

describe('saved environment payloads', () => {
  it('shows a non-blocking terrain landing warning only above the friction limit', () => {
    const { doc, geo, components } = catalogueAssembly()
    const info = BUILTINS.find(({ name }) => name === 'terrain')!
    // Same 45° plane as the catalogue placement fixture.
    const heightsM = new Float64Array([0, Math.SQRT2, -Math.SQRT2, 0])
    for (const friction of [0.4, 1]) {
      doc.environment = { ground: { friction: null, restitution: null }, terrain: { ...terrain, friction }, obstacles: [] }
      const payload = enginePayload(doc, geo, components, {}, { terrain: { id: terrain.assetId, grid: { ...grid, heightsM } } })
      const gate = flightGate(payload, conditions)
      const runnable = scenarioRunInput(gate, info, NO_ENTRIES) !== null
      expect(gate.ok).toBe(true)
      expect(runnable).toBe(true)
      const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ScenarioCard, {
        info, entries: NO_ENTRIES, onEntries: vi.fn(), payload, landingWarning: terrainLandingWarning(payload),
        run: undefined, runnable, busy: false, runBlock: null, projectId: terrain.assetId, onRun: vi.fn(),
      })))
      if (friction === 0.4) {
        expect(html).toContain('scenario-terrain-landing-warning')
        expect(html).toContain('45.0°. With friction 0.4, the limit for staying put is 21.8°.')
      } else {
        expect(html).not.toContain('scenario-terrain-landing-warning')
      }
      expect(html).not.toContain('disabled=""')
    }
  })

  it('starts the Alamein payload 10 m in front of Engineering with the original gear height', () => {
    const { doc, geo, components } = catalogueAssembly()
    const { environment, spawnXYM } = TWIN_WORLDS.alamein
    const start = flightGate(enginePayload({ ...doc, environment }, geo, components, {}, { spawnXYM }), conditions)
    if (!start.ok) throw new Error('Unexpected Alamein start rejection')
    expect(start.input.startPositionM).toEqual([437.76407, 99.96612, catalogueQuad().input.startPositionM[2]])
    expect(start.input.environment?.obstacles).toHaveLength(1240)
  })

  it('preserves legacy flight and free-space built-in payloads', () => {
    const { doc, geo, components } = catalogueAssembly()
    const old = catalogueQuad()
    const next = flightGate(enginePayload(doc, geo, components, {}, {}), conditions)
    expect(next).toStrictEqual(old)
    expect(scenarioRunInput(next, BUILTINS[0]!, { payloadMassKg: null, comOffsetM: null })).toStrictEqual({
      vehicle: old.input.vehicle, propulsion: old.input.propulsion, aero: old.input.aero, scenario: hover,
      config: { airDensityKgM3: old.input.airDensityKgM3, cutoff: old.input.cutoff, thrustModelFactor: thrustFactor(old.thrustFit) },
    })
  })

  it('builds wind, slot radii, terrain and shapes and requests ground placement', () => {
    const { doc, geo, components } = catalogueAssembly()
    const saved: AssemblyDocument = {
      ...doc,
      environment: { ground: { friction: null, restitution: null }, terrain, obstacles: [cylinder] },
      flight: { ...conditions, wind: { kind: 'wind', fromDeg: 90, mean: { kind: 'constant', speedMps: 3.5 }, gust: { kind: 'none' } }, groundEffect: true },
    }
    const gate = flightGate(enginePayload(saved, geo, components, {}, { terrain: { id: terrain.assetId, grid } }), conditions)
    if (!gate.ok) throw new Error(JSON.stringify(gate.blockers))
    const wind = { fromDeg: 90, mean: { kind: 'constant', speedMps: 3.5 }, gust: null }
    // The T-Motor P13*4.4 catalogue entry states 13 in diameter.
    const radii = geo.motors.map(() => 13 * 0.0254 / 2)
    expect(gate.input).toMatchObject({
      wind, groundEffect: radii,
      environment: { ground: null, terrain: { heightsM: [3, 5, 1, 3], friction: 0.4, restitution: 0.2 }, obstacles: [{ type: 'cylinder', radius: 0.25, height: 0.5 }] },
    })
    expect(flightStartSchema.parse(gate.input)).toStrictEqual(gate.input)
    expect(gate.input).toMatchObject({ startPositionM: [0, 0, 0], startClearanceM: 0 })
    const free = scenarioRunInput(gate, BUILTINS[0]!, { payloadMassKg: null, comOffsetM: null })
    expect(free?.config).toMatchObject({ wind, groundEffect: radii })
    expect(free?.config).not.toHaveProperty('environment')
    expect(free?.config).not.toHaveProperty('startPositionM')
    expect(free?.config).not.toHaveProperty('startClearanceM')

    saved.flight = { ...conditions, wind: { kind: 'none' }, groundEffect: false }
    const calm = flightGate(enginePayload(saved, geo, components, {}, { terrain: { id: terrain.assetId, grid } }), conditions)
    expect(calm).toMatchObject({ ok: true, input: { wind: null } })
    if (calm.ok) expect(calm.input).not.toHaveProperty('groundEffect')
  })

  it('passes terrain and shapes through the drop-test handler', async () => {
    const { doc, geo, components } = catalogueAssembly()
    doc.environment = { ground: { friction: null, restitution: null }, terrain, obstacles: [cylinder] }
    const result = enginePayload(doc, geo, components, {}, { terrain: { id: terrain.assetId, grid } })
    if (!result.ok) throw new Error(JSON.stringify(result.blockers))
    const { environment, startPositionM } = result.payload
    const startClearanceM = 0.2
    const startZM = 3 + startClearanceM
    const runSim = vi.fn<EngineForDropTest['runSim']>(async () => ({
      steps: 2000, dtS: 0.001, durationS: 2, gravityMps2: 9.80665, startZM,
      state: { steps: 2000, timeS: 2, positionM: [0, 0, 3], quaternion: [0, 0, 0, 1],
        comM: [0, 0, 3], linearVelocityMps: [0, 0, 0], angularVelocityRadps: [0, 0, 0], angularVelocityBodyRadps: [0, 0, 0] },
      stateHash: '0123456789abcdef', contacts: [], contactsDropped: 0,
    }))
    const r = await dropTest({ loadVehicle: async () => ({
      valid: true, partCount: 1, motorCount: 4, totals: { massKg: 1, com: [0, 0, 0], inertia: [1, 1, 1, 0, 0, 0] }, missingMass: [],
    }), runSim }, { vehicle: quad.vehicle, environment, startPositionM, startClearanceM, durationS: 2 })
    expect(runSim).toHaveBeenCalledExactlyOnceWith({ environment, startPositionM, startClearanceM, durationS: 2 })
    expect(r).toMatchObject({ ok: true, data: { startZM } })
  })

  it('lists unset values, a missing radius and a pending or failed terrain load', () => {
    const { doc, geo, components, prop } = catalogueAssembly()
    doc.environment = { ground: { friction: null, restitution: null }, terrain, obstacles: [] }
    doc.flight = { ...conditions, groundEffect: null, wind: null }
    const waiting = enginePayload(doc, geo, components, {}, {})
    expect(waiting).toMatchObject({ ok: false, blockers: expect.arrayContaining([
      expect.objectContaining({ id: 'terrain-grid', detail: expect.stringContaining('Loading') }),
      expect.objectContaining({ id: 'wind-setting' }), expect.objectContaining({ id: 'ground-effect' }),
    ]) })
    doc.flight = { ...conditions, groundEffect: true }
    const specs = { ...prop.specs }
    delete specs.diameter
    const failed = enginePayload(doc, geo, { ...components, [prop.id]: { ...prop, specs } }, {}, { terrain: { id: terrain.assetId, error: 'File missing' } })
    expect(failed).toMatchObject({ ok: false, blockers: expect.arrayContaining([
      expect.objectContaining({ id: 'terrain-grid', detail: expect.stringContaining('File missing') }),
      expect.objectContaining({ label: 'Ground effect', detail: expect.stringContaining('Diameter') }),
    ]) })
    const outside = enginePayload(doc, geo, components, {}, { terrain: { id: terrain.assetId, grid: { ...grid, cornerM: [0, 0] } } })
    expect(outside).toMatchObject({ ok: true, payload: { startClearanceM: 0 } })
  })
})

const holdLevel: Scenario = {
  name: 'hold', durationS: 1, modifications: [{ type: 'payload', partId: 'p', massKg: 0.1, positionM: [0, 0, 0], boxSizeM: null }, { type: 'shiftPart', partId: 'body', deltaM: [0, 0, 0] }],
  script: [{ fromS: 0, attitude: { type: 'euler', roll: 0, pitch: 0, yaw: 0 }, yawRateRadps: 0, zM: null, zVelocityMps: 0 }, { fromS: 0.5, attitude: { type: 'quaternion', xyzw: [0, 0, 0, 1] }, yawRateRadps: 0, zM: 0.1, zVelocityMps: 0 }],
  checks: [
    { type: 'altitude', afterS: 0.5, toleranceM: 0.02 }, { type: 'attitude', afterS: 0.5, maxDeg: 1 }, { type: 'noSustainedSaturation', afterS: 0.5, maxDurationS: 0.01 },
    { type: 'saturationObserved', afterS: 0 }, { type: 'attitudeLost', afterS: 0, aboveDeg: 30 }, { type: 'cannotClimb', afterS: 0, minThrottle: 0.9 },
    { type: 'hoverThrottle', afterS: 0.5, min: 0.4, max: 0.6 }, { type: 'rateTrim', afterS: 0.5, axis: 1, expected: 0, tolerance: 0.001 },
    { type: 'thrustBalance', afterS: 0.5, weights: [1, 1, 1, 1], expectedN: 9.8, toleranceN: 0.1 },
  ],
}
const validCustom = holdLevel

describe('the scenario.run request schema', () => {
  const ok = (v: unknown) => ScenarioRunParamsSchema.safeParse(v).success
  const params = (over: Record<string, unknown> = {}): unknown => ({ scenario: hover, config, ...over })

  it('takes every built-in with its own parameter, and a full scenario', () => {
    for (const name of BUILTIN_SCENARIO_NAMES) expect(ok(params({ scenario: { type: 'builtin', name } })), name).toBe(true)
    expect(ok(params({ scenario: { type: 'builtin', name: 'payload', massKg: 0.5 } }))).toBe(true)
    expect(ok(params({ scenario: { type: 'builtin', name: 'com_offset', offsetM: -0.02 } }))).toBe(true)
    expect(ok(params({ scenario: { type: 'custom', scenario: validCustom } }))).toBe(true)
  })
  it('takes a voltage or charge cut-off, gains, and a ground with its start', () => {
    expect(ok(params({ config: { ...config, cutoff: { type: 'voltageV', value: 9 } } }))).toBe(true)
    expect(ok(params({ config: { ...config, gains: { MC_ROLL_P: 7 } } }))).toBe(true)
    expect(ok(params({ config: { ...config, environment: { ground: { friction: 0.5, restitution: 0 }, obstacles: [] }, startPositionM: [0, 0, 0.02] } }))).toBe(true)
  })
  it('refuses what the engine would refuse, here first', () => {
    for (const [what, bad] of Object.entries({
      'an unknown built-in': params({ scenario: { type: 'builtin', name: 'spin' } }),
      'a negative payload': params({ scenario: { type: 'builtin', name: 'payload', massKg: -1 } }),
      'a zero payload': params({ scenario: { type: 'builtin', name: 'payload', massKg: 0 } }),
      'a non-numeric offset': params({ scenario: { type: 'builtin', name: 'com_offset', offsetM: '2cm' } }),
      'an unknown scenario field': params({ scenario: { type: 'builtin', name: 'payload', mass: 1 } }),
      'no cut-off': params({ config: { airDensityKgM3: 1.225 } }),
      ...Object.fromEntries([0, 0.5, -1, Number.MAX_SAFE_INTEGER + 1, null].map((sampleEverySteps) => [
        `invalid sampleEverySteps ${sampleEverySteps}`, params({ config: { ...config, sampleEverySteps } }),
      ])),
      'a zero cut-off': params({ config: { ...config, cutoff: { type: 'voltageV', value: 0 } } }),
      'an unknown cut-off type': params({ config: { ...config, cutoff: { type: 'capacity', value: 5 } } }),
      'no air density': params({ config: { cutoff: config.cutoff } }),
      'a zero air density': params({ config: { ...config, airDensityKgM3: 0 } }),
      'an unknown config key': params({ config: { ...config, dtS: 0.002 } }),
      'a lower-case gain name': params({ config: { ...config, gains: { mc_roll_p: 7 } } }),
      'a non-finite start': params({ config: { ...config, startPositionM: [0, 0, Number.NaN] } }),
      'an unknown check': params({ scenario: { type: 'custom', scenario: { ...validCustom, checks: [{ type: 'smooth', afterS: 0 }] } } }),
      'an unknown top-level key': params({ durationS: 5 }),
      'no scenario': { config },
    })) expect(ok(bad), what).toBe(false)
  })
})

describe('the scenario.run result schema', () => {
  const report = {
    name: 'balanced_hover', passed: true,
    checks: [
      { check: { type: 'altitude', afterS: 19, toleranceM: 0.02 }, measured: 0.001, limits: [0, 0.02], passed: true, samples: 1000 },
      { check: { type: 'cannotClimb', afterS: 1, minThrottle: 0.9 }, measured: null, limits: [-1.7976931348623157e308, 0], passed: false, samples: 0 },
    ],
    elapsedS: 20, maxAttitudeErrorDeg: 1.2, finalAltitudeErrorM: null, meanThrottle: [0.5, 0.5], maxThrottle: [0.6, 0.6], firstThrottle: [0.5, 0.5],
    saturatedFraction: 0, chargeUsedMah: 12, endReason: 'duration', finalStateHash: '0123456789abcdef',
  }
  it('takes the report as engine-core serialises it, including a check with no value', () => {
    expect(ScenarioReportSchema.safeParse(report).success).toBe(true)
    expect(ScenarioRunResultSchema.safeParse({ scenario: { ...holdLevel, checks: [] }, report, stateHash: report.finalStateHash }).success).toBe(true)
  })
  it('accepts and validates the scenario damage streams', () => {
    // The I1 obstacle crash fields, with a finite fixture force and limit.
    const damage = [{ timeS: report.elapsedS, partId: 'prop', kind: 'bladeLost', with: 'obstacle:wall', forceN: 5, limitN: 4, detail: {} }]
    const detached = [{ partId: 'arm', positionM: [0, 0, 0], quaternion: [0, 0, 0, 1] }]
    const result = { scenario: { ...holdLevel, checks: [] }, report, stateHash: report.finalStateHash, damage, damageDropped: 1, detached }
    expect(ScenarioRunResultSchema.parse(result)).toEqual(result)
    expect(ScenarioRunResultSchema.safeParse({ ...result, damageDropped: -1 }).success).toBe(false)
    expect(ScenarioRunResultSchema.safeParse({ ...result, detached: [{ ...detached[0], positionM: [0, 0] }] }).success).toBe(false)
  })

  it('refuses a report the engine could not have written', () => {
    for (const bad of [
      { ...report, endReason: 'landed' },
      { ...report, finalStateHash: 'xyz' },
      { ...report, extra: 1 },
      { ...report, checks: [{ ...report.checks[0], limits: [0] }] },
      { ...report, checks: [{ ...report.checks[0], measured: 'n/a' }] },
    ]) expect(ScenarioReportSchema.safeParse(bad)).toHaveProperty('success', false)
  })
})

describe('the scenario IPC handler', () => {
  const result = (over: Partial<ScenarioRunResult> = {}): ScenarioRunResult => ({
    scenario: { ...holdLevel, checks: [] }, report: { name: 'balanced_hover', passed: true, checks: [], elapsedS: 20, maxAttitudeErrorDeg: 0, finalAltitudeErrorM: null, meanThrottle: [], maxThrottle: [], firstThrottle: [], saturatedFraction: 0, chargeUsedMah: 0, endReason: 'duration', finalStateHash: '0123456789abcdef' }, stateHash: '0123456789abcdef', ...over,
  })
  const fake = (over: Partial<EngineForScenario> = {}) => {
    const engine = {
      loadVehicle: vi.fn(async () => ({ valid: true as const, partCount: 1, motorCount: 4, totals: { massKg: 1, com: [0, 0, 0] as [number, number, number], inertia: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number] }, missingMass: [] })),
      runScenario: vi.fn(async () => result()),
      ...over,
    } satisfies EngineForScenario
    return engine
  }
  const err = (r: IpcResult<unknown>) => (r.ok ? null : r.error)

  it('loads the vehicle with its propulsion and runs the scenario, sending exactly what was validated', async () => {
    const engine = fake()
    const r = await scenarioRun(engine, request())
    expect(r).toEqual({ ok: true, data: result() })
    expect(engine.loadVehicle).toHaveBeenCalledWith(quad.vehicle, { propulsion: quad.propulsion, aero: quad.aero })
    expect(engine.runScenario).toHaveBeenCalledWith({ scenario: hover, config })
  })
  it.each([undefined, true, false])('forwards scenario damage with the setup switch %s', async (enabled) => {
    const engine = fake()
    const { doc, geo, components } = catalogueAssembly()
    doc.flight = { ...conditions, ...(enabled === undefined ? {} : { damage: enabled }) }
    const damage = damageForFlight(doc, geo, components, {})
    if (enabled === false) expect(damage).toBeUndefined()
    else {
      expect(damage).toEqual(damageConfig(doc, geo, components).config)
      expect(damage?.propellers).toHaveLength(geo.motors.length)
    }
    const configured = { ...config, ...(damage === undefined ? {} : { damage }) }
    expect((await scenarioRun(engine, request({ config: configured }))).ok).toBe(true)
    expect(engine.runScenario).toHaveBeenCalledWith({ scenario: hover, config: configured })
  })

  it('forwards grounded scripted scenarios with all environment fields', async () => {
    const engine = fake()
    const { doc, geo, components } = catalogueAssembly()
    doc.environment = { ground: { friction: null, restitution: null }, terrain, obstacles: [cylinder] }
    doc.flight = { ...conditions, wind: { kind: 'wind', fromDeg: 90, mean: { kind: 'constant', speedMps: 3.5 }, gust: { kind: 'none' } }, groundEffect: true }
    const gate = flightGate(enginePayload(doc, geo, components, {}, { terrain: { id: terrain.assetId, grid } }), conditions)
    if (!gate.ok) throw new Error(JSON.stringify(gate.blockers))
    const scenario = { type: 'custom', scenario: holdLevel } as const
    const sent = scenarioRequest(gate, scenario, 'saved-environment')
    expect(sent?.config).toStrictEqual({
      airDensityKgM3: gate.input.airDensityKgM3, cutoff: gate.input.cutoff, thrustModelFactor: thrustFactor(gate.thrustFit),
      wind: gate.input.wind, groundEffect: gate.input.groundEffect,
      environment: gate.input.environment, startPositionM: gate.input.startPositionM,
      startClearanceM: 0,
    })
    expect((await scenarioRun(engine, sent)).ok).toBe(true)
    expect(engine.runScenario).toHaveBeenCalledWith({ scenario, config: sent?.config })
  })

  it('refuses a bad request before the engine, naming the field; nothing is filled in', async () => {
    const engine = fake()
    for (const [bad, mentions] of [
      [request({ config: { airDensityKgM3: 1.225 } }), 'config.cutoff'],
      [request({ config: { ...config, airDensityKgM3: 0 } }), 'config.airDensityKgM3'],
      [request({ scenario: { type: 'builtin', name: 'nope' } }), 'scenario'],
      [request({ aero: undefined }), 'aero'],
      [request({ propulsion: undefined }), 'propulsion'],
      [request({ vehicle: { ...quad.vehicle, version: 2 } }), 'vehicle'],
      [{ ...request(), extra: 1 }, 'extra'],
      [null, 'input'],
    ] as const) {
      const e = err(await scenarioRun(engine, bad))
      expect(e?.code).toBe('VALIDATION')
      expect(e?.message, JSON.stringify(mentions)).toContain(mentions)
    }
    expect(engine.loadVehicle).not.toHaveBeenCalled()
    expect(scenarioRunSchema.safeParse(request()).success).toBe(true)
  })
  it('passes the engine’s refusals through with their codes', async () => {
    const refused = fake({ runScenario: vi.fn(async () => { throw new Error('INVALID_SCENARIO: payload needs massKg: the mass added at the CoM, kg') }) })
    expect(err(await scenarioRun(refused, request({ scenario: { type: 'builtin', name: 'payload' } })))?.message).toBe('INVALID_SCENARIO: payload needs massKg: the mass added at the CoM, kg')
    const invalid = fake({ loadVehicle: vi.fn(async () => ({ valid: false as const, errors: [{ path: 'parts[0].massKg', message: 'must be positive' }] })) })
    expect(err(await scenarioRun(invalid, request()))?.message).toMatch(/^The engine refused the vehicle: parts\[0\]\.massKg: must be positive/)
    expect(invalid.runScenario).not.toHaveBeenCalled()
  })
})

// ---- a real engine, through the same handler -----------------------------------------------------------------

const binaryPath = process.env.BLAZE_SCENARIO_REFERENCE_ENGINE ?? join(__dirname, '../../simulation-engine/target/release', process.platform === 'win32' ? 'drone-engine.exe' : 'drone-engine')
const sup = new EngineSupervisor({ binaryPath })
afterAll(() => sup.stop())

// Unmodified catalogue reports from DEVLOG.md (Phase 5.9).
function recordAcceptance(line: string) {
  const path = process.env.BLAZE_SCENARIO_ACCEPTANCE_LOG
  if (path) appendFileSync(path, line + '\n', 'utf8')
}

// Recorded 2026-12-10, when the frame's mass began to follow its drawn outline (frame-mass.ts).
// The Phase 5.9 values in DEVLOG.md used plain boxes.
// Rebuilding 85b0ad0 on Linux x64 reproduces the current release's ten complete
// reports byte for byte. Three offset hashes differ from the Windows build.
// Pick a single reference per target before running the engine.
const linuxX64 = process.platform === 'linux' && process.arch === 'x64'
const legacyHashes: Record<string, readonly [string, string]> = {
  balanced_hover: ['1951fcad4d42e65a', '60681f50eab2b770'],
  payload: ['8c0abd2d8fa4ed44', 'c3fd6a6c9de35501'],
  overweight_payload: ['a01f14f1df4a6202', 'f2fce3488c83b744'],
  com_offset: linuxX64 ? ['3ec6aecb6d558a28', 'f0a82905916cb3b3'] : ['9a9ddfd8a4c23938', '5cb67aa1f8a0e9a6'],
  com_offset_beyond_authority: [linuxX64 ? '0dcf8e48f5dffe18' : 'f749d393723ef594', '0c929d0f635fe553'],
}

describe('a real engine', () => {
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

  it('propagates the optional Alamein field through the live session without changing the next flight', async () => {
    const { doc, geo, components } = catalogueAssembly()
    const { environment, spawnXYM } = TWIN_WORLDS.alamein
    const flight = { ...conditions, groundEffect: true, wind: {
      kind: 'wind', fromDeg: 31, mean: { kind: 'constant', speedMps: 6 }, gust: { kind: 'none' },
    } } as const
    const run = async (gustSeed?: number) => {
      const airflow = gustSeed === undefined ? undefined : { profile: 'alamein-v1' as const, gustSeed }
      const payload = enginePayload({ ...doc, environment, flight }, geo, components, {}, { spawnXYM, airflow })
      const gate = flightGate(payload, flight)
      if (!gate.ok) throw new Error(JSON.stringify(gate.blockers))
      const start = await flightStart(sup, { ...gate.input, controller: { mode: 'position' } })
      if (!start.ok) throw new Error(start.error.message)
      const step = await flightStep(sup, { steps: 1, setpoint: { command: { type: 'takeoff' } } })
      if (!step.ok) throw new Error(step.error.message)
      const loads = step.data.diagnostic.loads
      expect(loads.windInvalid).toBe(false)
      expect(loads.groundEffectStatus).toHaveLength(4)
      return Math.hypot(...loads.windComWorldMps)
    }
    const local = await run(42)
    expect(local).toBeGreaterThan(0)
    expect(local).toBeLessThan(6)
    expect(await run(42)).toBe(local)
    expect(await run(43)).not.toBe(local)
    expect(await run()).toBeCloseTo(6, 10)
  })

  it('starts the catalogue quad grounded on a 45-degree slope and rejects penetration', async () => {
    const { doc, geo, components } = catalogueAssembly()
    doc.environment = { ground: { friction: null, restitution: null }, terrain, obstacles: [] }
    // Sample centres are (±1, ±1) m. The plane z = (x + y) / sqrt(2) has unit slope.
    const heightsM = new Float64Array([0, Math.SQRT2, -Math.SQRT2, 0])
    const payload = enginePayload(doc, geo, components, {}, {
      terrain: { id: terrain.assetId, grid: { ...grid, heightsM } },
    })
    if (!payload.ok) throw new Error(JSON.stringify(payload.blockers))
    const gate = flightGate(payload, conditions)
    if (!gate.ok) throw new Error(JSON.stringify(gate.blockers))
    const input = { ...gate.input, controller: { mode: 'position' } as const }
    const fly = async () => {
      const start = await flightStart(sup, input)
      if (!start.ok) throw new Error(start.error.message)
      const stepped = await flightStep(sup, { steps: 1, setpoint: { command: { type: 'takeoff' } } })
      if (!stepped.ok) throw new Error(stepped.error.message)
      expect(stepped.data.diagnostic.flightLoop).toMatchObject({ takeoffState: 'spoolUp' })
      return { startZM: start.data.diagnostic.state.positionM[2], hash: stepped.data.stateHash }
    }
    const placed = await fly()
    // Rotate the slope normal onto +Z and compute exact support along it.
    const rotate = new Quaternion().setFromUnitVectors(
      new Vector3(-0.5, -0.5, Math.SQRT1_2), new Vector3(0, 0, 1),
    )
    const support = payload.payload.vehicle.parts.map(({ shape, pose }) => ({
      shape,
      position: new Vector3(...pose.position).applyQuaternion(rotate).toArray(),
      quaternion: rotate.clone().multiply(new Quaternion(...pose.quaternion)).toArray(),
    }))
    const expectedZ = -lowestPoint(support) * Math.SQRT2
    expect(placed.startZM).toBeCloseTo(expectedZ, 9)
    expect(placed.startZM).toBeGreaterThan(catalogueQuad().input.startPositionM[2])
    expect(await fly()).toEqual(placed)
    // START_PENETRATION_TOLERANCE_M from engine-core/src/sim.rs.
    const lowered = await flightStart(sup, {
      ...input, startClearanceM: undefined, startPositionM: [0, 0, placed.startZM - 2 * 1e-9],
    })
    expect(err(lowered)?.message).toMatch(/^INVALID_PARAMS: .*inside the ground/)
  })

  it('flies balanced hover and passes, flies it again to the same hash, and refuses with the engine’s codes', async () => {
    const first = await scenarioRun(sup, request())
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.data.report.name).toBe('balanced_hover')
    expect(first.data.report.passed).toBe(true)
    expect(first.data.report.endReason).toBe('duration')
    expect(first.data.report.checks.length).toBeGreaterThan(0)
    expect(first.data.report.checks.every((c) => c.passed && c.measured !== null)).toBe(true)
    expect(first.data.stateHash).toBe(first.data.report.finalStateHash)
    const second = await scenarioRun(sup, request())
    expect(second).toEqual(first)

    const refused = async (over: Record<string, unknown>) => err(await scenarioRun(sup, request(over)))?.message ?? ''
    expect(await refused({ config: { ...config, thrustModelFactor: 0.5, gains: { THR_MDL_FAC: 0 } } }))
      .toMatch(/^INVALID_PARAMS: .*thrustModelFactor and THR_MDL_FAC must agree/)
    expect(await refused({ scenario: { type: 'builtin', name: 'payload' } })).toMatch(/^INVALID_SCENARIO: .*massKg/)
    expect(await refused({ scenario: { type: 'builtin', name: 'payload', massKg: 0.5 }, config: { ...config, gains: { MC_NOPE: 1 } } })).toMatch(/^INVALID_PARAMS: .*unknown PX4 parameter/)
    const noReference = { ...quad.propulsion, motors: quad.propulsion.motors.map((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'referenceDensityKgM3'))) }
    // The schema asks for the density too: a definition without it is refused before the engine.
    expect(await refused({ propulsion: noReference })).toContain('referenceDensityKgM3')
    // After the refusals the engine still flies.
    expect((await scenarioRun(sup, request({ scenario: { type: 'builtin', name: 'payload', massKg: 0.5 } }))).ok).toBe(true)
  }, 60000)

  it('samples legacy and FlightLoop scenarios like live one-step runs, with unchanged reports and hashes', async () => {
    expect(await sup.loadVehicle(
      VehicleDefinitionSchema.parse(quad.vehicle),
      { propulsion: PropulsionDefinitionSchema.parse(quad.propulsion), aero: BodyDragSchema.parse(quad.aero) },
    )).toMatchObject({ valid: true })
    const groundless = { ground: null, obstacles: [] }
    const dtS = 0.001 // engine-core/src/sim.rs:28
    // Switch the held input off the 4- and 10-step boundaries.
    const firstSteps = MAX_SESSION_STEPS - 1
    const durationS = MAX_SESSION_STEPS * dtS
    const transition = firstSteps * dtS
    const base = { name: holdLevel.name, durationS, modifications: [], script: [], checks: [] }
    const level = [0, 0, 0, 1] as const
    const sticks = { forward: 0, right: 0, yawRight: 0, throttle: 0 }
    const cases = [
      {
        scenario: {
          ...base,
          script: [
            { fromS: 0, attitude: { type: 'quaternion', xyzw: level }, yawRateRadps: 0, zM: null, zVelocityMps: 0 },
            { fromS: transition, attitude: { type: 'quaternion', xyzw: level }, yawRateRadps: 0, zM: A, zVelocityMps: 0 },
          ],
        },
        controller: undefined,
        setpoints: [{}, { altitudeM: A }],
      },
      {
        scenario: {
          ...base,
          flightScript: [
            { fromS: 0, command: { type: 'position', ...sticks } },
            { fromS: transition, command: { type: 'hold' } },
          ],
        },
        controller: { mode: 'position' },
        setpoints: [{ sticks }, { command: { type: 'hold' } }],
      },
    ]
    for (const { scenario, controller, setpoints } of cases) {
      const params = ScenarioRunParamsSchema.parse({ scenario: { type: 'custom', scenario }, config })
      const initial = await sup.startFlightSession(FlightSessionStartParamsSchema.parse({
        ...params.config, environment: groundless, controller, sampleEverySteps: 1,
      }))
      expect(initial.samples?.steps).toEqual([0])
      const rows = [...initial.samples!.rows]
      const diagnosticRows = []
      for (let i = 0; i < MAX_SESSION_STEPS; i++) {
        const result = await sup.stepFlightSession(FlightSessionStepParamsSchema.parse({
          steps: 1, setpoint: setpoints[i < firstSteps ? 0 : 1],
        }))
        rows.push(...result.samples!.rows)
        if (result.diagnostic.control) {
          diagnosticRows.push(result.diagnostic.control)
        }
      }

      const unsampled = await sup.runScenario(params)
      expect(unsampled.channels).toBeUndefined()
      expect(unsampled.samples).toBeUndefined()
      for (const sampleEverySteps of [1, 4, 10]) {
        const recorded = await sup.runScenario({ ...params, config: { ...params.config, sampleEverySteps } })
        expect(recorded.report).toEqual(unsampled.report)
        expect(recorded.stateHash).toBe(unsampled.stateHash)
        expect(recorded.channels).toEqual(initial.channels)
        const steps = rows.map((_, i) => i).filter((i) => i % sampleEverySteps === 0)
        expect(recorded.samples).toEqual({ steps, rows: steps.map((i) => rows[i]) })
      }
      if (!controller) {
        const channel = (name: string) => initial.channels!.indexOf(name)
        expect(rows.slice(1).map((row) => row[channel('setpoint.collectiveThrust')]))
          .toEqual(diagnosticRows.map((diagnostic) => diagnostic.collectiveThrust))
        expect(rows.slice(1).map((row) => row[channel('controller.rateIntegral.z')]))
          .toEqual(diagnosticRows.map((diagnostic) => diagnostic.rateIntegral[2]))
      }
    }
  }, 15000)

  it('runs the four FlightLoop acceptance scripts on the catalogue build', async () => {
    const { doc, geo, components } = catalogueAssembly()
    // Explicit catalogue example: 5 m/s is the milestone 6.10 input, not an app default.
    // Bearing from this file's saved-wind fixture; amplitude, length and start from wind/tests.rs:16-18,72.
    doc.flight = { ...conditions, wind: {
      kind: 'wind', fromDeg: 90, mean: { kind: 'constant', speedMps: 5 },
      gust: { kind: 'discrete', amplitudeMps: 8, lengthM: 4, startS: 0 },
    } }
    // Same project grid and 45-degree plane used by the placement test above.
    doc.environment = { ground: { friction: null, restitution: null }, terrain, obstacles: [] }
    const heightsM = new Float64Array([0, Math.SQRT2, -Math.SQRT2, 0])
    const onGrid = (heights: Float64Array) => flightGate(enginePayload(doc, geo, components, {}, {
      terrain: { id: terrain.assetId, grid: { ...grid, heightsM: heights } },
    }), conditions)
    const steep = onGrid(heightsM)
    const plane = flightGate(enginePayload({ ...doc, environment: { ground: { friction: 0.5, restitution: 0 }, obstacles: [] } }, geo, components, {}, {}), conditions)
    for (const info of BUILTINS.filter(({ name }) => !(name in legacyHashes))) {
      const gate = info.name === 'takeoff_hold_land' ? plane : steep
      const input = scenarioRunInput(gate, info, { payloadMassKg: null, comOffsetM: null })
      if (!input) throw new Error(`Catalogue fixture is missing input for ${info.name}`)
      const started = performance.now()
      const result = await scenarioRun(sup, input)
      if (!result.ok) throw new Error(`${info.name}: ${result.error.message}`)
      if (info.name === 'gust') {
        // DEVLOG.md:66?73 uses this 60 s run. Measure the raw compact reply at
        // the protocol's largest sample schedule (ARCHITECTURE.md:49).
        const child = spawn(binaryPath, [], { windowsHide: true })
        const closed = once(child, 'close')
        const stdout = createInterface({ input: child.stdout })
        try {
          const replies = stdout[Symbol.asyncIterator]()
          const { vehicle, propulsion, aero, scenario, config } = input
          child.stdin.write(JSON.stringify({ id: 1, type: 'vehicle.load', vehicle, propulsion, aero }) + '\n')
          expect(JSON.parse((await replies.next()).value as string)).toMatchObject({ ok: true, result: { valid: true } })
          child.stdin.write(JSON.stringify({ id: 2, type: 'scenario.run', scenario, config: { ...config, sampleEverySteps: 1 } }) + '\n')
          const line = (await replies.next()).value as string
          const bytes = Buffer.byteLength(line)
          recordAcceptance(`60 s scenario NDJSON reply: ${bytes} bytes`)
          expect(bytes).toBeLessThan(MAX_ENGINE_REPLY_BYTES)
          const reply = JSON.parse(line) as { ok: boolean; result: ScenarioRunResult }
          expect(reply.ok).toBe(true)
          expect(reply.result.report.elapsedS).toBeCloseTo(60)
          expect(reply.result.report.endReason).toBe('duration')
        } finally {
          stdout.close()
          child.stdin.end()
          await closed
        }
      }
      recordAcceptance(`TIME ${info.name} ${Math.round(performance.now() - started)} ms`)
      const { report, scenario } = result.data
      expect(report.name).toBe(info.name)
      expect(report.endReason).toBe('duration')
      expect(scenario.flightScript?.[0]?.fromS).toBe(0)
      expect(report.flight).toBeDefined()
      // The existing steep project fixture reaches physical touchdown without completing the detector sequence.
      expect(report.passed, info.name).toBe(info.name !== 'terrain')
      if (report.flight?.type === 'takeoffLand') {
        expect(report.flight.touchdownSpeedMps).not.toBeNull()
        expect(report.flight.endedLanded).toBe(info.name !== 'terrain')
      }
      expect(report.finalStateHash).toBe(result.data.stateHash)
      recordAcceptance('ACCEPTANCE ' + JSON.stringify({ name: info.name, passed: report.passed, elapsedS: report.elapsedS, flight: report.flight }))
    }
    // A 5 degree slope (rise over the 2 m between sample centres), well inside the 0.4 friction cone.
    const rise = 2 * Math.tan(5 * Math.PI / 180)
    const gentle = scenarioRunInput(onGrid(new Float64Array([0, rise, 0, rise])), BUILTINS.find(({ name }) => name === 'terrain')!, { payloadMassKg: null, comOffsetM: null })
    const landed = await scenarioRun(sup, gentle!)
    if (!landed.ok) throw new Error(landed.error.message)
    expect(landed.data.report.passed).toBe(true)
    recordAcceptance('GENTLE ' + JSON.stringify({ passed: landed.data.report.passed, flight: landed.data.report.flight }))
  }, 20_000)

  it('returns the catalogue quad from 30 m in 5 m/s wind and lands at home', async () => {
    const { doc, geo, components } = catalogueAssembly()
    // Same constant wind and contact surface as the 6.10 plane fixture above.
    doc.flight = { ...conditions, wind: { kind: 'wind', fromDeg: 90, mean: { kind: 'constant', speedMps: 5 }, gust: null } }
    doc.environment = { ground: { friction: 0.5, restitution: 0 }, obstacles: [] }
    const gate = flightGate(enginePayload(doc, geo, components, {}), conditions)
    if (!gate.ok) throw new Error(JSON.stringify(gate.blockers))
    const started = await flightStart(sup, {
      ...gate.input, controller: { mode: 'position', thrustModelFactor: thrustFactor(gate.thrustFit) },
    })
    if (!started.ok) throw new Error(started.error.message)
    const { dtS, diagnostic } = started.data
    const home = diagnostic.state.comM
    let current = diagnostic
    const advance = async (steps: number, setpoint: FlightSessionStepParams['setpoint']) => {
      const result = await flightStep(sup, { steps, setpoint })
      if (!result.ok) throw new Error(result.error.message)
      expect(result.data.stepsRun).toBe(steps)
      current = result.data.diagnostic
    }
    const value = (key: string) => {
      for (const set of physics.sets) {
        const entry = set.values.find((entry) => entry.key === key)
        if (entry) return entry.value
      }
      throw new Error(`Missing reference for ${key}`)
    }
    const settlingS = 10 // flight_loop/tests.rs:307–316
    const takeoffS = value('MPC_SPOOLUP_TIME') + value('MPC_TKO_RAMP_T') + settlingS
    for (let left = Math.round(takeoffS / dtS); left > 0; left -= MAX_SESSION_STEPS) {
      await advance(Math.min(left, MAX_SESSION_STEPS), { command: { type: 'takeoff' } })
    }
    expect(current.flightLoop).toMatchObject({ autoMode: 'hold', commandFinished: true })

    const distance = () => Math.hypot(current.state.comM[0] - home[0], current.state.comM[1] - home[1])
    const outM = 30
    const xyLimit = value('MPC_XY_VEL_MAX')
    for (let left = Math.round(settlingS / dtS); left > 0 && distance() < outM;) {
      // Reduce the request size near 30 m so RTL starts within one plant step of the target.
      const steps = Math.min(left, MAX_SESSION_STEPS, Math.max(1, Math.floor((outM - distance()) / (xyLimit * dtS))))
      await advance(steps, { sticks: { forward: 1, right: 0, yawRight: 0, throttle: 0 } })
      left -= steps
    }
    expect(distance()).toBeGreaterThanOrEqual(outM)
    expect(distance()).toBeLessThanOrEqual(outM + xyLimit * dtS)

    const states = new Set<string>()
    const returnAlt = value('RTL_RETURN_ALT')
    const returnS = returnAlt / value('MPC_Z_V_AUTO_UP') + outM / value('MPC_XY_CRUISE')
      + returnAlt / value('MPC_LAND_SPEED') + 3 * settlingS
    for (let left = Math.ceil(returnS / dtS); left > 0; left -= MAX_SESSION_STEPS) {
      await advance(Math.min(left, MAX_SESSION_STEPS), { command: { type: 'return' } })
      const state = current.flightLoop?.returnState
      if (!state) throw new Error('Return diagnostic missing')
      states.add(state)
      if (current.flightLoop?.commandFinished) break
    }
    expect([...states]).toEqual(['climb', 'return', 'land', 'landed'])
    expect(current.flightLoop).toMatchObject({ autoMode: 'return', commandFinished: true, landState: { landed: true } })
    const errorM = [distance(), Math.abs(current.state.comM[2] - home[2])]
    recordAcceptance(`RETURN landing errors [XY, Z] m: ${errorM}`)
    // Acceptance limits fixed before running, from flight_loop/tests.rs:303–306.
    expect(errorM[0], `landing errors [XY, Z] m: ${errorM}`).toBeLessThan(0.01)
    expect(errorM[1], `landing errors [XY, Z] m: ${errorM}`).toBeLessThanOrEqual(1.2e-4)
  }, 20_000)

  it('refuses FlightLoop built-ins with missing project inputs', async () => {
    const gate = catalogueQuad()
    const original = scenarioRunInput(gate, BUILTINS[0]!, { payloadMassKg: null, comOffsetM: null })!
    for (const [name, input] of [['wind_hold', 'wind'], ['gust', 'gust'], ['takeoff_hold_land', 'ground plane'], ['terrain', 'terrain grid']] as const) {
      const result = await scenarioRun(sup, { ...original, scenario: { type: 'builtin', name },
        config: name === 'gust' ? { ...original.config, wind: { fromDeg: 90, mean: null, gust: null } } : original.config,
      })
      expect(err(result)?.message).toContain(input)
    }
  })

  it('measures catalogue hover and true roll-rate step response with the datasheet gyro', async () => {
    const gate = catalogueQuad()
    const vehicle = VehicleDefinitionSchema.parse(gate.input.vehicle)
    await sup.loadVehicle(vehicle, {
      propulsion: PropulsionDefinitionSchema.parse(gate.input.propulsion),
      aero: BodyDragSchema.parse(gate.input.aero),
    })
    const refs = physics.sets.find(({ id }) => id === 'sensorFiltersPx4')!.values
    const value = (key: string) => {
      const hz = refs.find((entry) => entry.key === key)?.value
      if (typeof hz !== 'number') throw new Error(`Missing PX4 filter reference ${key}`)
      return hz
    }
    const notch = (index: number) => {
      const frequencyHz = value('IMU_GYRO_NF' + index + '_FRQ')
      return frequencyHz === 0 ? null : { frequencyHz, bandwidthHz: value('IMU_GYRO_NF' + index + '_BW') }
    }
    // 2.8 mdps/√Hz (components.v1.json:25 and phase-7-telemetry.md:81–84).
    const sampleHz = 1000 // phase-7-telemetry.md:43 and engine-core/src/sim.rs:28
    const sigma = noiseDensityToSampleSigma(toSI(2.8, 'mdps/√Hz'), sampleHz)
    const model: SensorPayload = {
      seed: -12, // flight-live.test.ts sensor fixture
      gyro: { noiseSigma: sigma, vibrationSigma: null, bias: null, randomWalk: null, range: null, delaySteps: null },
      accelerometer: null, barometer: null, gps: null,
      flyOnGyro: {
        gyroCutoffHz: value('IMU_GYRO_CUTOFF'), dgyroCutoffHz: value('IMU_DGYRO_CUTOFF'),
        notch0: notch(0), notch1: notch(1),
      },
    }
    // Use the existing 10°/s, 1 s hold, 10 s step (step_test/tests.rs:40–47).
    const holdS = 1
    const durationS = 10
    const amplitudeRadps = Math.PI / 18
    const opts = RECOMMENDED_STEP_METRICS_OPTIONS
    // Acceptance limits fixed before running. True hover rate RMS must be below
    // the raw per-axis sample sigma. Tilt RMS must stay below that rate applied
    // for the one-second hold. The 10–90% rise must fit in one hold interval.
    // Overshoot is reported, not judged (user, 2026-11-25): no PX4 acceptance figure
    // was found (phase-5-flight-control.md, step definitions), and the 10% set before
    // the first run failed with perfect state too (11.8% against 13.2% on the gyro).
    const limits = { rateRms: sigma, tiltRms: sigma * holdS, riseS: holdS }
    const input = stepTestInput(gate, {
      step: { type: 'rate', axis: 'roll', amplitudeRadps }, holdS, durationS, decimationSteps: 10,
    }, {})!
    const rms = (values: number[]) => Math.hypot(...values) / Math.sqrt(values.length)
    const hover = async (noiseSigma: number) => {
      const scenario = {
        type: 'custom', scenario: {
          name: 'Gyro acceptance hover', durationS, modifications: [], checks: [],
          script: [{ fromS: 0, attitude: { type: 'euler', roll: 0, pitch: 0, yaw: 0 }, yawRateRadps: 0, zM: 0, zVelocityMps: 0 }],
        },
      }
      const run = await sup.runScenario(ScenarioRunParamsSchema.parse({
        scenario, config: { ...input.config, sampleEverySteps: 4, sensors: { ...model, gyro: { ...model.gyro!, noiseSigma } } },
      }))
      expect(run.report.endReason).toBe('duration')
      const index = (key: string) => {
        const i = run.channels!.indexOf(key)
        expect(i, key).toBeGreaterThanOrEqual(0)
        return i
      }
      const [qx, qy] = ['x', 'y'].map((axis) => index('state.quaternion.' + axis))
      const rate = ['x', 'y', 'z'].map((axis) => index('state.bodyRates.' + axis))
      const clip = ['x', 'y', 'z'].map((axis) => index('sensor.gyroClipped.' + axis))
      const raw = ['x', 'y', 'z'].map((axis) => index('sensor.gyro.' + axis))
      const motors = vehicle.motors.map((_, i) => index('motor.' + i + '.throttle'))
      const rows = run.samples!.rows.filter((_, i) => run.samples!.steps[i]! / sampleHz >= holdS)
      return {
        tiltRmsRad: rms(rows.map((row) => 2 * Math.asin(Math.min(1, Math.hypot(row[qx!]!, row[qy!]!))))),
        rateRmsRadps: rms(rows.map((row) => Math.hypot(...rate.map((i) => row[i]!)))),
        rawGyroRmsRadps: rms(rows.flatMap((row) => raw.map((i) => row[i]!))),
        motorActivityRms: rms(rows.slice(1).flatMap((row, i) => motors.map((m) => row[m]! - rows[i]![m]!))),
        clipped: rows.reduce((total, row) => total + clip.reduce((n, i) => n + row[i]!, 0), 0),
      }
    }
    const nominal = await hover(sigma)
    // Three orders of magnitude above the datasheet density to make motor
    // activity visible. Leave the sensor range disabled so the noise is observable.
    const excessiveSigma = 1000 * sigma
    const excessive = await hover(excessiveSigma)
    const stepRun = async (sensors: SensorPayload | undefined) => {
      const response = await sup.runStepTest({ test: input.test, config: { ...input.config, ...(sensors ? { sensors } : {}) } })
      expect(response.endReason).toBe('duration')
      const measured = measuredSamples(response.trace)
      const metrics = stepMetrics(measured, { t0: response.stepTimeS, y0: 0, y1: amplitudeRadps }, opts)
      return {
        response, measured,
        riseS: metrics.status === 'ok' && metrics.riseTime.status === 'reached' ? metrics.riseTime.time : null,
        overshootPct: metrics.status === 'ok' && metrics.overshoot.status === 'overshoot' ? metrics.overshoot.percent : 0,
      }
    }
    const { response, measured, riseS, overshootPct } = await stepRun(model)
    const perfect = await stepRun(undefined)
    console.info('GYRO step, perfect state', JSON.stringify({ riseS: perfect.riseS, overshootPct: perfect.overshootPct }))
    console.info('GYRO catalogue', JSON.stringify({ sigma, limits, nominal, riseS, overshootPct, excessiveSigma, excessive }))
    expect.soft(nominal.tiltRmsRad).toBeLessThan(limits.tiltRms)
    expect.soft(nominal.rateRmsRadps).toBeLessThan(limits.rateRms)
    expect.soft(riseS).not.toBeNull()
    expect.soft(riseS!).toBeLessThan(limits.riseS)
    expect.soft(excessive.rawGyroRmsRadps).toBeGreaterThan(excessiveSigma / 2)
    expect.soft(excessive.clipped).toBe(0)
    expect.soft(excessive.motorActivityRms).toBeGreaterThan(nominal.motorActivityRms * 10)
    expect.soft(response.rateLoopFeedback?.some(({ rateUsedRadps }, i) => rateUsedRadps[0] !== measured[i]?.y)).toBe(true)
  }, 30_000)

  it('runs every 4.9 catalogue baseline with the curve off and with the derived factor', async () => {
    const gate = catalogueQuad()
    expect(gate.thrustFit?.factor).toBeGreaterThan(0)
    expect(thrustFactorReadout(gate.thrustFit, {})).toMatch(/derived.*RMS.*Nominal pack 14.8 V with sag/)
    expect(thrustFactorReadout(gate.thrustFit, { THR_MDL_FAC: 0 })).toMatch(/user override.*RMS/)
    const entries = { payloadMassKg: 0.2, comOffsetM: 0.005 }
    for (const info of BUILTINS.filter(({ name }) => name in legacyHashes)) {
      const on = scenarioRunInput(gate, info, entries)!
      const off = scenarioRunInput(gate, info, entries, { THR_MDL_FAC: 0 })!
      const runs = []
      for (const input of [off, on]) {
        const response = await scenarioRun(sup, input)
        if (!response.ok) throw new Error(response.error.message)
        runs.push(response.data.report)
      }
      expect(runs[0]?.passed, info.name).toBe(true)
      expect(runs[1]?.passed, info.name).toBe(true)
      expect(runs.map(({ finalStateHash }) => finalStateHash), info.name).toEqual(legacyHashes[info.name])
      for (const run of runs) {
        if (info.name === 'com_offset') {
          // The positive X pair must pick up the extra load without losing altitude.
          expect(run.meanThrottle[0]! - run.meanThrottle[1]!).toBeGreaterThan(0.01)
          expect(run.meanThrottle[2]! - run.meanThrottle[3]!).toBeGreaterThan(0.01)
          expect(Math.abs(run.finalAltitudeErrorM ?? Infinity)).toBeLessThan(0.02)
          expect(run.saturatedFraction).toBe(0)
        } else if (info.name === 'com_offset_beyond_authority') {
          expect(run.saturatedFraction).toBeGreaterThan(0.9)
          expect(run.maxAttitudeErrorDeg).toBeGreaterThan(30)
          expect(run.finalAltitudeErrorM).toBeLessThan(0)
        }
      }
      expect(runs.every(({ flight }) => flight === undefined), info.name).toBe(true)
      recordAcceptance(`LEGACY ${info.name} ${createHash('sha256').update(JSON.stringify(runs)).digest('hex')}`)
      if (process.env.BLAZE_SCENARIO_BASELINES) {
        console.info('BASELINE ' + JSON.stringify({ fit: gate.thrustFit?.factor, rms: gate.thrustFit?.rmsError, max: gate.thrustFit?.maxAbsError, runs }))
      }
    }
    // 2 m acceptance steps (phase-5-flight-control.md:362–364). Timing and
    // roll amplitude come from step_test/tests.rs:44–47,234.
    for (const { step, amplitude, holdS, durationS } of [
      { step: { type: 'position', axis: 'x', amplitudeM: 2 }, amplitude: 2, holdS: 5, durationS: 15 },
      { step: { type: 'altitude', amplitudeM: 2 }, amplitude: 2, holdS: 5, durationS: 15 },
      { step: { type: 'rate', axis: 'roll', amplitudeRadps: Math.PI / 18 }, amplitude: Math.PI / 18, holdS: 1, durationS: 10 },
    ] as const) {
      for (const factor of [0, thrustFactor(gate.thrustFit)]) {
        const input = stepTestInput(gate, { step, holdS, durationS, decimationSteps: 10 }, { THR_MDL_FAC: factor })
        const response = await stepTest(sup, input)
        if (!response.ok) throw new Error(response.error.message)
        const { endReason, error, trace, stepTimeS, gains } = response.data
        if (endReason !== 'duration') throw new Error(`${step.type}: ${endReason}: ${error}`)
        const samples = measuredSamples(trace)
        const metrics = stepMetrics(samples, { t0: stepTimeS, y0: 0, y1: amplitude }, RECOMMENDED_STEP_METRICS_OPTIONS)
        expect(metrics.status).toBe('ok')
        if (process.env.BLAZE_SCENARIO_BASELINES && metrics.status === 'ok') {
          console.info('BASELINE ' + JSON.stringify({ step: step.type, factor: gains.THR_MDL_FAC, finalError: amplitude - samples.at(-1)!.y, metrics }))
        }
      }
    }
  }, 60000)
})

function err(r: IpcResult<unknown>) {
  return r.ok ? null : r.error
}
