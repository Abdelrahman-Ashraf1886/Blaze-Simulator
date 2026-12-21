import { z } from 'zod'
import type { AssetInfo } from './contract'

// Millimetres from the centre of the board outline, looking down on the top.
const label = z.string().max(512)
const coord = z.number().min(-5000).max(5000)
const positive = z.number().positive().max(5000)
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
  })).max(50000),
  tracks: z.array(z.strictObject({
    net: label, layer: label, x1: coord, y1: coord, x2: coord, y2: coord, lengthMm: positive, widthMm: positive,
  })).max(50000),
  unsupportedNets: z.array(label).max(50000),
})

export type BoardDesign = z.infer<typeof boardDesignSchema>
export interface BoardImport {
  asset: AssetInfo
  board: BoardDesign
  mode: 'mcp' | 'headless'
}
