/**
 * Ready-to-fly drones: a frame plus parts linked to built-in catalog components
 * (database/seed/components.v1.json), so every catalog spec keeps its cited source.
 *
 * The values no source states for these builds are filled as the user's own entries
 * (source 'user'), so the build is ready to fly; each is an estimate to replace:
 * - on the parts (rotor inertia, reference density, prop bore, pack internal resistance):
 *   instance overrides whose condition reads "Preset estimate (...)", shown with the part;
 *   the shared library records stay untouched;
 * - on the assembly (frame mass, body drag, ground coefficients, altitude, cut-off): their
 *   fields carry no condition, so `presetEstimates` lists them in the New project dialog.
 * The estimates follow the 4.9 catalogue quad fixture (tests/unit/scenario-protocol.test.ts).
 * The harness is the Electrical Designer's auto-wire.
 */
import type { AssemblyDocument, FrameParams, FrameType, PartKind } from '../../../electron/ipc/contract'
import type { SpecValue } from '../../../electron/ipc/component-fields'
import { autoWire } from '../../domain/wiring'
import { buildFrame } from '../../three/frame-geometry'
import { wiringParts } from '../workshop/wiring-input'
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
  tekko4in1: 'b80c76e1-16e2-5694-84f6-7231953becc4',
  p13: '0b593a6b-7366-57ee-88a6-f71140d38214',
  p15: '5a8f99af-4271-5877-b66e-3170dbccfe98',
  tattu5200: '3a9a633d-bb04-5d1e-9665-d15aeaa89d6b',
  gensace3600: 'f9dce680-adf3-5e24-a58f-891aa138ae8a',
} as const

/** A part: its kind, catalog component, and where it goes (a mount id, or `@<key>` = on that part). */
interface PresetPart {
  key: string
  kind: PartKind
  componentId: string
  on: string
  overrides?: Record<string, SpecValue>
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
  /** Preset estimate of the bare frame (plates, arms, hardware), kg. */
  frameMassKg: number
  /**
   * Battery cut-off as charge drawn, mAh: 80 % of the pack's stated capacity (common LiPo practice).
   * Not a voltage: the engine holds V_oc at the stated nominal (src/domain/propulsion.ts batteryModel),
   * so a voltage cut-off would only trip on a current spike, never on depletion.
   */
  cutoffMah: number
  /** Caveat shown with the preset, e.g. a hover point outside the cited bench data. */
  note?: string
}

const estimate = (what: string) => `Preset estimate (${what}); measure and replace`
/** The 4.9 catalogue fixture's MN3110 KV470 entries: rotor inertia, and the bench air its T-Motor table was taken in. */
const MN3110_MOTOR: Record<string, SpecValue> = {
  rotorInertia: { value: 150, unit: 'g·cm²', source: 'user', condition: estimate('MN3110 bell and shaft') },
  referenceDensity: { value: 1.225, unit: 'kg/m³', source: 'user', condition: estimate('T-Motor bench air taken as sea-level standard') },
}
/** T-Motor states no bore for these props; they are sold for the MN series' 4 mm shaft. */
const MN_PROP: Record<string, SpecValue> = {
  boreDiameter: { value: 4, unit: 'mm', source: 'user', condition: estimate('fits the MN3110 4 mm shaft; check on assembly') },
}
const packResistance = (mOhm: number): Record<string, SpecValue> => ({
  internalResistance: { value: mOhm, unit: 'mΩ', source: 'user', condition: estimate('whole 4S pack, 25 °C') },
})

const avionics = (gps: string, power: string, battery: string, packMOhm: number): PresetPart[] => [
  { key: 'esc', kind: 'esc', componentId: C.tekko4in1, on: 'plate-top' },
  { key: 'fc', kind: 'flight-controller', componentId: C.pixhawk6c, on: '@esc' },
  { key: 'gps', kind: 'gps', componentId: gps, on: '@fc' },
  { key: 'battery', kind: 'battery', componentId: battery, on: 'plate-bottom', overrides: packResistance(packMOhm) },
  { key: 'power', kind: 'payload', componentId: power, on: '@battery' },
]

/**
 * All three use the MN3110 KV470: its T-Motor bench table covers the 13" and 15" props on 4S,
 * and those props state their hand (pairs) and fit the 4 mm shaft. The KV700/KV780 tables
 * have no 4S rows for a cataloged prop that does, so they are not used here.
 */
export const DRONE_PRESETS: readonly DronePreset[] = [
  {
    id: 'survey-quad-13',
    name: '13-inch survey quad',
    description: 'MN3110 KV470, T-Motor 13×4.4 props, 4S 5200 mAh, Pixhawk 6C, M10 GPS, SiK radio',
    frameType: 'quad-x',
    frame: { motorDiagonal: 0.55, armWidth: 0.02, armThickness: 0.004, plateSize: 0.12 },
    motor: C.mn3110kv470,
    propeller: C.p13,
    parts: [...avionics(C.m10, C.pm02, C.tattu5200, 12), { key: 'radio', kind: 'sensor', componentId: C.sik100, on: '@power' }],
    frameMassKg: 0.3,
    cutoffMah: 4160,
  },
  {
    id: 'endurance-quad-15',
    name: '15-inch endurance quad',
    description: 'MN3110 KV470, T-Motor 15×5 props, 4S 5200 mAh, Pixhawk 6C, M10 GPS',
    frameType: 'quad-x',
    frame: { motorDiagonal: 0.65, armWidth: 0.022, armThickness: 0.005, plateSize: 0.14 },
    motor: C.mn3110kv470,
    propeller: C.p15,
    parts: avionics(C.m10, C.pm02, C.tattu5200, 12),
    frameMassKg: 0.36,
    cutoffMah: 4160,
    note: 'Hovers at about 350 gf per motor, below the lowest 15×5 row of the T-Motor bench table (460 gf): hover current and endurance are extrapolated.',
  },
  {
    id: 'light-quad-13',
    name: '13-inch light quad',
    description: 'MN3110 KV470, T-Motor 13×4.4 props, 4S 3600 mAh, Pixhawk 6C, M9N GPS',
    frameType: 'quad-x',
    frame: { motorDiagonal: 0.55, armWidth: 0.018, armThickness: 0.004, plateSize: 0.11 },
    motor: C.mn3110kv470,
    propeller: C.p13,
    parts: avionics(C.m9n, C.pm06, C.gensace3600, 14),
    frameMassKg: 0.27,
    cutoffMah: 2880,
    note: 'Hovers at about 270 gf per motor, just below the lowest 13×4.4 row of the T-Motor bench table (290 gf): hover current and endurance are slightly extrapolated.',
  },
]

const BODY_CD = 1.1
const GROUND = { friction: 0.6, restitution: 0.1 }
const ALTITUDE_M = 0

/** The assembly-level values the preset fills that no source states (their fields carry no condition). */
export function presetEstimates(preset: DronePreset): string[] {
  return [
    `Frame mass ${preset.frameMassKg} kg`,
    `Body drag C_d ${BODY_CD} on every axis`,
    `Ground friction ${GROUND.friction}, restitution ${GROUND.restitution}`,
    `Ambient altitude ${ALTITUDE_M} m (sea-level air)`,
    `Battery cut-off at ${preset.cutoffMah} mAh drawn (80 % of capacity)`,
  ]
}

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
    place('propeller', preset.propeller, { kind: 'mount', id: m.id }, MN_PROP)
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
