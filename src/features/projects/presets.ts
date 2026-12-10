import type { AssemblyDocument, PartKind } from '../../../electron/ipc/contract'
import type { SpecValue } from '../../../electron/ipc/component-fields'
import { autoWire } from '../../domain/wiring'
import { buildFrame } from '../../three/frame-geometry'
import { wiringParts } from '../workshop/wiring-input'
import { addPart, attach, updatePart, type AttachTarget } from '../workshop/assembly-ops'
import { effectiveShape, type ComponentIndex } from '../workshop/links'
import { ALTITUDE_M, BODY_CD, GROUND, MN3110_MOTOR, mnProp, type DronePreset } from './preset-definitions'

export { DRONE_PRESETS, presetEstimates, type DronePreset } from './preset-definitions'

/** Builds the preset's parts onto an empty assembly document. */
export function presetAssembly(
  preset: DronePreset,
  base: AssemblyDocument,
  components: ComponentIndex,
  newId: () => string = () => crypto.randomUUID(),
): AssemblyDocument {
  const geo = buildFrame(preset.frameType, preset.frame, base.motors)
  const frameTop = geo.plates[0]?.position[2] ?? 0
  let doc: AssemblyDocument = {
    ...base,
    frame: preset.frame,
    parts: [],
    frameMass: { valueKg: preset.frameMassKg, source: 'user' },
    bodyDrag: { cd: [BODY_CD, BODY_CD, BODY_CD], source: 'user' },
    environment: { ground: { ...GROUND }, obstacles: [] },
    flight: { ambientAltitudeM: ALTITUDE_M, temperatureC: null, cutoffType: 'chargeMah', cutoffValue: preset.cutoffMah },
  }
  const shapeOf = (p: AssemblyDocument['parts'][number]) => effectiveShape(p, components)
  const place = (kind: PartKind, componentId: string, target: AttachTarget, overrides?: Record<string, SpecValue>) => {
    const added = addPart(doc, kind, { kind: 'none' }, frameTop, newId(), {}, shapeOf)
    doc = updatePart(added.doc, added.part.id, { componentId, ...(overrides && { overrides }) })
    doc = attach(doc, geo, added.part.id, target, {}, shapeOf)
    return added.part.id
  }
  for (const m of geo.motors) {
    place('motor', preset.motor, { kind: 'mount', id: m.id }, MN3110_MOTOR)
    place('propeller', preset.propeller, { kind: 'mount', id: m.id }, mnProp(preset.propeller))
  }
  const ids = new Map<string, string>()
  for (const part of preset.parts) {
    const target: AttachTarget = part.on.startsWith('@')
      ? { kind: 'part', id: ids.get(part.on.slice(1))! }
      : { kind: 'mount', id: part.on }
    ids.set(part.key, place(part.kind, part.componentId, target, part.overrides))
  }
  return { ...doc, wires: autoWire(wiringParts(doc, geo, components), newId).wires }
}
