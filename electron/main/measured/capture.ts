import { aircraftUnits, unknownFact, type AircraftComponent, type AircraftIdentity, type AircraftSpec } from '../../../src/domain/aircraft-identity'
import { byCanonicalContent, canonical } from '../../../src/domain/canonical-json'
import { massProperties } from '../../../src/domain/mass'
import { dimensionOf, toSI } from '../../../src/domain/units'
import { effectiveShape, linkedComponent, type ComponentIndex } from '../../../src/features/workshop/links'
import { massBodies, motorInputs } from '../../../src/features/workshop/mass-input'
import { buildFrame } from '../../../src/three/frame-geometry'
import { COMPONENT_FIELDS, componentFieldApplies, type SpecValue } from '../../ipc/component-fields'
import type { AssemblyPart, CaptureAircraftInput } from '../../ipc/contract'
import type { Repositories } from '../db/repositories'

function specValue(spec: SpecValue): AircraftSpec {
  if ('unit' in spec) return { value: toSI(spec.value, spec.unit), dimension: dimensionOf(spec.unit) }
  const { value } = spec
  if (Array.isArray(value)) return { ports: byCanonicalContent(value) }
  if (typeof value !== 'object') return value
  return {
    dimensions: Object.fromEntries(Object.entries(value.units).map(([key, unit]) => [key, dimensionOf(unit)])),
    rows: byCanonicalContent(value.rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, cell]) => {
      const unit = value.units[key]
      return [key, typeof cell === 'number' && unit ? toSI(cell, unit) : cell]
    })))),
  }
}

function description(part: AssemblyPart | undefined, components: ComponentIndex): AircraftComponent {
  const component = part && linkedComponent(part, components)
  if (!component) return unknownFact(part ? 'Part has no resolved catalog description' : 'Part is absent from the design')
  const role = component.specs.role?.value
  const fields = COMPONENT_FIELDS[component.category].filter(({ key }) => key !== 'price' &&
    componentFieldApplies(component.category, typeof role === 'string' ? role : undefined, key))
  return {
    category: component.category, name: component.name, manufacturer: component.manufacturer || unknownFact('Manufacturer not recorded'),
    specs: Object.fromEntries(fields.map(({ key }) => {
      const spec = component.specs[key]
      return [key, spec ? specValue(spec) : unknownFact('Specification not recorded')]
    })),
  }
}

export function captureContent(repos: Repositories, input: CaptureAircraftInput): AircraftIdentity {
  const project = repos.projects.get(input.projectId)
  const assembly = repos.assemblies.load(project.id)
  const components = Object.fromEntries(repos.components.list().map((component) => [component.id, component]))
  const assets = Object.fromEntries(repos.assets.list().map((asset) => [asset.id, asset]))
  const geometry = buildFrame(project.frameType, assembly.frame, assembly.motors)
  const bodies = massBodies(assembly, geometry, components, assets)
  const bodyById = new Map(bodies.map((body) => [body.id, body]))
  const leadMasses = new Map<string, number>()
  for (const { massOnlyFor, massKg } of bodies) {
    if (massOnlyFor !== undefined && massKg !== null) leadMasses.set(massOnlyFor, (leadMasses.get(massOnlyFor) ?? 0) + massKg)
  }
  // Stable summation across part reordering and UUID remapping.
  const orderedBodies = bodies.map((body) => {
    const target = body.massOnlyFor && bodyById.get(body.massOnlyFor)
    const physical = ({ massKg, model, position, quaternion, override, inertiaShape, shape, spinInertia }: typeof body) =>
      ({ massKg, model, position, quaternion, override, shape: inertiaShape ?? shape, spinInertia })
    return { body, key: canonical([physical(body), target ? physical(target) : null, leadMasses.get(body.id) ?? 0]) }
  }).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  const properties = massProperties(orderedBodies.map(({ body }) => body))
  const missing = unknownFact('One or more masses are absent from the design')
  const missingGeometry = assembly.parts.some(({ shape }) => shape.type === 'model' && !assets[shape.assetId])
  const geometryUnknown = unknownFact('One or more model geometries are unavailable')
  const parts = assembly.parts.map((part): AircraftIdentity['parts'][number] => {
    const body = bodyById.get(part.id)!
    const shape = effectiveShape(part, components)
    const designShape = shape.type === 'model' ? {
      type: shape.type, sha256: shape.assetId, scaleToM: toSI(1, shape.units), upAxis: shape.upAxis,
    } : shape
    return {
      kind: part.kind, component: description(part, components), positionM: body.position, rotation: body.quaternion,
      massKg: body.massKg === null ? unknownFact('Part mass not recorded') : body.massKg + (leadMasses.get(part.id) ?? 0),
      shape: designShape,
      inertiaOverride: body.override ? { tensor: body.override.inertia, comOffsetM: body.override.comOffset } : unknownFact('No explicit inertia override'),
    }
  })
  const motors = motorInputs(assembly, geometry, components, assets).map((motor, index) => {
    const mount = geometry.motors[index]!
    const part = assembly.parts.find(({ id }) => id === motor.partId)
    const prop = part && assembly.parts.find(({ kind, parentId }) => kind === 'propeller' && parentId === part.id)
    const unavailable = unknownFact('Motor mount is unpopulated')
    return {
      index, positionM: !part ? unavailable : missingGeometry ? geometryUnknown : motor.position,
      thrustAxis: part ? motor.thrustAxis : unavailable,
      spin: assembly.motors[mount.id]?.spin ?? unknownFact('Motor spin was not explicitly recorded'),
      motor: description(part, components), propeller: description(prop, components),
    }
  })
  const board = parts.filter(({ kind }) => kind === 'flight-controller').map(({ component }) => component)
  const battery = parts.filter(({ kind }) => kind === 'battery').map(({ component }) => component)
  return {
    version: 1, frame: 'FLU', units: aircraftUnits, frameDesign: { type: project.frameType, ...assembly.frame },
    massKg: properties.missingMass.length ? missing : properties.totalMassKg,
    cgM: missingGeometry ? geometryUnknown : properties.missingMass.length ? missing : properties.com ?? missing,
    inertiaKgM2: missingGeometry ? geometryUnknown : properties.missingMass.length ? missing : properties.inertia ?? missing,
    motors, parts, board: board.length ? board : unknownFact('Flight controller not recorded'),
    battery: battery.length ? battery : unknownFact('Battery not recorded'),
    firmware: input.firmware ?? unknownFact('Firmware not recorded'), calibration: input.calibration ?? unknownFact('Calibration not recorded'),
  }
}
