import { z } from 'zod'
import type { AssetInfo } from './contract'

// Millimetres from the centre of the board outline, looking down on the top.
const label = z.string().max(512)
const coord = z.number().min(-5000).max(5000)
const positive = z.number().positive().max(5000)
const ring = z.array(z.tuple([coord, coord])).min(3).max(100000)
export const boardDesignSchema = z.strictObject({
  name: label.min(1),
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  widthMm: positive,
  heightMm: positive,
  thicknessMm: positive,
  warnings: z.array(z.string().max(4096)).max(2000),
  silkscreen: z.array(z.strictObject({
    text: z.string().max(4096), x: coord, y: coord, rotationDeg: z.number(), side: z.enum(['top', 'bottom']),
  })).max(50000),
  components: z.array(z.strictObject({
    ref: label.min(1), value: label, x: coord, y: coord, rotationDeg: z.number(),
    side: z.enum(['top', 'bottom']), hasModel: z.boolean(),
  })).max(10000),
  pads: z.array(z.strictObject({
    id: label.min(1), net: label, x: coord, y: coord, layers: z.array(label).min(1).max(64),
    contactMm: positive.optional(), drillMm: z.number().min(0).max(5000).optional(),
  })).max(50000),
  tracks: z.array(z.strictObject({
    net: label, layer: label, x1: coord, y1: coord, x2: coord, y2: coord, lengthMm: positive, widthMm: positive,
  })).max(50000),
  // Optional for saved imports that predate the multilayer network.
  layers: z.array(z.strictObject({
    name: label.min(1), zMm: coord, copperUm: positive.optional(),
  })).min(2).max(64).optional(),
  vias: z.array(z.strictObject({
    net: label, x: coord, y: coord, drillMm: positive, diameterMm: positive,
    layers: z.array(label.min(1)).min(2).max(64),
  })).max(20000).optional(),
  pours: z.array(z.strictObject({
    net: label, layer: label.min(1), outer: ring, holes: z.array(ring).max(10000),
  })).max(10000).optional(),
  unsupportedNets: z.array(label).max(50000),
})

export type BoardDesign = z.infer<typeof boardDesignSchema>
export interface BoardImport {
  asset: AssetInfo
  board: BoardDesign
  mode: 'mcp' | 'headless'
}
