/**
 * Ready-to-load drones: a frame plus parts linked to built-in catalog components
 * (database/seed/components.v1.json), so every spec keeps its cited source. Values the
 * catalog does not state (frame mass, body drag, flight conditions, wiring) stay empty
 * for the user, as in any project; the Ready-to-fly checklist lists them.
 */
import type { AssemblyDocument, FrameParams, FrameType, PartKind } from '../../../electron/ipc/contract'
import { buildFrame } from '../../three/frame-geometry'
import { addPart, attach, updatePart, type AttachTarget } from '../workshop/assembly-ops'
import { effectiveShape, type ComponentIndex } from '../workshop/links'

const C = {
  pixhawk6c: 'cfaa5fdd-37eb-56ed-a221-ef1f57b05567',
  pm02: 'dca7630f-6f8a-5600-aa25-7ea420e099fb',
  pm06: 'd3e0ee7d-a4ae-5d7c-99e7-16e7c283a504',
  m10: 'c72a4592-2579-5dad-bad2-dbec6c354f4f',
  m9n: '415b7b98-693a-5d84-8332-e02c0b850d10',
  sik100: '9198d12b-32af-5f85-ba16-f4255f550b96',
  mn3110kv470: 'ed8bd3e2-a6fa-555f-acae-018e66ef83fd',
  mn3110kv700: '848ce891-d434-50bd-93b7-ee012c0129f8',
  mn3110kv780: '6a181aa7-121d-543a-ac2d-6d6864946c88',
  tekko4in1: 'b80c76e1-16e2-5694-84f6-7231953becc4',
  prop10: 'fa9ebd61-c209-545c-94c2-ab6bbb2659a8',
  prop12: '55f67cb7-059d-5799-b653-329e351076a0',
  tattu5200: '3a9a633d-bb04-5d1e-9665-d15aeaa89d6b',
  gensace3600: 'f9dce680-adf3-5e24-a58f-891aa138ae8a',
} as const

/** A part: its kind, catalog component, and where it goes (a mount id, or `@<key>` = on that part). */
interface PresetPart {
  key: string
  kind: PartKind
  componentId: string
  on: string
}

export interface DronePreset {
  id: string
  name: string
  description: string
  frameType: FrameType
  frame: FrameParams
  /** Fitted to every motor mount: a motor with its propeller on top. */
  motor: string
  propeller: string
  parts: PresetPart[]
}

const avionics = (gps: string, power: string, battery: string): PresetPart[] => [
  { key: 'esc', kind: 'esc', componentId: C.tekko4in1, on: 'plate-top' },
  { key: 'fc', kind: 'flight-controller', componentId: C.pixhawk6c, on: '@esc' },
  { key: 'gps', kind: 'gps', componentId: gps, on: '@fc' },
  { key: 'battery', kind: 'battery', componentId: battery, on: 'plate-bottom' },
  { key: 'power', kind: 'payload', componentId: power, on: '@battery' },
]

export const DRONE_PRESETS: readonly DronePreset[] = [
  {
    id: 'survey-quad-10',
    name: '10-inch survey quad',
    description: 'MN3110 KV700, 10×4.5 props, 4S 5200 mAh, Pixhawk 6C, M10 GPS',
    frameType: 'quad-x',
    frame: { motorDiagonal: 0.45, armWidth: 0.02, armThickness: 0.004, plateSize: 0.12 },
    motor: C.mn3110kv700,
    propeller: C.prop10,
    parts: [...avionics(C.m10, C.pm02, C.tattu5200), { key: 'radio', kind: 'sensor', componentId: C.sik100, on: '@power' }],
  },
  {
    id: 'endurance-quad-12',
    name: '12-inch endurance quad',
    description: 'MN3110 KV470, 12×4.5 props, 4S 5200 mAh, Pixhawk 6C, M10 GPS',
    frameType: 'quad-x',
    frame: { motorDiagonal: 0.5, armWidth: 0.022, armThickness: 0.005, plateSize: 0.14 },
    motor: C.mn3110kv470,
    propeller: C.prop12,
    parts: avionics(C.m10, C.pm02, C.tattu5200),
  },
  {
    id: 'light-quad-10',
    name: '10-inch light quad',
    description: 'MN3110 KV780, 10×4.5 props, 4S 3600 mAh, Pixhawk 6C, M9N GPS',
    frameType: 'quad-x',
    frame: { motorDiagonal: 0.42, armWidth: 0.018, armThickness: 0.004, plateSize: 0.11 },
    motor: C.mn3110kv780,
    propeller: C.prop10,
    parts: avionics(C.m9n, C.pm06, C.gensace3600),
  },
]

/** Builds the preset's parts onto an empty assembly document. */
export function presetAssembly(
  preset: DronePreset,
  base: AssemblyDocument,
  components: ComponentIndex,
  newId: () => string = () => crypto.randomUUID(),
): AssemblyDocument {
  const geo = buildFrame(preset.frameType, preset.frame, base.motors)
  const frameTop = geo.plates[0]?.position[2] ?? 0
  let doc: AssemblyDocument = { ...base, frame: preset.frame, parts: [] }
  const shapeOf = (p: AssemblyDocument['parts'][number]) => effectiveShape(p, components)
  const place = (kind: PartKind, componentId: string, target: AttachTarget) => {
    const added = addPart(doc, kind, { kind: 'none' }, frameTop, newId(), {}, shapeOf)
    doc = updatePart(added.doc, added.part.id, { componentId })
    doc = attach(doc, geo, added.part.id, target, {}, shapeOf)
    return added.part.id
  }
  for (const m of geo.motors) {
    place('motor', preset.motor, { kind: 'mount', id: m.id })
    place('propeller', preset.propeller, { kind: 'mount', id: m.id })
  }
  const ids = new Map<string, string>()
  for (const part of preset.parts) {
    const target: AttachTarget = part.on.startsWith('@')
      ? { kind: 'part', id: ids.get(part.on.slice(1))! }
      : { kind: 'mount', id: part.on }
    ids.set(part.key, place(part.kind, part.componentId, target))
  }
  return doc
}
