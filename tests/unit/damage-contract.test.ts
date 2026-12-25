import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  ContactEvent,
  DamageConfig,
  DamageEvent,
  DetachedPose,
  DropTestResult,
  FlightStartInput,
  FlightStepResult,
  RecordingEnd,
  RecordingHeader,
  ScenarioRunInput,
  ScenarioRunOutput,
} from '../../electron/ipc/contract'
import { contactEventSchema, damageConfigSchema, damageEventSchema, detachedPoseSchema } from '../../electron/ipc/schemas'
import { FLOAT_BYTES, Frame, frame, preamble, ROW_COUNT_BYTES, textFrame } from '../../electron/main/telemetry/format'
import { RecordingReader } from '../../electron/main/telemetry/reader'

const fullConfig: DamageConfig = {
  propellers: [
    {
      partId: 'prop-1',
      motorIndex: 0,
      blades: 2,
      hubRadiusM: 0.015,
      tipRadiusM: 0.165,
      densityKgM3: { value: 1550, source: 'stated', note: 'CFRP laminate datasheet' },
      modulusPa: { value: 60e9, source: 'stated', note: 'CFRP flexural modulus' },
      strengthPa: { value: 600e6, source: 'stated', note: 'CFRP flexural strength' },
      stations: [
        { rM: 0.02, areaM2: 4.5e-5, secondMomentM4: 3.4e-11, sectionModulusM3: 2.2e-8 },
        { rM: 0.12, areaM2: 3.0e-5, secondMomentM4: 1.0e-11, sectionModulusM3: 1.0e-8 },
      ],
    },
  ],
  arms: [
    {
      partId: 'arm-1',
      motorIndex: 0,
      rootM: [0.05, 0.05, 0],
      tipM: [0.2, 0.2, 0],
      secondMomentM4: 8.0e-11,
      sectionModulusM3: 4.0e-8,
      massKg: 0.035,
      modulusPa: { value: 60e9, source: 'stated', note: 'CFRP arm laminate' },
      strengthPa: { value: 600e6, source: 'stated', note: 'CFRP arm flexural strength' },
    },
  ],
  parts: [
    {
      partId: 'battery-1',
      holdingForceN: { value: 80, source: 'estimate', low: 50, high: 120, note: 'hook-and-loop strap estimate' },
      contactStiffnessNPerM: { value: 5e5, source: 'estimate', low: 2e5, high: 1e6, note: 'LiPo pack contact stiffness estimate' },
      hazardForceN: { value: 500, source: 'estimate', low: 300, high: 800, note: 'LiPo crush hazard estimate' },
    },
  ],
  escs: [
    {
      motorIndex: 0,
      firmware: 'am32',
      stallSpeedRadPerS: { value: 15, source: 'estimate', low: 10, high: 30, note: 'AM32 stall speed estimate' },
      stallBoostMax: { value: 0.25, source: 'estimate', low: 0.1, high: 0.5, note: 'AM32 stall boost estimate' },
      desyncThrottleFactor: { value: 0.5, source: 'estimate', low: 0.25, high: 0.75, note: 'AM32 desync throttle estimate' },
      desyncDecelRadPerS2: { value: 4000, source: 'estimate', low: 2000, high: 8000, note: 'ESC desync deceleration estimate' },
    },
  ],
}

const v1Header: RecordingHeader = {
  runId: '00000000-0000-4000-8000-000000000011',
  projectId: '00000000-0000-4000-8000-000000000012',
  projectName: 'Pre-damage project',
  kind: 'flight',
  title: 'Recording from 162bb9a',
  startedAt: '2026-11-25T12:00:00.000Z',
  appVersion: '0.8.0',
  engineVersion: '0.8.0',
  protocolVersion: 2,
  samplePeriodSteps: 4,
  stepLengthS: 0.001,
  firstSampleStep: 4,
  channels: [
    { name: 'x', label: 'X', unit: 'm' },
    { name: 'y', label: 'Y', unit: 'm' },
  ],
  vehicleLoad: '{"type":"vehicle.load"}',
  startRequest: '{"type":"flight.session.start"}',
}

const v1End: RecordingEnd = {
  status: 'completed',
  reason: 'Finished',
  elapsedS: 0.008,
  finalStateHash: '0123456789abcdef',
  engineError: null,
}

let dir: string
let path: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'blaze-damage-contract-'))
  path = join(dir, 'v1.blzr')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('damage protocol and recording contract', () => {
  it('accepts a full damage config', () => {
    expect(damageConfigSchema.parse(fullConfig)).toEqual(fullConfig)

    const damageEvent: DamageEvent = {
      timeS: 0.42,
      partId: 'prop-1',
      kind: 'bladeLost',
      with: 'ground',
      forceN: 38.2,
      limitN: 24.5,
      detail: { bladeIndex: 0, tipSpeedMps: 21 },
    }
    const detachedPose: DetachedPose = {
      partId: 'prop-1',
      positionM: [0.15, -0.15, 0.02],
      quaternion: [0, 0, 0, 1],
    }
    expect(damageEventSchema.parse(damageEvent)).toEqual(damageEvent)
    expect(detachedPoseSchema.parse(detachedPose)).toEqual(detachedPose)

    // Verify request and result contract fields accept the damage types.
    const startDamage: FlightStartInput['damage'] = fullConfig
    const scenarioConfigDamage: ScenarioRunInput['config']['damage'] = fullConfig
    const stepDetached: FlightStepResult['detached'] = [detachedPose]
    const stepDamage: FlightStepResult['damage'] = [damageEvent]
    const dropDamage: DropTestResult['damage'] = [damageEvent]
    const scenarioOutputDamage: ScenarioRunOutput['damage'] = [damageEvent]
    expect([startDamage, scenarioConfigDamage, stepDetached, stepDamage, dropDamage, scenarioOutputDamage]).toHaveLength(6)
  })

  it('rejects an estimate without a range', () => {
    const missingRange = {
      ...fullConfig,
      parts: [
        {
          ...fullConfig.parts[0]!,
          holdingForceN: { value: 80, source: 'estimate' as const, note: 'unbounded estimate' },
        },
      ],
    }
    const parsed = damageConfigSchema.safeParse(missingRange)
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path)
      expect(paths).toContainEqual(['parts', 0, 'holdingForceN', 'low'])
      expect(paths).toContainEqual(['parts', 0, 'holdingForceN', 'high'])
    }

    const invertedLow = {
      ...fullConfig,
      parts: [
        {
          ...fullConfig.parts[0]!,
          holdingForceN: { value: 80, source: 'estimate' as const, low: 90, high: 120, note: 'low above value' },
        },
      ],
    }
    const lowParsed = damageConfigSchema.safeParse(invertedLow)
    expect(lowParsed.success).toBe(false)
    if (!lowParsed.success) {
      expect(lowParsed.error.issues.map((issue) => issue.path)).toContainEqual(['parts', 0, 'holdingForceN', 'low'])
    }

    const invertedHigh = {
      ...fullConfig,
      parts: [
        {
          ...fullConfig.parts[0]!,
          holdingForceN: { value: 80, source: 'estimate' as const, low: 50, high: 70, note: 'high below value' },
        },
      ],
    }
    const highParsed = damageConfigSchema.safeParse(invertedHigh)
    expect(highParsed.success).toBe(false)
    if (!highParsed.success) {
      expect(highParsed.error.issues.map((issue) => issue.path)).toContainEqual(['parts', 0, 'holdingForceN', 'high'])
    }
  })

  it('accepts contact events with impact fields', () => {
    const contact: ContactEvent = {
      partId: 'prop-1',
      with: 'ground',
      startS: 1.25,
      endS: 1.254,
      normalSpeedMps: 3.4,
      tangentialSpeedMps: 1.1,
      impulseNs: 2.15,
      energyLostJ: 4.8,
      pointM: [0.15, -0.15, 0],
      normalWorld: [0, 0, 1],
    }
    expect(contactEventSchema.parse(contact)).toEqual(contact)
    expect(contactEventSchema.parse({ ...contact, endS: null })).toEqual({ ...contact, endS: null })

    const impact = { ...contact, with: 'obstacle:wing', impulseOnly: true }
    expect(contactEventSchema.parse(impact)).toEqual(impact)
    for (const change of [{ endS: null }, { endS: 1.25 }, { with: 'ground' }, { impulseNs: 0 }]) {
      expect(contactEventSchema.safeParse({ ...impact, ...change }).success).toBe(false)
    }
    const invalidEnd = contactEventSchema.safeParse({ ...contact, endS: 1.0 })
    expect(invalidEnd.success).toBe(false)
    if (!invalidEnd.success) {
      expect(invalidEnd.error.issues.map((issue) => issue.path)).toContainEqual(['endS'])
    }
  })

  it('opens a recording made before damage events', async () => {
    const headerJson = JSON.stringify(v1Header)
    const requestLine = '{"type":"flight.session.step","steps":4}\n'
    const endJson = JSON.stringify(v1End)
    const sampleRows = [[1.25, -0.5], [2.5, null]] as const
    const sampleLength = ROW_COUNT_BYTES + sampleRows.length * v1Header.channels.length * FLOAT_BYTES
    const samplesFrame = frame(Frame.samples, sampleLength, (payload) => {
      payload.writeUInt32LE(sampleRows.length, 0)
      let offset = ROW_COUNT_BYTES
      for (const row of sampleRows) {
        for (const value of row) {
          payload.writeDoubleLE(value ?? NaN, offset)
          offset += FLOAT_BYTES
        }
      }
    })
    const v1Bytes = Buffer.concat([
      preamble(1),
      textFrame(Frame.header, headerJson, Buffer.byteLength(headerJson, 'utf8')),
      textFrame(Frame.request, requestLine, Buffer.byteLength(requestLine, 'utf8')),
      samplesFrame,
      textFrame(Frame.end, endJson, Buffer.byteLength(endJson, 'utf8')),
    ])
    await writeFile(path, v1Bytes)

    const reader = new RecordingReader(path)
    expect(await reader.header()).toEqual(v1Header)
    expect(await reader.summary()).toEqual({
      header: v1Header,
      end: v1End,
      bytes: v1Bytes.length,
      sampleCount: 2,
      requestCount: 1,
      incomplete: false,
      integrityError: null,
    })
    expect(await reader.readRequests()).toEqual({ lines: [requestLine], integrityError: null })
    expect((await reader.readSamples({ channels: ['x', 'y'] })).series).toEqual([
      { channel: 'x', points: [{ timeS: 0.004, value: 1.25 }, { timeS: 0.008, value: 2.5 }] },
      { channel: 'y', points: [{ timeS: 0.004, value: -0.5 }, { timeS: 0.008, value: null }] },
    ])
    expect(await reader.readDamage()).toEqual({ damage: [], integrityError: null })
    expect(await reader.readDetached()).toEqual({ detached: [], integrityError: null })
  })
})
