import { z } from 'zod'
import type { AircraftIdentity } from '../../src/domain/aircraft-identity'

const text = z.string().trim().min(1).max(1000)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const number = z.number()
const axis = z.tuple([number, number, number])
const rotation = z.tuple([number, number, number, number])
const inertia = z.tuple([number, number, number, number, number, number])
const unknown = z.strictObject({ known: z.literal(false), reason: text })
const fact = <T extends z.ZodType>(value: T) => z.union([unknown, value])

export const firmwareSchema = z.strictObject({ stack: text, version: text, sha256: digest.optional() })
export const calibrationSchema = z.strictObject({ name: text, sha256: digest })

const spec = z.union([
  unknown, number, text,
  z.strictObject({ value: number, dimension: text }),
  z.strictObject({ ports: z.array(z.strictObject({ name: text, type: text })) }),
  z.strictObject({ dimensions: z.record(z.string(), text), rows: z.array(z.record(z.string(), z.union([number, text]))) }),
])
const component = fact(z.strictObject({
  category: text, manufacturer: fact(text), name: text, specs: z.record(z.string(), spec),
}))
const part = z.strictObject({
  kind: text, component, positionM: axis, rotation, massKg: fact(number.positive()),
  shape: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('box'), size: axis }),
    z.strictObject({ type: z.literal('cylinder'), radius: number, height: number }),
    z.strictObject({ type: z.literal('model'), sha256: digest, scaleToM: number.positive(), upAxis: z.enum(['y', 'z']) }),
  ]),
  inertiaOverride: fact(z.strictObject({ tensor: inertia, comOffsetM: axis })),
})
export const aircraftIdentitySchema = z.strictObject({
  version: z.literal(1),
  frame: z.literal('FLU'),
  units: z.strictObject({ mass: z.literal('kg'), position: z.literal('m'), inertia: z.literal('kg·m²'), specs: z.literal('SI') }),
  frameDesign: z.strictObject({
    type: z.enum(['quad-x', 'hex-x', 'octo-x']), motorDiagonal: number.positive(), armWidth: number.positive(),
    armThickness: number.positive(), plateSize: number.positive(), plateThickness: number.positive().optional(),
  }),
  massKg: fact(number.positive()),
  cgM: fact(axis),
  // Ixx, Iyy, Izz, Ixy, Ixz, Iyz, about cgM in body axes.
  inertiaKgM2: fact(inertia),
  motors: z.array(z.strictObject({
    index: z.int().nonnegative(), positionM: fact(axis), thrustAxis: fact(axis), spin: fact(z.enum(['cw', 'ccw'])),
    motor: component, propeller: component,
  })).max(32).refine((motors) => new Set(motors.map(({ index }) => index)).size === motors.length, 'Duplicate motor index'),
  board: fact(z.array(component).nonempty()),
  battery: fact(z.array(component).nonempty()),
  parts: z.array(part),
  firmware: fact(firmwareSchema),
  calibration: fact(calibrationSchema),
}) satisfies z.ZodType<AircraftIdentity>
