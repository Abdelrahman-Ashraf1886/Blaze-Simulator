import { describe, expect, it } from 'vitest'
import seed from '../../database/seed/components.v1.json'
import type { Component } from '../../electron/ipc/component-fields'
import type { AssemblyDocument } from '../../electron/ipc/contract'
import { damageConfigSchema, saveAssemblySchema } from '../../electron/ipc/schemas'
import { DRONE_PRESETS, presetAssembly, type DronePreset } from '../../src/features/projects/presets'
import { addPart, updatePart } from '../../src/features/workshop/assembly-ops'
import { damageConfig } from '../../src/features/workshop/damage-input'
import type { ComponentIndex } from '../../src/features/workshop/links'
import { massBodies } from '../../src/features/workshop/mass-input'
import { buildFrame } from '../../src/three/frame-geometry'

const baseComponents: ComponentIndex = Object.fromEntries(
  (seed.components as unknown as Component[]).map((c) => [c.id, { ...c, origin: 'built-in', schemaVersion: 1, revision: 0, createdAt: '2026-12-11T00:00:00Z', updatedAt: '2026-12-11T00:00:00Z' }]),
)

const survey = DRONE_PRESETS.find((p) => p.id === 'survey-quad-13')!
const endurance = DRONE_PRESETS.find((p) => p.id === 'endurance-quad-15')!

function buildPreset(preset: DronePreset, components: ComponentIndex = baseComponents) {
  let n = 0
  const doc = presetAssembly(
    preset,
    { frame: preset.frame, motors: {}, parts: [] },
    components,
    () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  )
  const geo = buildFrame(preset.frameType, doc.frame, doc.motors)
  return { doc, geo }
}

describe('damageConfig builder', () => {
  it('survey preset builds a complete config', () => {
    const { doc, geo } = buildPreset(survey)
    const { config, estimates } = damageConfig(doc, geo, baseComponents)

    expect(damageConfigSchema.parse(config)).toEqual(config)
    expect(config.propellers).toHaveLength(4)
    expect(config.propellers.map((p) => p.motorIndex)).toEqual([0, 1, 2, 3])

    expect(config.arms).toHaveLength(4)
    expect(config.arms.map((a) => a.partId)).toEqual(['frame:arm-1', 'frame:arm-2', 'frame:arm-3', 'frame:arm-4'])
    expect(config.arms.map((a) => a.motorIndex)).toEqual([0, 1, 2, 3])
    // Survey arm section: b = 20 mm, h = 4 mm -> I = b h^3 / 12, Z = b h^2 / 6.
    const expectedI = (0.02 * 0.004 ** 3) / 12
    const expectedZ = (0.02 * 0.004 ** 2) / 6
    const bodies = new Map(massBodies(doc, geo, baseComponents).map((b) => [b.id, b]))
    for (const arm of config.arms) {
      expect(Math.abs(arm.secondMomentM4 - expectedI)).toBeLessThan(1e-20)
      expect(Math.abs(arm.sectionModulusM3 - expectedZ)).toBeLessThan(1e-18)
      expect(arm.massKg).toBe(bodies.get(arm.partId)!.massKg)
    }

    const plateParts = doc.parts.filter((p) => p.kind !== 'motor' && p.kind !== 'propeller')
    expect(config.parts.map((p) => p.partId)).toEqual(plateParts.map((p) => p.id))
    const battery = doc.parts.find((p) => p.kind === 'battery')!
    for (const part of config.parts) {
      if (part.partId === battery.id) expect(part.hazardForceN?.value).toBe(2000)
      else expect(part.hazardForceN).toBeUndefined()
    }

    expect(config.escs).toHaveLength(4)
    expect(config.escs.map((e) => e.motorIndex)).toEqual([0, 1, 2, 3])
    const expectedMaxOmega = 470 * ((2 * Math.PI) / 60) * 14.8
    for (const esc of config.escs) {
      expect(esc.firmware).toBe('am32')
      expect(Math.abs(esc.stallSpeedRadPerS.value - 0.1 * expectedMaxOmega)).toBeLessThan(1e-9)
    }
    expect(estimates.length).toBeGreaterThan(0)

    // Endurance preset (four separate arm-mounted ESCs and P15x5 propellers) also validates.
    const endBuilt = buildPreset(endurance)
    const endDamage = damageConfig(endBuilt.doc, endBuilt.geo, baseComponents)
    expect(damageConfigSchema.parse(endDamage.config)).toEqual(endDamage.config)
    expect(endDamage.config.escs).toHaveLength(4)
  })

  it('T-Motor stations match R0', () => {
    const { doc, geo } = buildPreset(survey)
    const { config } = damageConfig(doc, geo, baseComponents)
    const p13 = config.propellers[0]!
    expect(p13.stations).toHaveLength(10)
    // R0 P13x4.4 root station (r/R = 0.14, r = 23.1 mm): Z = 4.366 mm^3 = 4.366e-9 m^3.
    expect(Math.abs(p13.stations[0]!.rM - 0.0231)).toBeLessThan(1e-9)
    expect(Math.abs(p13.stations[0]!.sectionModulusM3 - 4.366e-9)).toBeLessThan(1e-9)
    expect(Math.abs(p13.stations[0]!.sectionModulusM3 - 4.366e-9) / 4.366e-9).toBeLessThan(1e-9)

    // R0 P15x5 root station: Z = 6.708 mm^3 = 6.708e-9 m^3.
    const endBuilt = buildPreset(endurance)
    const p15 = damageConfig(endBuilt.doc, endBuilt.geo, baseComponents).config.propellers[0]!
    expect(Math.abs(p15.stations[0]!.sectionModulusM3 - 6.708e-9)).toBeLessThan(1e-9)

    // R0 APC 10x4.5MR root station from seed bladeStations: Z = 15.422 mm^3 = 15.422e-9 m^3.
    const apcId = 'fa9ebd61-c209-545c-94c2-ab6bbb2659a8'
    const apcDoc: AssemblyDocument = {
      ...doc,
      parts: doc.parts.map((p) => (p.kind === 'propeller' ? { ...p, componentId: apcId } : p)),
    }
    const apc = damageConfig(apcDoc, geo, baseComponents).config.propellers[0]!
    expect(Math.abs(apc.stations[0]!.sectionModulusM3 - 15.422e-9)).toBeLessThan(1e-9)
  })

  it('missing attachment uses the kind default', () => {
    const { doc, geo } = buildPreset(survey)
    const fc = doc.parts.find((p) => p.kind === 'flight-controller')!
    expect(fc.attachment).toBeUndefined()

    const { config, estimates } = damageConfig(doc, geo, baseComponents)
    const fcDamage = config.parts.find((p) => p.partId === fc.id)!
    expect(fcDamage.holdingForceN.source).toBe('estimate')
    // Flight controller default: 4 × M3 nylon standoffs at 110 N (60–200 N) = 440 N (240–800 N).
    expect(fcDamage.holdingForceN.value).toBe(440)
    expect(fcDamage.holdingForceN.low).toBe(240)
    expect(fcDamage.holdingForceN.high).toBe(800)
    expect(estimates.some((e) => e.includes(fc.id) && e.includes('standoffs'))).toBe(true)

    // Explicit attachment and fastener count override the kind default and pass saveAssemblySchema.
    const updated = updatePart(doc, fc.id, { attachment: 'screws', fasteners: 2 })
    expect(
      saveAssemblySchema.safeParse({ ...updated, projectId: '00000000-0000-4000-8000-000000000000', baseRevision: 0 }).success,
    ).toBe(true)
    const updatedFc = damageConfig(updated, geo, baseComponents).config.parts.find((p) => p.partId === fc.id)!
    expect(updatedFc.holdingForceN.value).toBe(800)
    expect(updatedFc.holdingForceN.low).toBe(400)
    expect(updatedFc.holdingForceN.high).toBe(1600)
  })

  it('a measured value wins', () => {
    const { doc, geo } = buildPreset(survey)
    const p13Id = '0b593a6b-7366-57ee-88a6-f71140d38214'
    const p13 = baseComponents[p13Id]!
    const withMeasuredProp: ComponentIndex = {
      ...baseComponents,
      [p13Id]: {
        ...p13,
        specs: {
          ...p13.specs,
          flexuralStrength: { value: 820e6, unit: 'Pa', source: 'measured', condition: '3-point bend coupon' },
        },
      },
    }

    const { config } = damageConfig(doc, geo, withMeasuredProp)
    for (const prop of config.propellers) {
      expect(prop.strengthPa.source).toBe('measured')
      expect(prop.strengthPa.value).toBe(820e6)
      expect(prop.strengthPa.low).toBeUndefined()
      expect(prop.strengthPa.high).toBeUndefined()
    }

    // A part-level measured override also wins over the library record.
    const firstProp = doc.parts.find((p) => p.kind === 'propeller')!
    const overriddenDoc = updatePart(doc, firstProp.id, {
      overrides: {
        ...firstProp.overrides,
        flexuralStrength: { value: 910e6, unit: 'Pa', source: 'measured', condition: 'lot test' },
      },
    })
    const overridden = damageConfig(overriddenDoc, geo, withMeasuredProp).config.propellers.find((p) => p.partId === firstProp.id)!
    expect(overridden.strengthPa.source).toBe('measured')
    expect(overridden.strengthPa.value).toBe(910e6)
  })

  it('scales the nearest station table by diameter for a propeller without stations', () => {
    const customPropId = '00000000-0000-4000-8000-000000000099'
    const customProp: Component = {
      id: customPropId,
      category: 'propeller',
      name: 'Custom 9x4.5 prop',
      manufacturer: null,
      notes: null,
      origin: 'user',
      schemaVersion: 1,
      revision: 0,
      createdAt: '2026-12-11T00:00:00Z',
      updatedAt: '2026-12-11T00:00:00Z',
      specs: {
        diameter: { value: 9, unit: 'in', source: 'user' },
        pitch: { value: 4.5, unit: 'in', source: 'user' },
        blades: { value: 3, source: 'user' },
      },
    }
    const components: ComponentIndex = { ...baseComponents, [customPropId]: customProp }
    const frame = survey.frame
    const geo = buildFrame('quad-x', frame, {})
    const addedMotor = addPart({ frame, motors: {}, parts: [] }, 'motor', { kind: 'mount', id: 'motor-1' }, frame.armThickness, '00000000-0000-4000-8000-000000000001')
    const addedProp = addPart(addedMotor.doc, 'propeller', { kind: 'part', id: addedMotor.part.id }, frame.armThickness, '00000000-0000-4000-8000-000000000002')
    const doc = updatePart(addedProp.doc, addedProp.part.id, { name: 'Custom 9x4.5 prop', componentId: customPropId })

    const { config, estimates } = damageConfig(doc, geo, components)
    expect(damageConfigSchema.parse(config)).toEqual(config)
    expect(config.propellers).toHaveLength(1)
    const prop = config.propellers[0]!
    expect(prop.blades).toBe(3)
    // Nearest R0 table to 9 in (R = 114.3 mm) is APC 10x4.5MR (10 in, R = 127 mm) -> scale = 0.9.
    const s = 9 / 10
    expect(Math.abs(prop.stations[0]!.rM - 0.0178 * s)).toBeLessThan(1e-12)
    expect(Math.abs(prop.stations[0]!.areaM2 - 40.66e-6 * s ** 2)).toBeLessThan(1e-15)
    expect(Math.abs(prop.stations[0]!.sectionModulusM3 - 15.422e-9 * s ** 3)).toBeLessThan(1e-18)
    expect(Math.abs(prop.stations[0]!.secondMomentM4 - 23.401e-12 * s ** 4)).toBeLessThan(1e-21)
    expect(prop.strengthPa.note).toContain('scaled by diameter')
    expect(prop.strengthPa.note).toContain('APC 10x4.5MR')
    expect(estimates.some((e) => e.includes('Custom 9x4.5 prop') && e.includes('scaled by diameter'))).toBe(true)
  })
})
