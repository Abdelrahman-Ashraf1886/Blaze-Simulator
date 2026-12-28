import type { AssemblyDocument } from '../../../electron/ipc/contract'
import { autoWire } from '../../domain/wiring'
import { buildFrame, type FrameGeometry } from '../../three/frame-geometry'
import { wiringParts } from '../workshop/wiring-input'
import { addPart, attach, subtreeIds, updatePart, type AttachTarget } from '../workshop/assembly-ops'
import { effectiveShape, type ComponentIndex } from '../workshop/links'
import { massState } from '../workshop/mass-input'
import { ALTITUDE_M, BODY_CD, GROUND, MN3110_MOTOR, mnProp, type DronePreset, type PresetPartPlacement } from './preset-definitions'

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
  const place = ({ kind, componentId, custom, overrides, at, lift, yawDeg }: PresetPartPlacement, target: AttachTarget) => {
    const added = addPart(doc, kind, { kind: 'none' }, frameTop, newId(), {}, shapeOf)
    doc = updatePart(added.doc, added.part.id, custom
      ? { name: custom.name, shape: custom.shape, mass: { valueKg: custom.massKg, source: 'user' } }
      : {
        componentId,
        ...(componentId && components[componentId]?.category === 'power-module' && { name: 'Power module 1' }),
        ...(overrides && { overrides }),
      })
    doc = attach(doc, geo, added.part.id, target, {}, shapeOf)
    // Apply the offset and yaw relative to the rested pose from attach.
    if (at !== undefined || lift !== undefined || yawDeg !== undefined) {
      const z = doc.parts.find((p) => p.id === added.part.id)!.position[2]
      const [x, y] = at ?? [0, 0]
      const yaw = ((yawDeg ?? 0) * Math.PI) / 180
      doc = updatePart(doc, added.part.id, { position: [x, y, z + (lift ?? 0)], rotation: [0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)] })
    }
    return added.part.id
  }
  for (const m of geo.motors) {
    place({ kind: 'motor', componentId: preset.motor, overrides: MN3110_MOTOR }, { kind: 'mount', id: m.id })
    place({ kind: 'propeller', componentId: preset.propeller, overrides: mnProp(preset.propeller) }, { kind: 'mount', id: m.id })
  }
  const ids = new Map<string, string>()
  for (const part of preset.parts) {
    const target: AttachTarget = part.on.startsWith('@')
      ? { kind: 'part', id: ids.get(part.on.slice(1))! }
      : { kind: 'mount', id: part.on }
    ids.set(part.key, place(part, target))
  }
  doc = { ...doc, wires: autoWire(wiringParts(doc, geo, components), newId).wires }
  return balance(doc, geo, components, ids.get('battery')!)
}

/** Slides the battery under the plate until the centre of mass is midway between the motors, as a builder would. */
function balance(doc: AssemblyDocument, geo: FrameGeometry, components: ComponentIndex, batteryId: string): AssemblyDocument {
  const movingIds = subtreeIds(doc, batteryId)
  // Moving the battery can also move the cables routed around it, and the motor-lead mass along them,
  // so one step lands only close: repeat until centred.
  let next = doc
  for (let i = 0; i < 8; i++) {
    const { com, totalMassKg, parts } = massState(next, geo, components).mp
    const massKg = parts.reduce((sum, part) => sum + (movingIds.has(part.partId) ? part.massKg : 0), 0)
    if (!com || !massKg || Math.hypot(com[0], com[1]) < 1e-12) return next
    const [x, y, z] = next.parts.find((p) => p.id === batteryId)!.position
    const k = totalMassKg / massKg
    // The bottom mount is turned half a turn about x, so its y runs the other way.
    next = updatePart(next, batteryId, { position: [x - com[0] * k, y + com[1] * k, z] })
  }
  return next
}
