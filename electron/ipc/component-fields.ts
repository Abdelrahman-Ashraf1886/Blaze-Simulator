/**
 * Component categories and the specification fields each one can hold.
 *
 * Data only (no zod), so the renderer can build forms and tables from it; main
 * builds its validation schemas from the same definitions (`component-schemas.ts`).
 * Fields are limited to what datasheets commonly state, and all are optional:
 * a missing value stays missing, and checks report "cannot check" instead of
 * assuming one.
 */
import { FLIGHT_CONTROLLER_SENSOR_FIELDS, GPS_SENSOR_FIELDS } from '../../src/domain/sensor-specs'
import type { Dimension, Unit } from '../../src/domain/units'

export const COMPONENT_CATEGORIES = [
  'motor',
  'propeller',
  'battery',
  'esc',
  'flight-controller',
  'power-module',
  'peripheral',
  'camera',
  'wire',
  'connector',
] as const
export type ComponentCategory = (typeof COMPONENT_CATEGORIES)[number]

export const CATEGORY_LABELS: Record<ComponentCategory, string> = {
  motor: 'Motor',
  propeller: 'Propeller',
  battery: 'Battery',
  esc: 'ESC',
  'flight-controller': 'Flight controller',
  'power-module': 'Power module',
  peripheral: 'Peripheral',
  camera: 'Camera',
  wire: 'Wire',
  connector: 'Connector',
}

// ---- Provenance -----------------------------------------------------------------

/**
 * manufacturer: from a datasheet or the manufacturer's product page (reference required);
 * shop: from a reseller's page, such as a price (reference required);
 * measured: the user's own test; user: entered without a document.
 */
export const SPEC_SOURCES = ['manufacturer', 'shop', 'measured', 'user'] as const
export type SpecSource = (typeof SPEC_SOURCES)[number]

export interface SpecReference {
  /** Web address of the datasheet or product page. */
  url?: string
  /** Title of a document (e.g. a PDF datasheet) when there is no stable URL. */
  document?: string
  /** Where in the document: page, table or section. */
  locator?: string
  /** Date the source was read, YYYY-MM-DD. */
  retrieved?: string
}

export interface Provenance {
  source: SpecSource
  reference?: SpecReference
  /** Conditions the source states for the value, e.g. "10 s burst", "at 25 °C". */
  condition?: string
}

export const PORT_TYPES = ['uart', 'can', 'i2c', 'spi', 'pwm', 'rc', 'usb', 'adc'] as const
export type PortType = (typeof PORT_TYPES)[number]
export interface Port {
  name: string
  type: PortType
}

export type QuantityValue = Provenance & { value: number; unit: Unit }
export type IntegerValue = Provenance & { value: number }
export type TextValue = Provenance & { value: string }
export type PortsValue = Provenance & { value: Port[] }
/** A table as the source prints it: one unit per numeric column. */
export type TableValue = Provenance & {
  value: { units: Record<string, Unit>; rows: Record<string, number | string>[] }
}
export type SpecValue = QuantityValue | IntegerValue | TextValue | PortsValue | TableValue

// ---- Field definitions ----------------------------------------------------------------

interface Base {
  key: string
  label: string
  help?: string
}
export type FieldDef =
  | (Base & { kind: 'quantity'; dimension: Dimension; unit: Unit })
  | (Base & { kind: 'integer'; min: number; max: number })
  | (Base & { kind: 'text'; maxLength: number })
  | (Base & { kind: 'choice'; options: readonly { value: string; label: string }[] })
  | (Base & { kind: 'ports' })
  | (Base & {
      kind: 'table'
      columns: readonly ({ key: string; label: string } & ({ kind: 'text' } | { kind: 'quantity'; dimension: Dimension; unit: Unit }))[]
    })

const q = (key: string, label: string, dimension: Dimension, unit: Unit, help?: string): FieldDef => ({
  key,
  label,
  kind: 'quantity',
  dimension,
  unit,
  help,
})
const int = (key: string, label: string, min: number, max: number, help?: string): FieldDef => ({ key, label, kind: 'integer', min, max, help })
const text = (key: string, label: string, help?: string): FieldDef => ({ key, label, kind: 'text', maxLength: 200, help })
const choice = (key: string, label: string, options: [string, string][], help?: string): FieldDef => ({
  key,
  label,
  kind: 'choice',
  options: options.map(([value, l]) => ({ value, label: l })),
  help,
})

const mass = q('mass', 'Mass', 'mass', 'g')
const price = q('price', 'Price', 'money', 'USD', 'For one piece, before shipping and import tax. Prices change: see the date it was read')
/** Outer size as stated (length along the part's X, width Y, height Z when linked in the workshop). */
const size = [q('length', 'Length', 'length', 'mm'), q('width', 'Width', 'length', 'mm'), q('height', 'Height', 'length', 'mm')]
const mountPattern = text('mountPattern', 'Mounting pattern', 'As stated, e.g. "16 × 16 mm, M3"')
const cellsMin = int('cellsMin', 'Cells, minimum', 1, 24, 'Lithium cells in series (S)')
const cellsMax = int('cellsMax', 'Cells, maximum', 1, 24, 'Lithium cells in series (S)')

/** Role-based visibility for catalog fields. The schema also accepts stored inactive fields. */
export function componentFieldApplies(category: ComponentCategory, role: string | undefined, key: string): boolean {
  return category !== 'peripheral' || role === 'gps' || !GPS_SENSOR_FIELDS.some((field) => field.key === key)
}

/** In display order. The `unit` of a quantity is the one forms propose first. */
export const COMPONENT_FIELDS: Record<ComponentCategory, readonly FieldDef[]> = {
  motor: [
    q('kv', 'Kv', 'kv', 'rpm/V'),
    cellsMin,
    cellsMax,
    q('maxCurrent', 'Maximum current', 'current', 'A'),
    q('maxPower', 'Maximum power', 'power', 'W'),
    q('internalResistance', 'Internal resistance', 'resistance', 'mΩ'),
    q('noLoadCurrent', 'No-load current', 'current', 'A', 'Put the test voltage in the condition'),
    q(
      'rotorInertia',
      'Rotor inertia',
      'inertia',
      'g·cm²',
      'Moment of inertia of the rotating bell, magnets and shaft about the shaft axis (without the propeller)',
    ),
    q(
      'mechanicalTimeConstant',
      'Mechanical time constant',
      'time',
      'ms',
      'τm = J·R/Kt² of the bare motor, as datasheets define it; used when the rotor inertia is not stated',
    ),
    mass,
    q('leadMass', 'Lead mass', 'mass', 'g', 'Mass of the motor\'s own leads, already included in its mass. When set, that share sits along the routed motor cable instead of at the motor.'),
    q('statorDiameter', 'Stator diameter', 'length', 'mm'),
    q('statorHeight', 'Stator height', 'length', 'mm'),
    q('shaftDiameter', 'Shaft diameter', 'length', 'mm'),
    q('bodyDiameter', 'Body diameter', 'length', 'mm', 'Outer diameter of the motor'),
    q('bodyLength', 'Body length', 'length', 'mm', 'Outer length along the shaft, as stated'),
    mountPattern,
    q(
      'referenceDensity',
      'Air density of the test data',
      'density',
      'kg/m³',
      'The air density the manufacturer test data below was measured at, when the source states it (or the density you enter for it). The flight scales its thrust and torque by the flight air density relative to this',
    ),
    {
      key: 'thrustTable',
      label: 'Manufacturer test data',
      kind: 'table',
      columns: [
        { key: 'prop', label: 'Propeller', kind: 'text' },
        { key: 'voltage', label: 'Voltage', kind: 'quantity', dimension: 'voltage', unit: 'V' },
        { key: 'throttle', label: 'Throttle', kind: 'quantity', dimension: 'ratio', unit: '%' },
        { key: 'thrust', label: 'Thrust', kind: 'quantity', dimension: 'force', unit: 'gf' },
        { key: 'current', label: 'Current', kind: 'quantity', dimension: 'current', unit: 'A' },
        { key: 'power', label: 'Power', kind: 'quantity', dimension: 'power', unit: 'W' },
        { key: 'rpm', label: 'Speed', kind: 'quantity', dimension: 'angularSpeed', unit: 'rpm' },
      ],
    },
    price,
  ],
  propeller: [
    q('diameter', 'Diameter', 'length', 'in'),
    q('pitch', 'Pitch', 'length', 'in'),
    int('blades', 'Blades', 2, 8),
    choice('hand', 'Rotation', [
      ['cw', 'Clockwise'],
      ['ccw', 'Counter-clockwise'],
      ['pair', 'Sold as a CW/CCW pair'],
    ]),
    q('boreDiameter', 'Bore diameter', 'length', 'mm'),
    mass,
    q(
      'momentOfInertia',
      'Moment of inertia',
      'inertia',
      'g·cm²',
      'Of the whole propeller about its shaft axis. Without it, blades are taken as uniform rods (J = m R²/3), which is probably too high for tapered blades',
    ),
    text('material', 'Material'),
    q(
      'flexuralStrength',
      'Flexural strength',
      'pressure',
      'Pa',
      'Bending failure stress of the blade material. Without it, falls back to the researched CFRP or PA6-GF30 flexural strength for the stated material (or the PA6-GF30 estimate when no material is stated)',
    ),
    q(
      'elasticModulus',
      'Elastic modulus',
      'pressure',
      'Pa',
      'Flexural modulus of the blade material. Without it, falls back to the researched CFRP or PA6-GF30 flexural modulus for the stated material (or the PA6-GF30 estimate when no material is stated)',
    ),
    {
      key: 'bladeStations',
      label: 'Blade stations',
      help: 'Cross-section area, second moment I and section modulus Z along the blade radius for strike bending. Without it, built-in T-Motor and APC multirotor propellers use their researched station tables and other propellers scale the nearest table by diameter as an estimate',
      kind: 'table',
      columns: [
        { key: 'r', label: 'Radius r', kind: 'quantity', dimension: 'length', unit: 'mm' },
        { key: 'chord', label: 'Chord', kind: 'quantity', dimension: 'length', unit: 'mm' },
        { key: 'thickness', label: 'Thickness', kind: 'quantity', dimension: 'length', unit: 'mm' },
        { key: 'area', label: 'Area', kind: 'quantity', dimension: 'area', unit: 'mm²' },
        { key: 'secondMomentMm4', label: 'Second moment I (mm⁴)', kind: 'quantity', dimension: 'dimensionless', unit: '1' },
        { key: 'sectionModulusMm3', label: 'Section modulus Z (mm³)', kind: 'quantity', dimension: 'dimensionless', unit: '1' },
      ],
    },
    q(
      'referenceDensity',
      'Air density of the performance data',
      'density',
      'kg/m³',
      'The air density the performance data below was measured or computed at, when stated outside its condition text (a condition that names it, like APC\'s 1.225 kg/m³, is read from there)',
    ),
    {
      key: 'performanceTable',
      label: 'Manufacturer performance data',
      help: 'Columns and units as the source prints them; one row per speed (e.g. the static, zero-airspeed row of each RPM block)',
      kind: 'table',
      columns: [
        { key: 'rpm', label: 'Speed', kind: 'quantity', dimension: 'angularSpeed', unit: 'rpm' },
        { key: 'airspeed', label: 'Airspeed V', kind: 'quantity', dimension: 'speed', unit: 'mph' },
        { key: 'advanceRatio', label: 'Advance ratio J', kind: 'quantity', dimension: 'dimensionless', unit: '1' },
        { key: 'efficiency', label: 'Efficiency Pe', kind: 'quantity', dimension: 'dimensionless', unit: '1' },
        { key: 'ct', label: 'Thrust coef. Ct', kind: 'quantity', dimension: 'dimensionless', unit: '1' },
        { key: 'cp', label: 'Power coef. Cp', kind: 'quantity', dimension: 'dimensionless', unit: '1' },
        { key: 'powerImperial', label: 'Power', kind: 'quantity', dimension: 'power', unit: 'hp' },
        { key: 'torqueImperial', label: 'Torque', kind: 'quantity', dimension: 'torque', unit: 'in·lbf' },
        { key: 'thrustImperial', label: 'Thrust', kind: 'quantity', dimension: 'force', unit: 'lbf' },
        { key: 'power', label: 'Power', kind: 'quantity', dimension: 'power', unit: 'W' },
        { key: 'torque', label: 'Torque', kind: 'quantity', dimension: 'torque', unit: 'N·m' },
        { key: 'thrust', label: 'Thrust', kind: 'quantity', dimension: 'force', unit: 'N' },
        { key: 'thrustPerPower', label: 'Thrust/power', kind: 'quantity', dimension: 'thrustPerPower', unit: 'g/W' },
        { key: 'mach', label: 'Tip Mach', kind: 'quantity', dimension: 'dimensionless', unit: '1' },
        { key: 'reynolds', label: 'Reynolds (75 % span)', kind: 'quantity', dimension: 'dimensionless', unit: '1' },
        { key: 'figureOfMerit', label: 'Figure of merit', kind: 'quantity', dimension: 'dimensionless', unit: '1' },
      ],
    },
    price,
  ],
  battery: [
    choice('chemistry', 'Chemistry', [
      ['lipo', 'LiPo'],
      ['lihv', 'LiHV'],
      ['li-ion', 'Li-ion'],
      ['life', 'LiFePO₄'],
    ]),
    int('series', 'Cells in series (S)', 1, 24),
    int('parallel', 'Cells in parallel (P)', 1, 20),
    q('packVoltageNominal', 'Pack voltage, nominal', 'voltage', 'V'),
    q('capacity', 'Capacity', 'charge', 'mAh'),
    q('cRateContinuous', 'Discharge rate, continuous', 'crate', 'C'),
    q('cRateBurst', 'Discharge rate, burst', 'crate', 'C', 'Put the duration in the condition'),
    q('cellVoltageNominal', 'Cell voltage, nominal', 'voltage', 'V'),
    q('cellVoltageMax', 'Cell voltage, full charge', 'voltage', 'V'),
    q('internalResistance', 'Internal resistance', 'resistance', 'mΩ', 'Of the whole pack (used for the voltage under load)'),
    mass,
    q('length', 'Length', 'length', 'mm'),
    q('width', 'Width', 'length', 'mm'),
    q('height', 'Height', 'length', 'mm'),
    text('connector', 'Connector'),
    price,
  ],
  esc: [
    choice('format', 'Format', [
      ['single', 'Single'],
      ['4-in-1', '4-in-1'],
    ]),
    cellsMin,
    cellsMax,
    q('continuousCurrent', 'Continuous current', 'current', 'A', 'Per motor output'),
    q('burstCurrent', 'Burst current', 'current', 'A', 'Put the duration in the condition'),
    text('protocols', 'Protocols', 'As stated, e.g. "PWM, DShot150/300/600"'),
    choice(
      'firmware',
      'Firmware',
      [['am32', 'AM32']],
      'ESC firmware family for rotor stall and desync handling. Without it, falls back to AM32',
    ),
    q(
      'stallSpeed',
      'Stall protection speed',
      'angularSpeed',
      'rpm',
      'Rotor speed below which stall protection boosts throttle duty. Without it, falls back to 10 % of the motor slot maximum speed (AM32 estimate, 5–25 %)',
    ),
    q(
      'stallBoostMax',
      'Maximum stall duty boost',
      'dimensionless',
      '1',
      'Largest duty fraction (0 to 1) added by stall protection below the stall speed. Without it, falls back to 0.25 (AM32 estimate, 0.1–0.5)',
    ),
    q(
      'desyncDecelRadPerS2',
      'Desync deceleration (rad/s²)',
      'dimensionless',
      '1',
      'Rotor deceleration threshold in rad/s² above which commutation loses sync. Without it, falls back to 30,000 rad/s² (estimate, 10,000–100,000 rad/s²)',
    ),
    q(
      'desyncThrottleFactor',
      'Desync throttle factor',
      'dimensionless',
      '1',
      'Duty multiplier (0 to 1) applied during a desync until the rotor recovers above the stall speed. Without it, falls back to 0.5 (AM32 estimate, 0.25–0.75)',
    ),
    q('becVoltage', 'BEC voltage', 'voltage', 'V'),
    q('becCurrent', 'BEC current', 'current', 'A'),
    mass,
    ...size,
    mountPattern,
    price,
  ],
  'flight-controller': [
    text('processor', 'Processor'),
    q('inputVoltageMin', 'Input voltage, minimum', 'voltage', 'V'),
    q('inputVoltageMax', 'Input voltage, maximum', 'voltage', 'V'),
    { key: 'ports', label: 'Ports', kind: 'ports' },
    int('pwmOutputs', 'PWM outputs', 0, 32),
    ...FLIGHT_CONTROLLER_SENSOR_FIELDS,
    mass,
    ...size,
    mountPattern,
    price,
  ],
  'power-module': [
    cellsMin,
    cellsMax,
    q('inputVoltageMin', 'Input voltage, minimum', 'voltage', 'V'),
    q('inputVoltageMax', 'Input voltage, maximum', 'voltage', 'V'),
    q('continuousCurrent', 'Continuous current', 'current', 'A'),
    q('leadContinuousCurrent', 'Lead and connector continuous current', 'current', 'A'),
    q('leadBurstCurrent', 'Lead and connector burst current', 'current', 'A', 'Put the duration in the condition'),
    choice('sensing', 'Sensing', [
      ['none', 'None'],
      ['analog', 'Analog voltage and current'],
      ['digital', 'Digital (I²C or CAN)'],
    ]),
    q('outputVoltage', 'Regulated output voltage', 'voltage', 'V'),
    q('outputCurrent', 'Regulated output current', 'current', 'A'),
    mass,
    ...size,
    price,
  ],
  peripheral: [
    choice('role', 'Role', [
      ['gps', 'GPS / compass'],
      ['rc-receiver', 'RC receiver'],
      ['telemetry-radio', 'Telemetry radio'],
      ['other', 'Other'],
    ]),
    choice('requiredPort', 'Connects to', [
      ['uart', 'UART'],
      ['can', 'CAN'],
      ['i2c', 'I²C'],
      ['rc', 'RC input'],
      ['usb', 'USB'],
    ]),
    q('supplyVoltage', 'Supply voltage', 'voltage', 'V', 'When stated as a single value'),
    q('supplyVoltageMin', 'Supply voltage, minimum', 'voltage', 'V'),
    q('supplyVoltageMax', 'Supply voltage, maximum', 'voltage', 'V'),
    q('supplyCurrent', 'Supply current', 'current', 'A', 'Put the operating state in the condition'),
    ...GPS_SENSOR_FIELDS,
    mass,
    ...size,
    price,
  ],
  camera: [
    choice('cameraType', 'Type', [
      ['mono', 'Single camera'],
      ['stereo', 'Stereo depth'],
      ['tof', 'Time-of-flight depth'],
      ['gimbal', 'Gimbal camera'],
      ['fpv', 'FPV camera'],
    ]),
    text('sensor', 'Image sensor'),
    text('resolution', 'Resolution', 'Pixels of the main image, as stated'),
    q('frameRate', 'Frame rate', 'frequency', 'Hz', 'At the stated resolution'),
    choice('shutter', 'Shutter', [
      ['global', 'Global'],
      ['rolling', 'Rolling'],
    ]),
    q('hfov', 'Horizontal field of view', 'angle', '°'),
    q('vfov', 'Vertical field of view', 'angle', '°', 'Used for the onboard view when a camera part is linked'),
    q('dfov', 'Diagonal field of view', 'angle', '°'),
    q('depthHfov', 'Depth field of view, horizontal', 'angle', '°'),
    q('depthVfov', 'Depth field of view, vertical', 'angle', '°'),
    q('baseline', 'Stereo baseline', 'length', 'mm', 'Distance between the two lenses'),
    q('depthMin', 'Depth range, from', 'length', 'm'),
    q('depthMax', 'Depth range, to', 'length', 'm'),
    text('interface', 'Interface', 'e.g. "USB 3", "GMSL2", "PoE", "MIPI CSI"'),
    q('supplyVoltageMin', 'Supply voltage, minimum', 'voltage', 'V'),
    q('supplyVoltageMax', 'Supply voltage, maximum', 'voltage', 'V'),
    q('powerDraw', 'Power', 'power', 'W', 'Put the operating state in the condition'),
    text('ingress', 'Protection rating', 'e.g. "IP67"'),
    mass,
    ...size,
    price,
  ],
  wire: [
    q('crossSection', 'Conductor size', 'area', 'AWG'),
    choice('conductor', 'Conductor', [
      ['copper', 'Copper'],
      ['aluminium', 'Aluminium'],
    ]),
    q('insulationRating', 'Insulation temperature rating', 'temperature', '°C'),
    price,
  ],
  connector: [
    text('series', 'Series', 'e.g. "XT60"'),
    q('ratedCurrent', 'Rated current', 'current', 'A'),
    q('contactResistance', 'Contact resistance', 'resistance', 'mΩ'),
    price,
  ],
}

// ---- Component record -----------------------------------------------------------------

export const COMPONENT_ORIGINS = ['built-in', 'user', 'imported'] as const
export type ComponentOrigin = (typeof COMPONENT_ORIGINS)[number]

export interface ComponentInput {
  category: ComponentCategory
  name: string
  manufacturer: string | null
  notes: string | null
  /** Keyed by field key of the category. */
  specs: Record<string, SpecValue>
}

export interface Component extends ComponentInput {
  id: string
  /**
   * Catalog gap-fills (built-in records only): values the user entered for fields the
   * record leaves empty, with their own provenance (source 'measured' or 'user').
   * `specs` keeps the record's own values. Resolution: a part's override > fill >
   * `specs` (src/domain/spec-resolution.ts). Absent when there are none.
   */
  fills?: Record<string, SpecValue>
  origin: ComponentOrigin
  /** Version of the field definitions the record was written with. */
  schemaVersion: number
  /** Incremented on every update; an update based on an older revision is rejected. */
  revision: number
  createdAt: string
  updatedAt: string
}

export const COMPONENT_SCHEMA_VERSION = 1

/** Sources a user-entered value (catalog fill or part override) may carry. */
export const USER_SPEC_SOURCES = ['measured', 'user'] as const
export type UserSpecSource = (typeof USER_SPEC_SOURCES)[number]

/** Field kinds a fill or override may set: single physical values. */
export const OVERRIDABLE_KINDS = ['quantity', 'integer'] as const

export const fieldDef = (category: ComponentCategory, key: string): FieldDef | undefined =>
  COMPONENT_FIELDS[category].find((f) => f.key === key)

export const isOverridable = (f: FieldDef | undefined): f is FieldDef & { kind: 'quantity' | 'integer' } =>
  !!f && (OVERRIDABLE_KINDS as readonly string[]).includes(f.kind)

/**
 * The overridable field of this key in any category (a part override is validated
 * before the part's component is known). Keys shared by categories have the same
 * kind and dimension (unit-tested), so the first match is the definition.
 */
export function overridableField(key: string): (FieldDef & { kind: 'quantity' | 'integer' }) | undefined {
  for (const c of COMPONENT_CATEGORIES) {
    const f = fieldDef(c, key)
    if (isOverridable(f)) return f
  }
  return undefined
}
