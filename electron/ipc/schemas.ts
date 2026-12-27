/** zod validation for IPC request payloads. Main process only. */
import { z } from 'zod'
import { validPorts } from '../../src/domain/board-matrix'
import { validateOverrides } from '../../src/domain/controller-params'
import { overridableField, type SpecValue } from './component-fields'
import { userSpecSchema } from './component-schemas'
import { inertiaProblem } from './inertia'
import {
  CAMERA_FOV_DEG,
  DAMAGE_KINDS,
  FRAME_PARAM_LIMITS,
  FRAME_PART_ID,
  FRAME_TYPES,
  GPU_PREFERENCES,
  MAX_INTERFERENCE_TOLERANCE_M,
  MAX_MOTOR_TILT,
  MAX_OBSTACLES,
  MODEL_UNITS,
  PART_ATTACHMENTS,
  PART_KINDS,
  VALUE_SOURCES,
  WIRE_COLORS, BENCH_BOARDS,
  type ArmDamage,
  type BladeStation,
  type ContactEvent,
  type AssistantChatInput,
  type CreateProjectInput,
  type DamageConfig,
  type DamageEvent,
  type DetachedPose,
  type EscDamage,
  type PartDamage,
  type PropellerDamage,
  type RenameProjectInput,
  type SaveAssemblyInput,
  type Sourced,
} from './contract'

export const diagnosticsOpenLogFolderSchema = z.undefined()
export const diagnosticsSaveSchema = z.strictObject({
  action: z.enum(['preview', 'save']),
  includeDatabase: z.boolean(),
})
export const rendererErrorSchema = z.string().min(1)

export const graphicsStatusSchema = z.undefined()
export const gpuPreferenceSchema = z.strictObject({ preference: z.enum(GPU_PREFERENCES) })
export const graphicsCommandSchema = z.discriminatedUnion('action', [
  gpuPreferenceSchema.extend({ action: z.literal('set') }),
  z.strictObject({ action: z.literal('restart') }),
])

const projectName = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(80, 'Name must be 80 characters or fewer')

export const createProjectSchema = z.object({ name: projectName, frameType: z.enum(FRAME_TYPES) })
export const renameProjectSchema = z.object({ id: z.uuid(), name: projectName })
export const projectIdSchema = z.object({ id: z.uuid() })
export const projectExportSchema = z.strictObject({ id: projectIdSchema.shape.id, recordings: z.boolean() })
export const restoreDatabaseSchema = z.strictObject({ id: z.string().min(1) })
export const dataOverviewSchema = z.enum(['read', 'open-folder', 'open-notices'])
export const listRunsSchema = z.object({ limit: z.int().min(1).max(200) })
export const recordingOptionsSchema = z.strictObject({
  projectId: projectIdSchema.shape.id,
  title: z.string().min(1),
  live: z.boolean().optional(),
}).optional()

// The active report and its suggested file name are resolved in main.
export const printReportPdfSchema = z.undefined()
export const recordingIdSchema = z.object({ id: z.uuid() })
export const recordingVerifyCancelSchema = z.strictObject({ requestId: z.uuid() })
export const recordingVerifySchema = recordingVerifyCancelSchema.extend({ id: z.uuid() })
export const flightLiveViewSchema = z.looseObject({ live: z.literal(true).optional() })
export const recordingSampleSchema = recordingIdSchema.extend({
  channels: z.array(z.string().min(1)).nonempty(),
  fromS: z.number().nonnegative().optional(),
  toS: z.number().nonnegative().optional(),
  maxPoints: z.int().positive().optional(),
}).refine(({ fromS, toS }) => fromS === undefined || toS === undefined || fromS <= toS, {
  message: 'Inverted recording time range',
}).refine(({ channels }) => new Set(channels).size === channels.length, {
  message: 'Duplicate recording channel',
})

export const recordingCsvSchema = z.strictObject({
  id: recordingIdSchema.shape.id,
  channels: z.array(recordingSampleSchema.shape.channels.element).optional(),
  fromS: recordingSampleSchema.shape.fromS,
  toS: recordingSampleSchema.shape.toS,
  bom: z.boolean().optional(),
  comments: z.boolean().optional(),
  enumNames: z.boolean().optional(),
}).refine(({ fromS, toS }) => fromS === undefined || toS === undefined || fromS <= toS, {
  message: 'Inverted recording time range',
}).refine(({ channels }) => !channels || new Set(channels).size === channels.length, {
  message: 'Duplicate recording channel',
})

export const setTuningSchema = z.object({
  id: z.uuid(),
  overrides: z.record(z.string(), z.unknown()).superRefine((overrides, ctx) => {
    const result = validateOverrides(overrides)
    if (!result.ok) {
      for (const error of result.errors) {
        ctx.addIssue({ code: 'custom', path: [error.name], message: error.message, params: { related: error.related } })
      }
    }
  }).pipe(z.record(z.string(), z.number())),
})

// ---- Assembly ---------------------------------------------------------------

/** Assembly coordinates are bounded to a 20 m cube; zod 4 numbers already reject NaN/Infinity. */
const coord = z.number().min(-10).max(10)
const length = (min: number, max: number) => z.number().min(min).max(max)
const mm = (m: number) => `${Math.round(m * 1000 * 10) / 10} mm`

const limited = (key: keyof typeof FRAME_PARAM_LIMITS, label: string) => {
  const { min, max } = FRAME_PARAM_LIMITS[key]
  return z
    .number()
    .min(min, `${label} must be at least ${mm(min)}`)
    .max(max, `${label} must be at most ${mm(max)}`)
}

export const frameParamsSchema = z
  .object({
    motorDiagonal: limited('motorDiagonal', 'Motor-to-motor diagonal'),
    armWidth: limited('armWidth', 'Arm width'),
    armThickness: limited('armThickness', 'Arm thickness'),
    plateSize: limited('plateSize', 'Centre plate'),
    plateThickness: limited('plateThickness', 'Plate thickness').optional(),
  })
  .refine((f) => f.plateSize < f.motorDiagonal, {
    message: 'Centre plate must be smaller than the motor-to-motor diagonal',
    path: ['plateSize'],
  })

export const assetIdSchema = z.string().regex(/^[0-9a-f]{64}$/, 'Asset id must be a SHA-256 hex digest')

const shapeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('box'), size: z.tuple([length(1e-4, 3), length(1e-4, 3), length(1e-4, 3)]) }),
  z.object({ type: z.literal('cylinder'), radius: length(1e-4, 1.5), height: length(1e-4, 3) }),
  z.object({
    type: z.literal('model'),
    assetId: assetIdSchema,
    units: z.enum(MODEL_UNITS),
    upAxis: z.enum(['y', 'z']),
  }),
])

const quaternion = z
  .tuple([z.number(), z.number(), z.number(), z.number()])
  .refine((q) => Math.abs(Math.hypot(...q) - 1) < 1e-6, 'Rotation must be a unit quaternion')

const partSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1, 'Part name is required').max(80),
  kind: z.enum(PART_KINDS),
  shape: shapeSchema,
  parentId: z.uuid().nullable(),
  mountId: z.string().min(1).max(64).nullable(),
  position: z.tuple([coord, coord, coord]),
  rotation: quaternion,
  cameraFovDeg: z.number().gt(CAMERA_FOV_DEG.min).lt(CAMERA_FOV_DEG.max).optional(),
  attachment: z.enum(PART_ATTACHMENTS).optional(),
  fasteners: z.int().min(1, 'Fastener count must be at least 1').max(32, 'Fastener count must be at most 32').optional(),
  mass: z.object({ valueKg: z.number().gt(0).max(1000), source: z.literal('user') }).nullable(),
  componentId: z.uuid().nullable().optional(),
  inertia: z
    .object({
      inertia: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]),
      comOffset: z.tuple([coord, coord, coord]),
      source: z.literal('user'),
    })
    .strict()
    .superRefine((v, ctx) => {
      const problem = inertiaProblem(v.inertia)
      if (problem) ctx.addIssue({ code: 'custom', message: problem, path: ['inertia'] })
    })
    .nullable()
    .optional(),
  overrides: z
    // Each value is checked against its field below (userSpecSchema).
    .record(z.string(), z.custom<SpecValue>(() => true))
    .superRefine((o, ctx) => {
      for (const [key, v] of Object.entries(o)) {
        const f = overridableField(key)
        if (!f) {
          ctx.addIssue({ code: 'custom', message: `"${key}" cannot be overridden on a part`, path: [key] })
          continue
        }
        const r = userSpecSchema(f).safeParse(v)
        if (!r.success) ctx.addIssue({ code: 'custom', message: `${f.label}: ${r.error.issues.map((x) => x.message).join('; ')}`, path: [key] })
      }
    })
    .optional(),
})

const motorMountSchema = z.object({
  spin: z.enum(['cw', 'ccw']),
  tilt: z
    .number()
    .min(-MAX_MOTOR_TILT, 'Motor tilt must be within ±30°')
    .max(MAX_MOTOR_TILT, 'Motor tilt must be within ±30°'),
})

export const MAX_PARTS = 500
export const MAX_WIRES = 2000

export const MAX_SKETCH = 200_000
const benchBoardSchema = z.strictObject({
  id: z.uuid(),
  model: z.enum(BENCH_BOARDS),
  name: z.string().trim().min(1).max(60),
  sketch: z.string().max(MAX_SKETCH, 'A sketch can hold at most 200,000 characters').optional(),
})
const pinEnd = z.strictObject({ partId: z.uuid(), pin: z.string().min(1).max(60) })
const pinWireSchema = z.strictObject({ id: z.uuid(), from: pinEnd, to: pinEnd, color: z.enum(WIRE_COLORS).nullable() })
export const sketchSchema = z.strictObject({ name: z.string().min(1).max(60), text: z.string().max(MAX_SKETCH) })

const wireEnd = z.object({ partId: z.uuid(), port: z.string().min(1).max(40) }).strict()
const wireSchema = z
  .object({
    id: z.uuid(),
    from: wireEnd,
    to: wireEnd,
    gaugeAwg: z.number().min(0).max(40).nullable(),
    lengthMm: z.number().gt(0, 'Wire length must be positive').max(10_000, 'Wire length must be 10 m or less').nullable(),
    color: z.enum(WIRE_COLORS).nullable(),
  })
  .strict()

const finite = z.number().refine(Number.isFinite, 'must be a finite number')
/** null = not set (the user has not entered it); otherwise within physical limits. */
const friction = finite.min(0, 'Friction cannot be negative').max(10, 'Friction above 10 is not a physical coefficient').nullable()
const restitution = finite.min(0, 'Restitution must be between 0 and 1').max(1, 'Restitution must be between 0 and 1').nullable()
const obstacleCoord = z.number().min(-1000, 'Obstacle positions must be within 1 km').max(1000, 'Obstacle positions must be within 1 km')
const side = z.number().positive('Obstacle sizes must be positive').max(1000, 'Obstacle sizes must be within 1 km')
const surfaceValues = { friction, restitution }
const obstacleBase = {
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1, 'An obstacle needs a name').max(80),
  ...surfaceValues,
}
const obstacleCenter = z.tuple([obstacleCoord, obstacleCoord, obstacleCoord])
const obstacleSize = z.tuple([side, side, side])
const obstacleYaw = finite.min(-2 * Math.PI).max(2 * Math.PI)
const obstaclePose = { ...obstacleBase, center: obstacleCenter.nullable(), yaw: obstacleYaw.nullable() }
const obstacleSchema = z.union([
  z.object({ ...obstacleBase, center: obstacleCenter, size: obstacleSize, yaw: obstacleYaw }).strict(),
  z.discriminatedUnion('type', [
    z.object({ ...obstaclePose, type: z.literal('box'), size: obstacleSize.nullable() }).strict(),
    z.object({ ...obstaclePose, type: z.literal('cylinder'), radius: side.nullable(), height: side.nullable() }).strict(),
    z.object({
      ...obstaclePose,
      type: z.literal('hull'),
      assetId: assetIdSchema.nullable(),
      units: z.enum(MODEL_UNITS).nullable(),
      upAxis: z.enum(['y', 'z']).nullable(),
    }).strict(),
  ]),
])

export const environmentDocSchema = z
  .object({
    ground: z.object(surfaceValues).strict(),
    terrain: z.object({ ...surfaceValues, assetId: assetIdSchema.nullable() }).strict().nullable().optional(),
    obstacles: z
      .array(obstacleSchema)
      .max(MAX_OBSTACLES, `At most ${MAX_OBSTACLES} obstacles`)
      .superRefine((obstacles, ctx) => {
        if (new Set(obstacles.map((o) => o.id)).size !== obstacles.length) ctx.addIssue({ code: 'custom', message: 'Obstacle ids must be unique' })
      }),
  })
  .strict()

export const terrainImportSchema = z.object({
  verticalUnit: z.literal('m', 'Confirm the terrain elevations are in metres.'),
  noDataValue: finite.optional(),
}).strict()

const noWindComponent = z.object({ kind: z.literal('none') }).strict()
// engine-core/src/wind.rs:134–163 and :16–19; 1 ft = 0.3048 m exactly.
const windRoughness = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('categoryC') }).strict(),
  z.object({ kind: z.literal('otherPhases') }).strict(),
  z.object({ kind: z.literal('custom'), lengthM: finite.positive().lt(3 * 0.3048).nullable() }).strict(),
])
const windMean = z.discriminatedUnion('kind', [
  noWindComponent,
  z.object({ kind: z.literal('constant'), speedMps: finite.nonnegative().nullable() }).strict(),
  z.object({ kind: z.literal('shear'), speedAt20FtMps: finite.nonnegative().nullable(), roughness: windRoughness.nullable() }).strict(),
])
const windGust = z.discriminatedUnion('kind', [
  noWindComponent,
  z.object({
    kind: z.literal('discrete'),
    amplitudeMps: finite.nonnegative().nullable(),
    lengthM: finite.positive().nullable(),
    startS: finite.nonnegative().nullable(),
  }).strict(),
])
export const windDocSchema = z.discriminatedUnion('kind', [
  noWindComponent,
  z.object({
    kind: z.literal('wind'), fromDeg: finite.nullable(), mean: windMean.nullable(), gust: windGust.nullable(),
    turbulence: z.strictObject({ kind: z.literal('dryden'), seed: z.int().nonnegative().nullable() }).nullable().optional(),
  }).strict(),
])

const optionalNumber = (min: number, max: number, what: string) =>
  z.number().refine(Number.isFinite, `${what} must be a number`).min(min, `${what} must be at least ${min}`).max(max, `${what} must be at most ${max}`).nullable()

// Partial groups store unfinished entries. Limits match src/domain/sensors.ts and the engine sensor schema.
const sensorVector = z.tuple([finite, finite, finite])
const sensorSigma = finite.nonnegative().nullish()
const sensorDelay = z.int().nonnegative().nullish()
const sensorPeriod = z.int().positive().optional()
const sensorImu = z.strictObject({
  noiseSigma: sensorSigma,
  vibrationSigma: sensorSigma,
  bias: sensorVector.nullish(),
  randomWalk: sensorSigma,
  delayMs: sensorDelay,
  range: finite.positive().nullish(),
})
const filterFrequency = finite.nonnegative().refine((hz) => Number.isFinite(Math.fround(hz))).optional()
const sensorNotch = z.strictObject({ frequencyHz: filterFrequency, bandwidthHz: filterFrequency }).nullish()
const flightSensorsDocSchema = z.strictObject({
  mode: z.enum(['off', 'recorded', 'flyOnGyro']),
  seed: z.int().optional(),
  flightControllerPartId: z.string().min(1).optional(),
  gpsPartId: z.string().min(1).optional(),
  gyro: sensorImu.nullish(),
  gyroFilters: z.strictObject({
    gyroCutoffHz: filterFrequency, dgyroCutoffHz: filterFrequency, notch0: sensorNotch, notch1: sensorNotch,
  }).optional(),
  accelerometer: sensorImu.extend({ mountPositionM: sensorVector.optional() }).nullish(),
  barometer: z.strictObject({
    sigmaPa: sensorSigma, biasPa: finite.nullish(), periodMs: sensorPeriod, delayMs: sensorDelay,
  }).nullish(),
  gps: z.strictObject({
    positionSigmaHorizontalM: sensorSigma, positionSigmaVerticalM: sensorSigma, velocitySigmaMps: sensorSigma,
    periodMs: sensorPeriod, delayMs: sensorDelay,
  }).nullish(),
})

/** The flight conditions: the user's entries, null = not entered. Bounds are sanity limits, not defaults. */
export const flightConditionsDocSchema = z
  .object({
    ambientAltitudeM: optionalNumber(-5000, 11000, 'The ambient altitude'),
    temperatureC: optionalNumber(-273, 200, 'The air temperature'),
    cutoffType: z.enum(['voltageV', 'chargeMah']),
    cutoffValue: optionalNumber(0.001, 1e6, 'The battery cut-off'),
    wind: windDocSchema.nullable().optional(),
    groundEffect: z.boolean().nullable().optional(),
    damage: z.boolean().optional(),
    sensors: flightSensorsDocSchema.nullish(),
  })
  .strict()
/** One axis of the body drag coefficient; null = not entered. */
const bodyCd = z.number().positive('C_d must be more than 0').max(10, 'C_d must be at most 10').nullable()

const padId = z.string().min(1).max(512)
const feedBase = {
  partId: z.uuid(), assetId: assetIdSchema, tempC: z.number().min(-50).max(150),
  positivePad: padId, returnPad: padId,
}
const boardFeedSchema = z.union([
  z.strictObject({ ...feedBase, resistanceOhm: z.number().positive(), outputPositivePad: padId, outputReturnPad: padId }),
  z.strictObject({
    ...feedBase,
    portsOhm: z.array(z.array(z.number()).max(8)).max(8),
    outputs: z.array(z.strictObject({
      mountId: z.string().regex(/^motor-[1-8]$/), positivePad: padId, returnPad: padId,
    })).min(2).max(8),
  }).refine(f => validPorts(f.portsOhm, f.outputs.length) &&
    new Set(f.outputs.map(o => o.mountId)).size === f.outputs.length &&
    new Set(f.outputs.map(o => JSON.stringify([o.positivePad, o.returnPad]))).size === f.outputs.length,
  'Each motor needs a distinct passive ESC feed'),
])

export const saveAssemblySchema = z
  .object({
    projectId: z.uuid(),
    baseRevision: z.int().min(0),
    frame: frameParamsSchema,
    frameMass: z
      .object({ valueKg: z.number().positive('Frame mass must be more than 0').max(100, 'Frame mass must be at most 100 kg'), source: z.literal('user') })
      .strict()
      .nullable()
      .optional(),
    bodyDrag: z
      .object({
        cd: z.tuple([bodyCd, bodyCd, bodyCd]),
        source: z.literal('user'),
      })
      .strict()
      .nullable()
      .optional(),
    motors: z.record(z.string(), motorMountSchema).superRefine((motors, ctx) => {
      for (const key of Object.keys(motors)) {
        if (!/^motor-[1-8]$/.test(key)) ctx.addIssue({ code: 'custom', message: `Unknown motor mount "${key}"` })
      }
    }),
    parts: z.array(partSchema).max(MAX_PARTS, `An assembly can hold at most ${MAX_PARTS} parts`),
    boardFeed: boardFeedSchema.optional(),
    wires: z.array(wireSchema).max(MAX_WIRES, `A project can hold at most ${MAX_WIRES} wires`).optional(),
    boards: z.array(benchBoardSchema).max(8, 'The bench can hold at most 8 boards').optional(),
    pinWires: z.array(pinWireSchema).max(MAX_WIRES, `A project can hold at most ${MAX_WIRES} single wires`).optional(),
    bench: z.record(z.uuid(), z.strictObject({ x: z.number().min(-5000).max(5000), y: z.number().min(-5000).max(5000) })).optional(),
    schematic: z
      .record(z.uuid(), z.object({ x: z.number().min(-1e5).max(1e5), y: z.number().min(-1e5).max(1e5) }).strict())
      .optional(),
    environment: environmentDocSchema.nullable().optional(),
    flight: flightConditionsDocSchema.nullable().optional(),
    interference: z
      .object({
        toleranceM: z
          .number()
          .min(0, 'The interference tolerance cannot be negative')
          .max(MAX_INTERFERENCE_TOLERANCE_M, `The interference tolerance must be at most ${MAX_INTERFERENCE_TOLERANCE_M * 1000} mm`),
        allowedPairs: z
          .array(z.tuple([z.string().min(1).max(64), z.string().min(1).max(64)]))
          .max(MAX_PARTS * 4, 'Too many allowed pairs'),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .superRefine((doc, ctx) => {
    const byId = new Map(doc.parts.map((p) => [p.id, p]))
    if (doc.boardFeed) {
      const { partId, assetId, positivePad, returnPad } = doc.boardFeed
      const shape = byId.get(partId)?.shape
      if (shape?.type !== 'model' || shape.assetId !== assetId) {
        ctx.addIssue({ code: 'custom', message: 'The ESC feed must reference its mounted board' })
      }
      const outputs = 'outputs' in doc.boardFeed ? doc.boardFeed.outputs
        : [{ positivePad: doc.boardFeed.outputPositivePad, returnPad: doc.boardFeed.outputReturnPad }]
      const returns = new Set([returnPad, ...outputs.map(o => o.returnPad)])
      if (returns.has(positivePad) || outputs.some(o => returns.has(o.positivePad))) {
        ctx.addIssue({ code: 'custom', message: 'The ESC supply and return must be separate' })
      }
    }
    const wireIds = new Set<string>()
    for (const w of doc.wires ?? []) {
      if (wireIds.has(w.id)) ctx.addIssue({ code: 'custom', message: 'Wire ids must be unique' })
      wireIds.add(w.id)
      for (const end of [w.from, w.to]) {
        if (!byId.has(end.partId)) ctx.addIssue({ code: 'custom', message: 'A wire is connected to a part that does not exist' })
      }
      if (w.from.partId === w.to.partId && w.from.port === w.to.port) {
        ctx.addIssue({ code: 'custom', message: 'A wire cannot connect a port to itself' })
      }
    }
    const benchIds = new Set([...byId.keys(), ...(doc.boards ?? []).map((board) => board.id)])
    if (benchIds.size !== byId.size + (doc.boards?.length ?? 0)) ctx.addIssue({ code: 'custom', message: 'Board ids must be unique' })
    const pinWireIds = new Set<string>()
    for (const w of doc.pinWires ?? []) {
      if (pinWireIds.has(w.id)) ctx.addIssue({ code: 'custom', message: 'Wire ids must be unique' })
      pinWireIds.add(w.id)
      if (!benchIds.has(w.from.partId) || !benchIds.has(w.to.partId)) ctx.addIssue({ code: 'custom', message: 'A wire is connected to a part that does not exist' })
      if (w.from.partId === w.to.partId && w.from.pin === w.to.pin) ctx.addIssue({ code: 'custom', message: 'A wire cannot connect a pin to itself' })
    }
    for (const id of Object.keys(doc.bench ?? {})) {
      if (!benchIds.has(id)) ctx.addIssue({ code: 'custom', message: 'The bench places a part that does not exist' })
    }
    for (const id of Object.keys(doc.schematic ?? {})) {
      if (!byId.has(id)) ctx.addIssue({ code: 'custom', message: 'The schematic places a part that does not exist' })
    }
    if (byId.size !== doc.parts.length) ctx.addIssue({ code: 'custom', message: 'Part ids must be unique' })
    const pairs = new Set<string>()
    for (const [a, b] of doc.interference?.allowedPairs ?? []) {
      for (const id of [a, b]) {
        if (id !== FRAME_PART_ID && !byId.has(id)) ctx.addIssue({ code: 'custom', message: 'An allowed overlap names a part that does not exist' })
      }
      if (a >= b) ctx.addIssue({ code: 'custom', message: 'An allowed overlap must name two different parts, sorted' })
      if (pairs.has(`${a},${b}`)) ctx.addIssue({ code: 'custom', message: 'An allowed overlap is listed twice' })
      pairs.add(`${a},${b}`)
    }
    for (const p of doc.parts) {
      if (p.parentId === null) continue
      if (!byId.has(p.parentId)) {
        ctx.addIssue({ code: 'custom', message: `Part "${p.name}" is attached to a part that does not exist` })
        continue
      }
      // Walk up the parent chain; revisiting a part means a cycle.
      const seen = new Set([p.id])
      for (let cur = byId.get(p.parentId); cur; cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
        if (seen.has(cur.id)) {
          ctx.addIssue({ code: 'custom', message: `Part "${p.name}" is attached in a loop` })
          break
        }
        seen.add(cur.id)
      }
    }
  })

// ---- Collisions and damage --------------------------------------------------

const vec3 = z.tuple([finite, finite, finite])

function sourcedValue(bound: z.ZodNumber) {
  return z
    .strictObject({
      value: bound,
      source: z.enum(VALUE_SOURCES),
      low: bound.optional(),
      high: bound.optional(),
      note: z.string().min(1, 'A source note is required'),
    })
    .superRefine((s, ctx) => {
      if (s.source === 'estimate') {
        if (s.low === undefined) ctx.addIssue({ code: 'custom', path: ['low'], message: 'Estimate requires a low bound' })
        if (s.high === undefined) ctx.addIssue({ code: 'custom', path: ['high'], message: 'Estimate requires a high bound' })
      }
      if (s.low !== undefined && s.low > s.value) {
        ctx.addIssue({ code: 'custom', path: ['low'], message: 'Low bound must be at most value' })
      }
      if (s.high !== undefined && s.high < s.value) {
        ctx.addIssue({ code: 'custom', path: ['high'], message: 'High bound must be at least value' })
      }
    })
}

const positiveSourced = sourcedValue(finite.positive())
const nonNegativeSourced = sourcedValue(finite.nonnegative())
const unitSourced = sourcedValue(finite.min(0).max(1))

export const sourcedSchema = sourcedValue(finite)

export const bladeStationSchema = z.strictObject({
  rM: finite.nonnegative(),
  areaM2: finite.positive(),
  secondMomentM4: finite.positive(),
  sectionModulusM3: finite.positive(),
})

export const propellerDamageSchema = z
  .strictObject({
    partId: z.string().min(1),
    motorIndex: z.int().nonnegative(),
    blades: z.int().min(1),
    hubRadiusM: finite.nonnegative(),
    tipRadiusM: finite.positive(),
    densityKgM3: positiveSourced,
    modulusPa: positiveSourced,
    strengthPa: positiveSourced,
    stations: z.array(bladeStationSchema).min(1),
  })
  .superRefine((prop, ctx) => {
    if (prop.hubRadiusM >= prop.tipRadiusM) {
      ctx.addIssue({ code: 'custom', path: ['tipRadiusM'], message: 'Tip radius must be greater than hub radius' })
    }
    for (let i = 1; i < prop.stations.length; i++) {
      if (prop.stations[i]!.rM <= prop.stations[i - 1]!.rM) {
        ctx.addIssue({ code: 'custom', path: ['stations', i, 'rM'], message: 'Blade stations must increase strictly in radius' })
      }
    }
  })

export const armDamageSchema = z
  .strictObject({
    partId: z.string().min(1),
    motorIndex: z.int().nonnegative(),
    rootM: vec3,
    tipM: vec3,
    secondMomentM4: finite.positive(),
    sectionModulusM3: finite.positive(),
    massKg: finite.positive(),
    modulusPa: positiveSourced,
    strengthPa: positiveSourced,
  })
  .superRefine((arm, ctx) => {
    const length = Math.hypot(arm.tipM[0] - arm.rootM[0], arm.tipM[1] - arm.rootM[1], arm.tipM[2] - arm.rootM[2])
    if (length === 0) ctx.addIssue({ code: 'custom', path: ['tipM'], message: 'Arm tip must be distinct from root' })
  })

export const partDamageSchema = z.strictObject({
  partId: z.string().min(1),
  holdingForceN: positiveSourced,
  contactStiffnessNPerM: positiveSourced,
  hazardForceN: positiveSourced.optional(),
})

export const escDamageSchema = z.strictObject({
  motorIndex: z.int().nonnegative(),
  firmware: z.literal('am32'),
  stallSpeedRadPerS: nonNegativeSourced,
  stallBoostMax: unitSourced,
  desyncDecelRadPerS2: positiveSourced,
  desyncThrottleFactor: unitSourced,
})

export const damageConfigSchema = z.strictObject({
  propellers: z.array(propellerDamageSchema),
  arms: z.array(armDamageSchema),
  parts: z.array(partDamageSchema),
  escs: z.array(escDamageSchema),
})

export const contactEventSchema = z
  .strictObject({
    impulseOnly: z.literal(true).optional(),
    partId: z.string().min(1),
    with: z.string().min(1),
    startS: finite.nonnegative(),
    endS: finite.nonnegative().nullable(),
    normalSpeedMps: finite.nonnegative(),
    tangentialSpeedMps: finite.nonnegative(),
    impulseNs: finite.nonnegative(),
    energyLostJ: finite,
    pointM: vec3,
    normalWorld: vec3,
  })
  .superRefine((c, ctx) => {
    if (c.impulseOnly && (!c.with.startsWith('obstacle:') || c.endS === null || c.endS <= c.startS || c.impulseNs <= 0)) {
      ctx.addIssue({ code: 'custom', path: ['impulseOnly'], message: 'An obstacle impulse requires a positive load and a closed interval' })
    }
    if (c.endS !== null && c.endS < c.startS) {
      ctx.addIssue({ code: 'custom', path: ['endS'], message: 'Contact end time cannot precede start time' })
    }
  })

export const damageKindSchema = z.enum(DAMAGE_KINDS)

export const damageEventSchema = z.strictObject({
  timeS: finite.nonnegative(),
  partId: z.string().min(1),
  kind: damageKindSchema,
  with: z.string(),
  forceN: finite.nonnegative(),
  limitN: finite.nonnegative(),
  detail: z.record(z.string(), finite),
})

export const detachedPoseSchema = z.strictObject({
  partId: z.string().min(1),
  positionM: vec3,
  quaternion,
})

const toolArguments = z.record(z.string().max(100), z.unknown())
export const assistantChatSchema = z.strictObject({
  model: z.string().min(1).max(200),
  messages: z.array(z.strictObject({
    role: z.enum(['system', 'user', 'assistant', 'tool']),
    content: z.string().max(100_000),
    toolCalls: z.array(z.strictObject({ name: z.string().max(100), arguments: toolArguments })).max(4).optional(),
    toolName: z.string().max(100).optional(),
  })).min(1).max(60),
  tools: z.array(z.strictObject({ name: z.string().max(100), description: z.string().max(1000), inputSchema: z.record(z.string(), z.unknown()) })).max(20),
})
/** Replies from Ollama. Unknown fields are ignored, because it adds more with each version. */
export const ollamaTagsSchema = z.object({
  models: z.array(z.object({ name: z.string().min(1).max(200), remote_host: z.string().optional(), remote_model: z.string().optional() })),
})
export const assistantChatReplySchema = z.object({
  message: z.object({
    content: z.string().default(''),
    tool_calls: z.array(z.object({ function: z.object({ name: z.string().max(100), arguments: toolArguments.default({}) }) })).optional(),
  }),
})

// Compile-time guarantee that schemas and contract types agree.
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type _AssistantChatMatches = Assert<Same<z.infer<typeof assistantChatSchema>, AssistantChatInput>>
export type _CreateMatches = Assert<Same<z.infer<typeof createProjectSchema>, CreateProjectInput>>
export type _RenameMatches = Assert<Same<z.infer<typeof renameProjectSchema>, RenameProjectInput>>
export type _SaveAssemblyMatches = Assert<Same<z.infer<typeof saveAssemblySchema>, SaveAssemblyInput>>
export type _SourcedMatches = Assert<Same<z.infer<typeof sourcedSchema>, Sourced>>
export type _BladeStationMatches = Assert<Same<z.infer<typeof bladeStationSchema>, BladeStation>>
export type _PropellerDamageMatches = Assert<Same<z.infer<typeof propellerDamageSchema>, PropellerDamage>>
export type _ArmDamageMatches = Assert<Same<z.infer<typeof armDamageSchema>, ArmDamage>>
export type _PartDamageMatches = Assert<Same<z.infer<typeof partDamageSchema>, PartDamage>>
export type _EscDamageMatches = Assert<Same<z.infer<typeof escDamageSchema>, EscDamage>>
export type _DamageConfigMatches = Assert<Same<z.infer<typeof damageConfigSchema>, DamageConfig>>
export type _ContactEventMatches = Assert<Same<z.infer<typeof contactEventSchema>, ContactEvent>>
export type _DamageEventMatches = Assert<Same<z.infer<typeof damageEventSchema>, DamageEvent>>
export type _DetachedPoseMatches = Assert<Same<z.infer<typeof detachedPoseSchema>, DetachedPose>>
