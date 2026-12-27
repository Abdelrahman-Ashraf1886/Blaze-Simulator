/**
 * Ready-to-fly drones: a frame plus parts linked to built-in catalog components
 * (database/seed/components.v1.json), so every catalog spec keeps its cited source.
 *
 * The values no source states for these builds are filled as the user's own entries
 * (source 'user'), so the build is ready to fly; each is an estimate to replace:
 * - on the parts (rotor inertia, reference density, prop bore, propeller inertia, pack internal resistance):
 *   instance overrides whose condition reads "Preset estimate (...)", shown with the part;
 *   the shared library records stay untouched;
 * - on the assembly (frame mass, body drag, ground coefficients, altitude, cut-off): their
 *   fields carry no condition, so `presetEstimates` lists them in the New project dialog.
 * The estimates follow the 4.9 catalogue quad fixture (tests/unit/scenario-protocol.test.ts), all except the two inertias.
 * The harness is the Electrical Designer's auto-wire.
 */
import type { FrameParams, FrameType, PartKind, PartShape } from '../../../electron/ipc/contract'
import type { SpecValue } from '../../../electron/ipc/component-fields'

const C = {
  pixhawk6c: 'cfaa5fdd-37eb-56ed-a221-ef1f57b05567',
  pm02: 'dca7630f-6f8a-5600-aa25-7ea420e099fb',
  pm06: 'd3e0ee7d-a4ae-5d7c-99e7-16e7c283a504',
  m10: 'c72a4592-2579-5dad-bad2-dbec6c354f4f',
  m9n: '415b7b98-693a-5d84-8332-e02c0b850d10',
  sik100: '9198d12b-32af-5f85-ba16-f4255f550b96',
  rp3: '02497265-f6f7-4e17-bd1e-f5f3345e4c9b',
  mn3110kv470: 'ed8bd3e2-a6fa-555f-acae-018e66ef83fd',
  tekko4in1: 'b80c76e1-16e2-5694-84f6-7231953becc4',
  tekko45a: 'e739b0af-1cdb-5887-9f28-b23d0f538d87',
  p13: '0b593a6b-7366-57ee-88a6-f71140d38214',
  p15: '5a8f99af-4271-5877-b66e-3170dbccfe98',
  tattu5200: '3a9a633d-bb04-5d1e-9665-d15aeaa89d6b',
  gensace3600: 'f9dce680-adf3-5e24-a58f-891aa138ae8a',
} as const

export type PresetPartPlacement = (
  | { componentId: string; custom?: never; overrides?: Record<string, SpecValue> }
  | { componentId?: never; custom: { name: string; shape: PartShape; massKg: number; estimate: string }; overrides?: never }
) & {
  kind: PartKind
  /** Spot on the mount, metres from its centre: x and y. Default the centre. */
  at?: [number, number]
  /** Metres to add to the rested z in the mount's axes. Default 0. */
  lift?: number
  /** Turn about the mount's z axis, degrees. Default 0. */
  yawDeg?: number
}

/** A part and where it goes (a mount id, or `@<key>` = on that part). */
type PresetPart = PresetPartPlacement & {
  key: string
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
/** MN3110 KV470 entries: rotor inertia from src/three/catalog/mn3110.physics.json (no longer the 4.9 fixture), and the bench air its T-Motor table was taken in. */
export const MN3110_MOTOR: Record<string, SpecValue> = {
  leadMass: { value: 18, unit: 'g', source: 'user', condition: estimate('T-Motor: 98 g with cables, 80 g without; the 18 g difference is the leads') },
  rotorInertia: { value: 88, unit: 'g·cm²', source: 'user', condition: estimate('MN3110 bell, magnets and shaft, calculated from its 3D model; likely 67 to 101') },
  referenceDensity: { value: 1.225, unit: 'kg/m³', source: 'user', condition: estimate('T-Motor bench air taken as sea-level standard') },
}
// The rod model's m R²/3 is about 70 % higher than APC's published values, which are 0.18 to 0.20 m R².
const PROP_INERTIA_GCM2: Readonly<Record<string, number>> = {
  [C.p13]: 735,
  [C.p15]: 1450,
}

/** T-Motor states no bore or inertia for these props; they are sold for the MN series' 4 mm shaft. */
export function mnProp(componentId: string): Record<string, SpecValue> {
  const bore: SpecValue = { value: 4, unit: 'mm', source: 'user', condition: estimate('fits the MN3110 4 mm shaft; check on assembly') }
  const inertia = Object.hasOwn(PROP_INERTIA_GCM2, componentId) ? PROP_INERTIA_GCM2[componentId] : undefined
  if (inertia === undefined) return { boreDiameter: bore }
  return {
    boreDiameter: bore,
    momentOfInertia: { value: inertia, unit: 'g·cm²', source: 'user', condition: estimate("0.19 m R², from APC's published propellers; T-Motor states none") },
  }
}
const packResistance = (mOhm: number): Record<string, SpecValue> => ({
  internalResistance: { value: mOhm, unit: 'mΩ', source: 'user', condition: estimate('whole 4S pack, 25 °C') },
})

const PIXHAWK_6C_LENGTH_M = 0.0848
const GPS_MAST_RADIUS_M = 0.005
const GPS_MAST_GRID_M = 0.005
// x = -(Pixhawk length / 2 + 2 mm clearance + mast radius), rounded away from zero to the 5 mm grid.
const GPS_MAST_X_M = -Math.ceil((PIXHAWK_6C_LENGTH_M / 2 + 0.002 + GPS_MAST_RADIUS_M) / GPS_MAST_GRID_M) * GPS_MAST_GRID_M

const STANDOFF_HEIGHT_M = 0.01
const STANDOFF_HALF_PITCH_M = 0.01525 // Tekko32 4-in-1 library mounting pattern: 30.5 × 30.5 mm.
const STANDOFF_OFFSETS: [number, number][] = [
  [-STANDOFF_HALF_PITCH_M, -STANDOFF_HALF_PITCH_M],
  [-STANDOFF_HALF_PITCH_M, STANDOFF_HALF_PITCH_M],
  [STANDOFF_HALF_PITCH_M, -STANDOFF_HALF_PITCH_M],
  [STANDOFF_HALF_PITCH_M, STANDOFF_HALF_PITCH_M],
]
const TATTU_5200_WIDTH_M = 0.045 // library width
const GENS_ACE_3600_WIDTH_M = 0.04412 // library width

/** One 45A ESC centred under each arm. The catalog's 34.3 mm width lies along the part's y, so turn it 90 degrees to run along the arm. */
const armEscs = (arms: number): PresetPart[] =>
  Array.from({ length: arms }, (_, index) => ({ key: `esc${index + 1}`, kind: 'esc', componentId: C.tekko45a, on: `arm-${index + 1}`, yawDeg: 90 }))

/** `escs` = null: the 4-in-1 on the plate with the Pixhawk above it on standoffs; otherwise the ESCs given, and the Pixhawk straight on the top plate. */
const avionics = (gps: string, power: string, powerY: number, battery: string, batteryWidth: number, packMOhm: number, escs: PresetPart[] | null = null): PresetPart[] => [
  ...(escs ?? [
    { key: 'esc', kind: 'esc', componentId: C.tekko4in1, on: 'plate-top' } satisfies PresetPart,
    ...STANDOFF_OFFSETS.map<PresetPart>((at, index) => ({
      key: `standoff${index + 1}`,
      kind: 'custom',
      custom: {
        name: 'Nylon standoff',
        shape: { type: 'cylinder', radius: 0.0025, height: STANDOFF_HEIGHT_M },
        massKg: 0.0003,
        estimate: 'Stack standoffs M3 × 10 mm nylon, 0.3 g each (estimate)',
      },
      on: '@esc',
      at,
    })),
  ]),
  escs
    ? { key: 'fc', kind: 'flight-controller', componentId: C.pixhawk6c, on: 'plate-top' }
    : { key: 'fc', kind: 'flight-controller', componentId: C.pixhawk6c, on: '@esc', lift: STANDOFF_HEIGHT_M },
  {
    key: 'mast',
    kind: 'custom',
    custom: {
      name: 'GPS mast',
      shape: { type: 'cylinder', radius: GPS_MAST_RADIUS_M, height: 0.10 },
      massKg: 0.011,
      estimate: 'GPS mast 100 mm, 11 g (carbon tube and base, estimate)',
    },
    on: 'plate-top',
    at: [GPS_MAST_X_M, 0],
  },
  { key: 'gps', kind: 'gps', componentId: gps, on: '@mast', yawDeg: 0 },
  { key: 'battery', kind: 'battery', componentId: battery, on: 'plate-bottom', overrides: packResistance(packMOhm) },
  {
    key: 'strap',
    kind: 'custom',
    custom: {
      name: 'Battery strap',
      // The bottom mount flips y and z, so the strap runs along world y beneath the pack.
      shape: { type: 'box', size: [0.02, batteryWidth + 0.002, 0.0015] },
      massKg: 0.006,
      estimate: 'Battery strap 20 mm hook-and-loop, 6 g (estimate)',
    },
    on: '@battery',
  },
  // Power module and radio sit on the top plate, outside the strap slots and clear of the flight controller.
  { key: 'power', kind: 'payload', componentId: power, on: 'plate-top', at: [0, powerY] },
  { key: 'rx', kind: 'sensor', componentId: C.rp3, on: 'plate-top', at: [-0.045, 0.035] },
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
    frame: { motorDiagonal: 0.55, armWidth: 0.02, armThickness: 0.004, plateSize: 0.12, plateThickness: 0.002 },
    motor: C.mn3110kv470,
    propeller: C.p13,
    parts: [...avionics(C.m10, C.pm02, 0.0415, C.tattu5200, TATTU_5200_WIDTH_M, 12), { key: 'radio', kind: 'sensor', componentId: C.sik100, on: 'plate-top', at: [0, -0.043], yawDeg: -90 }],
    frameMassKg: 0.3,
    cutoffMah: 4160,
  },
  {
    id: 'endurance-quad-15',
    name: '15-inch endurance quad',
    description: 'MN3110 KV470, T-Motor 15×5 props, 4S 5200 mAh, four Tekko32 45A ESCs, Pixhawk 6C, M10 GPS, SiK radio',
    frameType: 'quad-x',
    frame: { motorDiagonal: 0.65, armWidth: 0.022, armThickness: 0.005, plateSize: 0.14, plateThickness: 0.002 },
    motor: C.mn3110kv470,
    propeller: C.p15,
    parts: [...avionics(C.m10, C.pm02, 0.047, C.tattu5200, TATTU_5200_WIDTH_M, 12, armEscs(4)), { key: 'radio', kind: 'sensor', componentId: C.sik100, on: 'plate-top', at: [0, -0.043], yawDeg: -90 }],
    frameMassKg: 0.36,
    cutoffMah: 4160,
    note: 'Hovers at about 350 gf per motor, below the lowest 15×5 row of the T-Motor bench table (460 gf): hover current and endurance are extrapolated.',
  },
  {
    id: 'light-quad-13',
    name: '13-inch light quad',
    description: 'MN3110 KV470, T-Motor 13×4.4 props, 4S 3600 mAh, Pixhawk 6C, M9N GPS',
    frameType: 'quad-x',
    frame: { motorDiagonal: 0.55, armWidth: 0.018, armThickness: 0.004, plateSize: 0.11, plateThickness: 0.002 },
    motor: C.mn3110kv470,
    propeller: C.p13,
    parts: avionics(C.m9n, C.pm06, 0.0405, C.gensace3600, GENS_ACE_3600_WIDTH_M, 14),
    frameMassKg: 0.27,
    cutoffMah: 2880,
    note: 'Hovers at about 297 gf per motor, just above the lowest 13×4.4 row of the T-Motor bench table (290 gf).',
  },
]

export const BODY_CD = 1.1
export const GROUND = { friction: 0.6, restitution: 0.1 }
export const ALTITUDE_M = 0

/** Estimates whose fields carry no condition, listed in the New project dialog. */
export function presetEstimates(preset: DronePreset): string[] {
  return [
    `Frame mass ${preset.frameMassKg} kg`,
    `Body drag C_d ${BODY_CD} on every axis`,
    `Ground friction ${GROUND.friction}, restitution ${GROUND.restitution}`,
    `Ambient altitude ${ALTITUDE_M} m (sea-level air)`,
    `Battery cut-off at ${preset.cutoffMah} mAh drawn (80 % of capacity)`,
    ...new Set(preset.parts.flatMap((part) => part.custom ? [part.custom.estimate] : [])),
  ]
}
