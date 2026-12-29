// @vitest-environment node
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import seed from '../../database/seed/components.v1.json'
import type { Component } from '../../electron/ipc/component-fields'
import { EnvironmentSchema } from '../../electron/main/engine/protocol'
import { scenarioRun } from '../../electron/main/engine/scenario-run'
import { stepTest } from '../../electron/main/engine/step-test'
import { EngineSupervisor } from '../../electron/main/engine/supervisor'
import { boardThermal, DETAILED_PHYSICS, ESC_RESPONSE, rotorAero } from '../../src/domain/detailed-physics'
import { readDetailedPhysics } from '../../src/lib/prefs'
import { conditionsOf, enginePayload, flightGate } from '../../src/features/flight/readiness'
import { DRONE_PRESETS, presetAssembly, type DronePreset } from '../../src/features/projects/presets'
import { BUILTINS, scenarioRunInput } from '../../src/features/scenarios/scenarios'
import { stepTestInput } from '../../src/features/tuning/step-test-input'
import type { ComponentIndex } from '../../src/features/workshop/links'
import { motorSlots } from '../../src/features/workshop/propulsion-input'
import { buildFrame } from '../../src/three/frame-geometry'

const components: ComponentIndex = Object.fromEntries((seed.components as unknown as Component[]).map((c) => [c.id, c]))
const off = { escResponse: false, rotorAirflow: false, forwardLift: false, boardHeating: false }

function build(preset: DronePreset, detailed?: typeof DETAILED_PHYSICS) {
  let n = 0
  const doc = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components, () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`)
  const geo = buildFrame(preset.frameType, doc.frame, doc.motors)
  return { doc, geo, payload: enginePayload(doc, geo, components, {}, {}, detailed) }
}

describe('detailed physics payload', () => {
  it('is on unless the user turned a part off', () => {
    expect(readDetailedPhysics()).toEqual({ escResponse: true, rotorAirflow: true, forwardLift: true, boardHeating: true })
  })

  it.each(DRONE_PRESETS.map((p) => [p.name, p] as const))('%s carries its own propeller size', (_name, preset) => {
    const { doc, geo, payload } = build(preset, DETAILED_PHYSICS)
    if (!payload.ok) throw new Error(JSON.stringify(payload))
    const aero = payload.payload.environment.rotorAero!
    const slots = motorSlots(doc, geo, components)
    expect(aero).toEqual(rotorAero(slots))
    expect(aero.advanceRatio).toBe('apc-sf-10x4.7')
    expect(aero.radiusM).toBeGreaterThan(0.05)
    expect(EnvironmentSchema.parse(payload.payload.environment)).toEqual(payload.payload.environment)
    expect(payload.payload.esc).toEqual(ESC_RESPONSE)
    // Two propeller sizes have no single radius.
    expect(rotorAero([slots[0]!, { ...slots[1]!, prop: null }])).toBeUndefined()
  })

  it('adds nothing when every switch is off or none is passed', () => {
    const plain = build(DRONE_PRESETS[0]!).payload
    expect(build(DRONE_PRESETS[0]!, off).payload).toEqual(plain)
    expect(JSON.stringify(plain)).not.toMatch(/rotorAero|"esc"|boardThermal/)
  })

  it('sends forward-flight lift unless it or the rotor airflow is off', () => {
    const aero = (detailed: typeof DETAILED_PHYSICS) => {
      const { payload } = build(DRONE_PRESETS[0]!, detailed)
      if (!payload.ok) throw new Error(JSON.stringify(payload))
      return EnvironmentSchema.parse(payload.payload.environment).rotorAero
    }
    const without = aero({ ...DETAILED_PHYSICS, forwardLift: false })
    expect(without).not.toHaveProperty('forwardFlight')
    expect(aero(DETAILED_PHYSICS)).toEqual({ ...without, forwardFlight: true })
    expect(aero({ ...off, forwardLift: true })).toBeUndefined()
  })

  it('takes board cooling from its size, whatever its orientation', () => {
    const board = boardThermal([0.04, 0.012, 0.02], 20, 30)!
    expect(board.thermalResistanceKPerW).toBeCloseTo(1 / (25 * 2 * 0.0008), 9)
    expect(board.heatCapacityJPerK).toBeCloseTo(0.0008 * 0.0016 * 1850 * 1100, 9)
    expect(boardThermal([0.012, 0.02, 0.04], 20, 30)).toEqual(board)
    expect(boardThermal([0.04, 0, 0.02], 20, 30)).toBeUndefined()
  })
})

const sup = new EngineSupervisor({ binaryPath: join(__dirname, '../../simulation-engine/target/release', process.platform === 'win32' ? 'drone-engine.exe' : 'drone-engine') })
afterAll(() => sup.stop())

describe('ready presets flown with the detailed physics', () => {
  beforeAll(() => { sup.start() })
  it('starts the engine', () => expect.poll(() => sup.status.state, { timeout: 8000 }).toBe('connected'), 10_000)
  const flown = BUILTINS.filter(({ entry, projectInput }) => !entry && (!projectInput || projectInput === 'groundPlane'))
  it.each(DRONE_PRESETS.flatMap((p) => flown.map((s) => [p.name, s.name, p, s] as const)))('%s passes %s', async (_p, _s, preset, info) => {
    const run = async (detailed: typeof DETAILED_PHYSICS) => {
      const { doc, payload } = build(preset, detailed)
      const input = scenarioRunInput(flightGate(payload, conditionsOf(doc)), info, { payloadMassKg: null, comOffsetM: null })
      if (!input) throw new Error('No scenario input')
      const result = await scenarioRun(sup, input)
      if (!result.ok) throw new Error(result.error.message)
      return result.data.report
    }
    const [before, after] = [await run(off), await run(DETAILED_PHYSICS)]
    const mean = (r: typeof after) => r.meanThrottle.reduce((a, b) => a + b, 0) / r.meanThrottle.length
    if (process.env.BLAZE_REPORT) console.log(JSON.stringify({ preset: preset.id, scenario: info.name,
      throttle: [mean(before), mean(after)], failed: [before, after].map((r) => r.checks.filter((c) => !c.passed)) }))
    expect(after.checks.filter((c) => !c.passed)).toEqual([])
    expect(after.endReason).toBe('duration')
  }, 60_000)
  it.each(DRONE_PRESETS.flatMap((p) => ['wind_hold', 'gust'].map((s) => [p.name, s, p] as const)))('%s passes %s with rotor airflow', async (_p, name, preset) => {
    const { doc, payload } = build(preset, DETAILED_PHYSICS)
    if (!payload.ok) throw new Error(JSON.stringify(payload))
    const wind = { fromDeg: 0, mean: { kind: 'constant' as const, speedMps: name === 'gust' ? 2 : 6 }, gust: name === 'gust' ? { amplitudeMps: 4, lengthM: 20, startS: 3 } : null }
    const gate = flightGate({ ok: true, payload: { ...payload.payload, wind } }, conditionsOf(doc))
    const input = scenarioRunInput(gate, BUILTINS.find((b) => b.name === name)!, { payloadMassKg: null, comOffsetM: null })!
    expect(input.config.environment?.rotorAero).toEqual(payload.payload.environment.rotorAero)
    const result = await scenarioRun(sup, input)
    if (!result.ok) throw new Error(result.error.message)
    expect(result.data.report).toMatchObject({ passed: true, endReason: 'duration' })
    // Surfaces still need a scenario that starts on them.
    const grounded = await scenarioRun(sup, { ...input, config: { ...input.config, environment: { ...input.config.environment!, ground: { friction: 0.5, restitution: 0 } } } })
    expect(grounded).toMatchObject({ ok: false, error: { message: expect.stringContaining('the limit is 10 s') } })
  }, 60_000)
  it('a rate step holds its trim, then the ESC alone delays it', async () => {
    const trace = async (detailed: typeof DETAILED_PHYSICS) => {
      const { doc, payload } = build(DRONE_PRESETS[0]!, detailed)
      const input = stepTestInput(flightGate(payload, conditionsOf(doc)),
        { step: { type: 'rate', axis: 'roll', amplitudeRadps: 1 }, holdS: 0.5, durationS: 1.5, decimationSteps: 1 } as never, {})
      const result = await stepTest(sup, input)
      if (!result.ok) throw new Error(result.error.message)
      return result.data.trace.samples.map(({ timeS, signal }) => ({ timeS, rate: signal.kind === 'rate' ? signal.measuredRadps! : NaN }))
    }
    // A delay shifts the first motion. Later the loop, seeing a lower rate, pushes harder and catches up.
    const onset = (samples: { timeS: number; rate: number }[]) => samples.find((s) => s.timeS > 0.5 && s.rate > 0.02)!.timeS - 0.5
    const [plain, delayed, detailed] = [await trace(off), await trace({ ...off, escResponse: true }), await trace(DETAILED_PHYSICS)]
    expect(Math.max(...detailed.filter((s) => s.timeS < 0.5).map((s) => Math.abs(s.rate)))).toBeLessThan(0.02)
    if (process.env.BLAZE_REPORT) console.log(JSON.stringify({ onsetS: [onset(plain), onset(delayed), onset(detailed)] }))
    // The 3 ms delay, then a ramp of 0.02 per ms.
    expect(onset(delayed) - onset(plain)).toBeGreaterThan(0.0025)
    expect(onset(delayed) - onset(plain)).toBeLessThan(0.0085)
    expect(Math.abs(detailed.at(-1)!.rate - 1)).toBeLessThan(0.1)
  }, 60_000)
})
