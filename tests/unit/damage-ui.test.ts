import { describe, expect, it } from 'vitest'
import seed from '../../database/seed/components.v1.json'
import type { Component } from '../../electron/ipc/component-fields'
import type { ContactEvent, DamageConfig, DamageEvent, DetachedPose } from '../../electron/ipc/contract'
import { DRONE_PRESETS, presetAssembly } from '../../src/features/projects/presets'
import {
  damageLimitRows,
  damageNote,
  damageReportRows,
  impactReportRows,
  partCrashSurvival,
  partNameMap,
  reportPartNames,
  viewportDamageState,
} from '../../src/features/flight/damage-notes'
import { damageConfig } from '../../src/features/workshop/damage-input'
import type { ComponentIndex } from '../../src/features/workshop/links'
import { buildFrame } from '../../src/three/frame-geometry'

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
      partId: 'frame:arm-1',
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

const names = new Map<string, string>([
  ['prop-1', 'Propeller 1'],
  ['prop-3', 'Propeller 3'],
  ['motor-1', 'Motor 1'],
  ['frame:arm-1', 'Arm 1'],
  ['fc-1', 'Flight controller'],
  ['battery-1', 'Battery'],
])

const baseComponents: ComponentIndex = Object.fromEntries(
  (seed.components as unknown as Component[]).map((c) => [
    c.id,
    { ...c, origin: 'built-in', schemaVersion: 1, revision: 0, createdAt: '2026-12-11T00:00:00Z', updatedAt: '2026-12-11T00:00:00Z' },
  ]),
)

describe('damageNote', () => {
  it('formats the plan example for bladeLost with tip speed and speed limit', () => {
    const event: DamageEvent = {
      timeS: 0.42,
      partId: 'prop-3',
      kind: 'bladeLost',
      with: 'ground',
      forceN: 38.2,
      limitN: 24.5,
      detail: { bladeIndex: 0, tipSpeedMps: 21, limitSpeedMps: 14 },
    }
    expect(damageNote(event, names)).toBe('Propeller 3 lost a blade at 21 m/s (limit 14 m/s)')
  })

  it('formats all eleven damage kinds clearly', () => {
    const cases: { event: DamageEvent; expected: string }[] = [
      {
        event: { timeS: 0.1, partId: 'prop-1', kind: 'bladeChipped', with: 'ground', forceN: 28, limitN: 24.5, detail: { bladeIndex: 0, tipSpeedMps: 18, limitSpeedMps: 14 } },
        expected: 'Propeller 1 chipped a blade at 18 m/s (limit 14 m/s)',
      },
      {
        event: { timeS: 0.42, partId: 'prop-1', kind: 'bladeLost', with: 'ground', forceN: 38.2, limitN: 24.5, detail: { bladeIndex: 0, tipSpeedMps: 21 } },
        expected: 'Propeller 1 lost a blade at 21 m/s (38.2 N, limit 24.5 N)',
      },
      {
        event: { timeS: 0.5, partId: 'prop-1', kind: 'propellerDestroyed', with: 'wall', forceN: 95, limitN: 24.5, detail: { tipSpeedMps: 34, limitSpeedMps: 14 } },
        expected: 'Propeller 1 destroyed at 34 m/s (limit 14 m/s)',
      },
      {
        event: { timeS: 0.6, partId: 'motor-1', kind: 'motorStalled', with: 'ground', forceN: 0, limitN: 0, detail: { omegaRadps: 8, stallSpeedRadPerS: 15 } },
        expected: 'Motor 1 stalled at 8 rad/s (limit 15 rad/s)',
      },
      {
        event: { timeS: 0.62, partId: 'motor-1', kind: 'motorDesync', with: 'ground', forceN: 0, limitN: 0, detail: { decelRadPerS2: 35000, limitDecelRadPerS2: 30000 } },
        expected: 'Motor 1 lost sync at 35000 rad/s² (limit 30000 rad/s²)',
      },
      {
        event: { timeS: 1.1, partId: 'motor-1', kind: 'motorRestarted', with: '', forceN: 0, limitN: 0, detail: { omegaRadps: 22 } },
        expected: 'Motor 1 restarted at 22 rad/s',
      },
      {
        event: { timeS: 0.7, partId: 'frame:arm-1', kind: 'armCracked', with: 'obstacle-1', forceN: 180, limitN: 150, detail: {} },
        expected: 'Arm 1 cracked at 180 N (limit 150 N)',
      },
      {
        event: { timeS: 0.75, partId: 'frame:arm-1', kind: 'armBroken', with: 'obstacle-1', forceN: 320, limitN: 250, detail: {} },
        expected: 'Arm 1 broke at 320 N (limit 250 N)',
      },
      {
        event: { timeS: 0.8, partId: 'fc-1', kind: 'partLoosened', with: 'ground', forceN: 480, limitN: 440, detail: {} },
        expected: 'Flight controller loosened at 480 N (limit 440 N)',
      },
      {
        event: { timeS: 0.85, partId: 'battery-1', kind: 'partDetached', with: 'ground', forceN: 190, limitN: 160, detail: {} },
        expected: 'Battery detached at 190 N (limit 160 N)',
      },
      {
        event: { timeS: 0.9, partId: 'battery-1', kind: 'batteryHazard', with: 'ground', forceN: 2400, limitN: 2000, detail: {} },
        expected: 'Battery crush hazard at 2400 N (limit 2000 N)',
      },
    ]

    for (const { event, expected } of cases) {
      expect(damageNote(event, names)).toBe(expected)
    }
  })

  it('falls back to partId when the part is absent from the names map', () => {
    const event: DamageEvent = {
      timeS: 0.2,
      partId: 'unknown-part',
      kind: 'partLoosened',
      with: 'ground',
      forceN: 120,
      limitN: 100,
      detail: {},
    }
    expect(damageNote(event, names)).toBe('unknown-part loosened at 120 N (limit 100 N)')
  })
})

describe('report rows', () => {
  const contacts: ContactEvent[] = [
    {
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
    },
    {
      partId: 'battery-1',
      with: 'ground',
      startS: 1.3,
      endS: null,
      normalSpeedMps: 1.5,
      tangentialSpeedMps: 0,
      impulseNs: 0.9,
      energyLostJ: 1.1,
      pointM: [0, 0, 0],
      normalWorld: [0, 0, 1],
    },
  ]

  const damage: DamageEvent[] = [
    {
      timeS: 1.251,
      partId: 'prop-1',
      kind: 'bladeLost',
      with: 'ground',
      forceN: 38.2,
      limitN: 24.5,
      detail: { bladeIndex: 0, tipSpeedMps: 21 },
    },
    {
      timeS: 1.31,
      partId: 'battery-1',
      kind: 'batteryHazard',
      with: 'ground',
      forceN: 600,
      limitN: 500,
      detail: {},
    },
    {
      timeS: 1.32,
      partId: 'motor-1',
      kind: 'motorStalled',
      with: 'ground',
      forceN: 0,
      limitN: 0,
      detail: { motorIndex: 0, omegaRadps: 8, stallSpeedRadPerS: 15 },
    },
  ]

  it('builds impact rows with peak g from matched spring-mass force, never impulse/dt', () => {
    const rows = impactReportRows(contacts, damage, names, 1.5)
    expect(rows).toHaveLength(2)

    expect(rows[0]!.part).toBe('Propeller 1')
    expect(rows[0]!.partner).toBe('ground')
    expect(rows[0]!.time).toBe('1.25–1.254 s')
    expect(rows[0]!.speed).toContain('3.4 m/s')
    expect(rows[0]!.impulse).toBe('2.15 N·s')
    expect(rows[0]!.energyLost).toBe('4.8 J')
    // Peak g = 38.2 / (1.5 * 9.80665) = 2.5968... -> 2.6 g (not 2.15 / 0.004 / (1.5 * g)).
    expect(rows[0]!.peakG).toBe('2.6 g')
    expect(rows[0]!.result).toContain('Propeller 1 lost a blade')

    expect(rows[1]!.part).toBe('Battery')
    expect(rows[1]!.time).toBe('1.3 s (active)')
    expect(rows[1]!.peakG).toBe('40.8 g')
    expect(rows[1]!.result).toContain('Battery crush hazard')

    // Without matching damage events, peak g is unavailable and result states no damage.
    const undamaged = impactReportRows([contacts[0]!], [], names, 1.5)
    expect(undamaged[0]!.peakG).toBe('—')
    expect(undamaged[0]!.result).toBe('No damage')
  })

  it('builds damage event rows with each limit source class from DamageConfig', () => {
    const motorIndices = new Map<string, number>([['motor-1', 0]])
    const rows = damageReportRows(damage, fullConfig, names, motorIndices)
    expect(rows).toHaveLength(3)

    expect(rows[0]!.part).toBe('Propeller 1')
    expect(rows[0]!.limitSourceClass).toBe('stated')
    expect(rows[0]!.limitSource).toContain('stated')

    expect(rows[1]!.part).toBe('Battery')
    expect(rows[1]!.limitSourceClass).toBe('estimate')
    expect(rows[1]!.limitSource).toContain('estimate')
    expect(rows[1]!.limitSource).toContain('300–800 N')

    expect(rows[2]!.part).toBe('Motor 1')
    expect(rows[2]!.limitSourceClass).toBe('estimate')
    expect(rows[2]!.limitSource).toContain('estimate')

    // Missing config still formats rows cleanly without crashing.
    const withoutConfig = damageReportRows(damage, null, names)
    expect(withoutConfig[0]!.limitSourceClass).toBeNull()
    expect(withoutConfig[0]!.limitSource).toBe('Not recorded')
  })

  it('lists every configured limit with its source class', () => {
    const rows = damageLimitRows(fullConfig, names)
    expect(rows.some((r) => r.part === 'Propeller 1' && r.limit === 'Flexural strength' && r.source === 'stated')).toBe(true)
    expect(rows.some((r) => r.part === 'Arm 1' && r.limit === 'Flexural strength' && r.source === 'stated')).toBe(true)
    expect(rows.some((r) => r.part === 'Battery' && r.limit === 'Crush hazard' && r.source === 'estimate')).toBe(true)
    expect(rows.some((r) => r.part === 'Motor 1 ESC' && r.limit === 'Stall speed' && r.source === 'estimate')).toBe(true)
    expect(damageLimitRows(null, names)).toEqual([])
  })

  it('builds report part names from recorded vehicle motors and damage config', () => {
    const map = reportPartNames({ motors: [{ partId: 'm-1' }] }, fullConfig)
    expect(map.get('m-1')).toBe('Motor 1')
    expect(map.get('prop-1')).toBe('Propeller 1')
    expect(map.get('frame:arm-1')).toBe('Arm 1')
  })
})

describe('workshop crash survival and viewport damage state', () => {
  it('produces sourced crash survival limits for survey preset parts and reflects measured overrides', () => {
    const survey = DRONE_PRESETS.find((p) => p.id === 'survey-quad-13')!
    let n = 0
    const doc = presetAssembly(
      survey,
      { frame: survey.frame, motors: {}, parts: [] },
      baseComponents,
      () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    )
    const geo = buildFrame(survey.frameType, doc.frame, doc.motors)
    const { config } = damageConfig(doc, geo, baseComponents)

    const prop = doc.parts.find((p) => p.kind === 'propeller')!
    const propLimits = partCrashSurvival(prop, config)
    expect(propLimits.find((l) => l.id === 'prop-strength')?.source).toBe('estimate')
    expect(propLimits.find((l) => l.id === 'prop-density')?.source).toBe('calculated')

    const battery = doc.parts.find((p) => p.kind === 'battery')!
    const batteryLimits = partCrashSurvival(battery, config)
    expect(batteryLimits.some((l) => l.id === 'part-loosen' && l.source === 'estimate')).toBe(true)
    expect(batteryLimits.some((l) => l.id === 'part-detach' && l.source === 'estimate')).toBe(true)
    expect(batteryLimits.some((l) => l.id === 'part-hazard' && l.source === 'estimate')).toBe(true)

    const motor = doc.parts.find((p) => p.kind === 'motor')!
    const motorLimits = partCrashSurvival(motor, config, { motorIndex: 0 })
    expect(motorLimits.some((l) => l.id === 'arm-strength')).toBe(true)
    expect(motorLimits.some((l) => l.id === 'esc-stall-speed')).toBe(true)

    const pMap = partNameMap(doc, geo.arms.length)
    expect(pMap.get(prop.id)).toBe(prop.name)
    expect(pMap.get('frame:arm-1')).toBe('Arm 1')
  })

  it('derives viewport clip, stall, outline and detached state cleanly and stays empty with no events', () => {
    const empty = viewportDamageState([], [])
    expect(empty.damagedSeverity.size).toBe(0)
    expect(empty.stalledPartIds.size).toBe(0)
    expect(empty.stalledMotorIndices.size).toBe(0)
    expect(empty.propellerClip.size).toBe(0)
    expect(empty.detachedById.size).toBe(0)

    const events: DamageEvent[] = [
      { timeS: 0.2, partId: 'prop-1', kind: 'bladeChipped', with: 'ground', forceN: 30, limitN: 24.5, detail: { bladeIndex: 0, stationRM: 0.11 } },
      { timeS: 0.3, partId: 'prop-1', kind: 'bladeLost', with: 'ground', forceN: 45, limitN: 24.5, detail: { bladeIndex: 0, stationRM: 0.023 } },
      { timeS: 0.35, partId: 'motor-1', kind: 'motorStalled', with: 'ground', forceN: 0, limitN: 0, detail: { motorIndex: 0 } },
      { timeS: 0.4, partId: 'motor-2', kind: 'motorDesync', with: 'ground', forceN: 0, limitN: 0, detail: { motorIndex: 1 } },
      { timeS: 0.5, partId: 'motor-2', kind: 'motorRestarted', with: '', forceN: 0, limitN: 0, detail: { motorIndex: 1 } },
    ]
    const detached: DetachedPose[] = [
      { partId: 'battery-1', positionM: [0.1, 0.2, 0.05], quaternion: [0, 0, 0, 1] },
    ]

    const state = viewportDamageState(events, detached)
    expect(state.propellerClip.get('prop-1')).toEqual({ destroyed: false, clipRadiusM: 0.023, bladeIndex: 0 })
    expect(state.stalledPartIds.has('motor-1')).toBe(true)
    expect(state.stalledMotorIndices.has(0)).toBe(true)
    expect(state.stalledPartIds.has('motor-2')).toBe(false)
    expect(state.stalledMotorIndices.has(1)).toBe(false)
    expect(state.damagedSeverity.get('prop-1')).toBe('fault')
    expect(state.damagedSeverity.get('motor-1')).toBe('warn')
    expect(state.detachedById.get('battery-1')).toEqual(detached[0])
  })
})
