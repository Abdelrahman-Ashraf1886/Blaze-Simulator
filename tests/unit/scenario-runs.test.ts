import { describe, expect, it, vi } from 'vitest'
import type { DamageConfig } from '../../electron/ipc/contract'
import type { FlightGate } from '../../src/features/flight/readiness'
import { BUILTINS, NO_ENTRIES, type ScenarioEntries } from '../../src/features/scenarios/scenarios'
import { createScenarioRunsStore, scenarioRunKey, scenariosBusy } from '../../src/stores/scenario-runs'

const gate = {
  ok: true,
  thrustFit: null,
  input: {
    vehicle: { totalMassKg: 1 }, propulsion: {}, aero: {}, airDensityKgM3: 1.225, cutoff: { type: 'voltageV', value: 12 },
    environment: { ground: null, terrain: { cornerM: [0, 0], heightsM: [123.456, 2], friction: 0.5 }, obstacles: [] },
    startPositionM: [0, 0, 0], startClearanceM: 0,
  },
} as unknown as Extract<FlightGate, { ok: true }>
const info = (name: string) => BUILTINS.find((b) => b.name === name)!
const entries: ScenarioEntries = { payloadMassKg: 0.2, comOffsetM: 0.005 }
const damage = { enabled: true } as unknown as DamageConfig

describe('scenarioRunKey', () => {
  const key = (g: FlightGate = gate, terrain = 't1', d: DamageConfig | undefined = damage, tuning = {}, name = 'terrain', e = entries) =>
    scenarioRunKey(g, terrain, d, tuning, info(name), e)

  it('is the same for the same inputs and changes with each of them', () => {
    expect(key()).toBe(key())
    const denser = { ...gate, input: { ...gate.input, airDensityKgM3: 1.1 } }
    expect(key(denser)).not.toBe(key())
    expect(key(gate, 't2')).not.toBe(key())
    expect(key(gate, 't1', { enabled: false } as unknown as DamageConfig)).not.toBe(key())
    expect(key(gate, 't1', damage, { MC_ROLL_P: 7 })).not.toBe(key())
    expect(key(gate, 't1', damage, {}, 'payload', { ...entries, payloadMassKg: 0.3 })).not.toBe(key(gate, 't1', damage, {}, 'payload'))
    expect(key(gate, 't1', damage, {}, 'com_offset', { ...entries, comOffsetM: 0.01 })).not.toBe(key(gate, 't1', damage, {}, 'com_offset'))
  })

  it('ignores another scenario’s entry and leaves out the height grid', () => {
    expect(key(gate, 't1', damage, {}, 'com_offset', { ...entries, payloadMassKg: 0.3 })).toBe(key(gate, 't1', damage, {}, 'com_offset'))
    expect(key()).not.toContain('123.456')
    expect(key()).not.toContain('heightsM')
  })

  it('is null while the gate is not ok or an entry is missing', () => {
    expect(key({ ok: false, blockers: [] })).toBeNull()
    expect(key(gate, 't1', damage, {}, 'payload', NO_ENTRIES)).toBeNull()
  })
})

describe('batches', () => {
  const names = ['balanced_hover', 'payload', 'wind_hold', 'gust'] as const

  it('after stop() lets the current one finish and starts no more', async () => {
    const store = createScenarioRunsStore()
    let release!: () => void
    const runOne = vi.fn((name: string) => name === 'payload' ? new Promise<void>((r) => { release = r }) : Promise.resolve())
    const done = store.getState().runBatch('p', [...names], 0, runOne)
    await vi.waitFor(() => expect(runOne).toHaveBeenCalledTimes(2))
    store.getState().stop('p')
    expect(store.getState().projects.p!.batch!.status).toBe('stopping')
    expect(scenariosBusy(store.getState())).toBe(true)
    release()
    await done
    expect(runOne).toHaveBeenCalledTimes(2)
    expect(store.getState().projects.p!.batch).toMatchObject({ status: 'stopped', current: 2 })
  })

  it('finishes without a stop, and a rejecting run does not leave it running', async () => {
    const store = createScenarioRunsStore()
    store.getState().setRun('p', 'payload', { key: 'old', state: { status: 'error', message: 'old' } })
    const runOne = vi.fn(async (name: string) => {
      expect(store.getState().projects.p!.runs.payload?.key).not.toBe('old')
      if (name === 'payload') {
        store.getState().setRun('p', 'payload', { key: '', state: { status: 'running' } })
        throw new Error('boom')
      }
    })
    await store.getState().runBatch('p', [...names], 5, runOne)
    expect(runOne).toHaveBeenCalledTimes(4)
    expect(store.getState().projects.p!.batch).toMatchObject({ status: 'finished', current: 4, skipped: 5 })
    expect(store.getState().projects.p!.runs.payload?.state).toEqual({ status: 'error', message: 'boom' })
    expect(scenariosBusy(store.getState())).toBe(false)
  })

  it('keeps the runs of one project out of another', () => {
    const store = createScenarioRunsStore()
    store.getState().setRun('a', 'gust', { key: 'k', state: { status: 'running' } })
    store.getState().setEntries('a', { payloadMassKg: 1 })
    expect(store.getState().projects.b).toBeUndefined()
    store.getState().setEntries('b', { comOffsetM: 2 })
    expect(store.getState().projects.b!.runs).toEqual({})
    expect(store.getState().projects.b!.entries).toEqual({ payloadMassKg: null, comOffsetM: 2 })
    expect(scenariosBusy(store.getState())).toBe(true)
  })
})
