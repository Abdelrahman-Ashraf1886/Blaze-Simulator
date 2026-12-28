import { z } from 'zod'
import { calibrationSchema, firmwareSchema } from './aircraft-identity'

export const MAX_REPLAY_POINTS = 100_000
const name = z.string().trim().min(1).max(200)
const channel = z.string().min(1).max(200)
const world = z.enum(['enu', 'north-west-up'])
const maxPoints = z.int().positive().max(MAX_REPLAY_POINTS).optional()
export const measuredProjectSchema = z.strictObject({ projectId: z.uuid() })
export const measuredIdSchema = z.strictObject({ id: z.uuid() })
export const configurationKeySchema = measuredProjectSchema.extend({ identityId: z.string().regex(/^[a-f0-9]{64}$/) })
export const captureAircraftSchema = measuredProjectSchema.extend({
  name: name.optional(), reason: z.string().trim().min(1).max(1000), firmware: firmwareSchema.optional(), calibration: calibrationSchema.optional(),
})
export const measuredOptionsSchema = z.strictObject({
  ulogWorld: world.optional(), vinciExport: z.boolean().optional(), requiredChannels: z.array(channel).max(512).optional(),
})
export const importMeasuredSchema = configurationKeySchema.extend({
  clockOffsetS: z.number(), options: measuredOptionsSchema.optional(),
})
export const measuredSamplesSchema = measuredIdSchema.extend({
  channel, fromS: z.number().optional(), toS: z.number().optional(), maxPoints,
}).refine(({ fromS, toS }) => fromS === undefined || toS === undefined || fromS <= toS, 'Inverted measured sample range')
export const measuredOffsetSchema = measuredIdSchema.extend({ clockOffsetS: z.number() })
export const measuredCompareSchema = measuredIdSchema.extend({
  channel, runId: z.uuid(), recordingChannel: channel, recordingWorld: world.optional(), maxPoints,
})
