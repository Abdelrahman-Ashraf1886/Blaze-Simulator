import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import seed from '../../database/seed/components.v1.json'
import type { Component } from '../../electron/ipc/component-fields'
import type { AssemblyDocument } from '../../electron/ipc/contract'
import { lowestPoint } from '../../src/domain/collisions'
import { massProperties, vehicleDefinition } from '../../src/domain/mass'
import { DRONE_PRESETS, presetAssembly } from '../../src/features/projects/presets'
import { areaInputs } from '../../src/features/workshop/aero-input'
import { interferenceInput } from '../../src/features/workshop/interference-input'
import type { ComponentIndex } from '../../src/features/workshop/links'
import { massBodies, motorInputs } from '../../src/features/workshop/mass-input'
import { wireHarness } from '../../src/features/workshop/wire-routes'
import { buildFrame } from '../../src/three/frame-geometry'

const components: ComponentIndex = Object.fromEntries((seed.components as unknown as Component[]).map((c) => [c.id, c]))
const preset = DRONE_PRESETS[0]!
let id = 0
const built = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components, () => String(++id))
const geo = buildFrame(preset.frameType, built.frame, built.motors)
const motor = built.parts.find((p) => p.kind === 'motor')!
const wire = built.wires!.find((w) => w.to.partId === motor.id && w.to.port === 'phases')!

function withoutLeads(doc: AssemblyDocument): AssemblyDocument {
  return { ...doc, parts: doc.parts.map((part) => {
    if (!part.overrides?.leadMass) return part
    const overrides = { ...part.overrides }
    delete overrides.leadMass
    return { ...part, overrides }
  }) }
}

const legacy = withoutLeads(built)
const singleLead = { ...legacy, parts: legacy.parts.map((p) => p.id === motor.id ? motor : p) }
const close = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1e-12)

describe('routed motor lead mass', () => {
  it('keeps the legacy bodies when no lead mass is set', () => {
    const before = massBodies({ ...legacy, wires: [] }, geo, components)
    expect(before.find((b) => b.id === motor.id)?.massKg).toBe(0.098)
    expect(massBodies(legacy, geo, components)).toEqual(before)
  })

  it('distributes the included 18 g and keeps the same collision geometry and ground clearance', () => {
    const before = massBodies(legacy, geo, components)
    const after = massBodies(singleLead, geo, components)
    const leads = after.filter((b) => b.massOnlyFor === motor.id)
    const route = wireHarness(singleLead, geo, components, {}).get(wire.id)!
    expect(leads).toHaveLength(route.points.length - 1)
    close(leads.reduce((sum, b) => sum + b.massKg!, 0), 0.018)
    const points = route.points.map((p) => new Vector3(...p))
    const lengths = points.slice(1).map((end, i) => end.distanceTo(points[i]!))
    const length = lengths.reduce((sum, segment) => sum + segment, 0)
    leads.forEach((lead, i) => {
      const start = points[i]!
      const end = points[i + 1]!
      expect(lead).toMatchObject({ id: `${motor.id}:lead:${i}`, name: `${motor.name} lead`, shape: { type: 'cylinder', radius: route.radius, halfHeight: lengths[i]! / 2 } })
      close(lead.massKg!, 0.018 * lengths[i]! / length)
      close(new Vector3(...lead.position).distanceTo(start.clone().lerp(end, 0.5)), 0)
      close(new Vector3(0, 0, 1).applyQuaternion(new Quaternion(...lead.quaternion)).distanceTo(end.clone().sub(start).normalize()), 0)
    })
    expect(after.find((b) => b.id === motor.id)).toEqual({ ...before.find((b) => b.id === motor.id), massKg: 0.08 })
    const oldMass = massProperties(before)
    const newMass = massProperties(after)
    close(newMass.totalMassKg, oldMass.totalMassKg)
    expect(newMass.inertia![2]).toBeLessThan(oldMass.inertia![2])
    expect(lowestPoint(after)).toBe(lowestPoint(before))
    // The battery is lower than the route, so also test where the leads extend below the physical bodies.
    const atMotor = after.filter((b) => b.id === motor.id || b.massOnlyFor === motor.id)
    expect(lowestPoint(atMotor)).toBe(lowestPoint(atMotor.slice(0, 1)))
    const oldVehicle = vehicleDefinition(oldMass, motorInputs(legacy, geo, components))!
    const newVehicle = vehicleDefinition(newMass, motorInputs(singleLead, geo, components))!
    expect(newVehicle.parts.map(({ partId, shape, pose }) => ({ partId, shape, pose })))
      .toEqual(oldVehicle.parts.map(({ partId, shape, pose }) => ({ partId, shape, pose })))
    expect(areaInputs(singleLead, geo, components)).toEqual(areaInputs(legacy, geo, components))
    expect(interferenceInput(singleLead, geo, components, {})).toEqual(interferenceInput(legacy, geo, components, {}))
  })

  it('leaves all bodies unchanged without a matching ESC phase wire', () => {
    const wires = built.wires!.filter((w) => w.id !== wire.id)
    expect(massBodies({ ...singleLead, wires }, geo, components)).toEqual(massBodies({ ...legacy, wires }, geo, components))
  })

  it('uses the component lead mass unless an instance override takes precedence', () => {
    const componentId = motor.componentId!
    const component = components[componentId]!
    const library = { ...components, [componentId]: { ...component, specs: { ...component.specs, leadMass: motor.overrides!.leadMass! } } }
    const doc = { ...legacy, parts: legacy.parts.filter((p) => p.kind !== 'motor' || p.id === motor.id) }
    const overridden = { ...doc, parts: doc.parts.map((p) => p.id === motor.id ? { ...p, overrides: { ...p.overrides, leadMass: { value: 99, unit: 'g' as const, source: 'user' as const } } } : p) }
    expect(massBodies(doc, geo, library).some((b) => b.massOnlyFor === motor.id)).toBe(true)
    expect(massBodies(overridden, geo, library)).toEqual(massBodies(doc, geo, components))
  })

  it.each(DRONE_PRESETS)('reports inertia before and after distributing leads on $name', (p) => {
    const doc = presetAssembly(p, { frame: p.frame, motors: {}, parts: [] }, components, () => String(++id))
    const frame = buildFrame(p.frameType, doc.frame, doc.motors)
    const bodies = massBodies(doc, frame, components)
    for (const part of doc.parts.filter((part) => part.kind === 'motor')) {
      close(bodies.filter((b) => b.massOnlyFor === part.id).reduce((sum, b) => sum + b.massKg!, 0), 0.018)
    }
    const before = massProperties(massBodies(withoutLeads(doc), frame, components))
    const after = massProperties(bodies)
    const moments = (mass: typeof before) => mass.inertia!.slice(0, 3).map((i) => i.toFixed(8)).join(' / ')
    console.log(`${p.id} Ixx/Iyy/Izz (kg·m²) ${moments(before)} → ${moments(after)}`)
  })
})
