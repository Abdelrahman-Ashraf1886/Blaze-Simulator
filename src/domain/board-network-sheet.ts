/**
 * Cell-centred finite volumes on a single net and layer. Take the UNION of
 * traces and filled islands before emitting resistors. Modelling a trace on
 * top of an already filled zone as a parallel conductor would count it twice.
 * Only whole squares are retained. This deliberately erodes narrow features
 * and can disconnect a coarse mesh, which must be reported as unsupported.
 */
import type { BoardDesign } from '../../electron/ipc/board'
import { requireCase } from './board-network-solver'

type XY = [number, number]
type Island = NonNullable<BoardDesign['pours']>[number]
type Track = BoardDesign['tracks'][number]
export type Contact = { x: number; y: number; diameter: number; node: number }
type Grid = {
  pitch: number
  cell: (key: number) => number
  link: (a: number, b: number, x: number, y: number, length: number) => void
  spend: (work: number) => void
}

// The input and pitch ranges keep both indices below 500,000 in magnitude.
const stride = 1_000_000
const key = (x: number, y: number) => x + stride * y
const eps = 1e-8

// Classify a ring by scanline parity. Exclude any cell crossed by the
// contour, even when a slot is narrower than one cell or lies between rows.
function ring(points: XY[], { pitch, spend }: Grid, hole: boolean) {
  const path = points.map(([x, y]) => [x / pitch, y / pitch] as XY)
  let low = Infinity, high = -Infinity
  for (const [, y] of path) {
    low = Math.min(low, Math.floor(y + eps))
    high = Math.max(high, Math.ceil(y - eps))
  }
  spend((high - low + 1) * path.length)
  const cells = new Set<number>()
  for (let j = low; j < high; ++j) {
    const mid = j + .5
    const cuts = new Set<number>()
    const crossings: number[] = []
    for (let i = 0; i < path.length; ++i) {
      const [ax, ay] = path[i]!, [bx, by] = path[(i + 1) % path.length]!
      const min = Math.min(ay, by), max = Math.max(ay, by)
      const at = (y: number) => ax + (bx - ax) * (y - ay) / (by - ay)
      if (min <= mid && max > mid) crossings.push(at(mid))
      if (max <= j + eps || min >= j + 1 - eps) continue
      const u = ay === by ? ax : at(Math.max(min, j))
      const v = ay === by ? bx : at(Math.min(max, j + 1))
      const left = Math.floor(Math.min(u, v) + eps)
      const right = Math.ceil(Math.max(u, v) - eps)
      spend(right - left)
      for (let x = left; x < right; ++x) cuts.add(x)
    }
    crossings.sort((a, b) => a - b)
    requireCase(crossings.length % 2 === 0, 'Invalid copper outline.')
    for (let i = 0; i < crossings.length; i += 2) {
      const left = Math.floor(crossings[i]! + eps), right = Math.ceil(crossings[i + 1]! - eps)
      spend(right - left)
      for (let x = left; x < right; ++x) if (hole || !cuts.has(x)) cells.add(key(x, j))
    }
    if (hole) for (const x of cuts) cells.add(key(x, j))
    requireCase(cells.size <= 50_000, 'Sheet mesh too large. Increase the pitch or isolate a smaller circuit.')
  }
  return cells
}

// A capsule is convex. All four corners must be inside to retain a cell.
// A contact is a disk, represented by coincident endpoints.
function capsule(grid: Grid, x1: number, y1: number, x2: number, y2: number, diameter: number, visit: (id: number) => void) {
  const r = diameter / 2, dx = x2 - x1, dy = y2 - y1, h = grid.pitch
  const minX = Math.floor((Math.min(x1, x2) - r) / h), minY = Math.floor((Math.min(y1, y2) - r) / h)
  const maxX = Math.ceil((Math.max(x1, x2) + r) / h), maxY = Math.ceil((Math.max(y1, y2) + r) / h)
  grid.spend((maxX - minX) * (maxY - minY))
  const square = dx * dx + dy * dy
  const inside = (x: number, y: number) => {
    const f = square === 0 ? 0 : Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / square))
    return (x - x1 - f * dx) ** 2 + (y - y1 - f * dy) ** 2 <= r ** 2 + 1e-14
  }
  for (let j = minY; j < maxY; ++j) {
    for (let i = minX; i < maxX; ++i) {
      const x = i * h, y = j * h
      if (inside(x, y) && inside(x + h, y) && inside(x, y + h) && inside(x + h, y + h)) visit(key(i, j))
    }
  }
}

export function sheet(grid: Grid, islands: Island[], traces: Track[], contacts: Contact[]) {
  const cells = new Set<number>(), pins = new Map<number, number>()
  const add = (id: number) => {
    cells.add(id)
    requireCase(cells.size <= 50_000, 'Too many sheet cells. Increase the pitch or isolate a smaller circuit.')
  }
  for (const zone of islands) {
    const filled = ring(zone.outer, grid, false)
    for (const cut of zone.holes) for (const id of ring(cut, grid, true)) filled.delete(id)
    requireCase(filled.size > 0, 'A copper island is unresolved. Reduce the sheet pitch.')
    for (const id of filled) add(id)
  }
  for (const t of traces) {
    let count = 0
    capsule(grid, t.x1, t.y1, t.x2, t.y2, t.widthMm, (id) => { count++; add(id) })
    requireCase(count > 0, 'A trace is unresolved in this sheet. Reduce the sheet pitch.')
  }
  for (const c of contacts) {
    let count = 0
    capsule(grid, c.x, c.y, c.x, c.y, c.diameter, (id) => {
      requireCase(!pins.has(id), 'Overlapping plane contacts.')
      count++
      pins.set(id, c.node)
      add(id)
    })
    requireCase(count > 0, 'A plane contact is unresolved. Reduce the sheet pitch.')
  }
  const h = grid.pitch
  const node = (id: number) => pins.get(id) ?? grid.cell(id)
  for (const id of cells) {
    const y = Math.round(id / stride), x = id - y * stride
    const a = node(id)
    for (const step of [1, stride]) {
      const other = id + step
      if (!cells.has(other)) continue
      const b = node(other)
      if (a === b) continue
      requireCase(!pins.has(id) || !pins.has(other), 'Two ideal contacts touch. A separate contact model is needed.')
      // An equipotential pad face lies half a cell from the adjacent centre.
      const length = pins.has(id) || pins.has(other) ? h / 2 : h
      grid.link(a, b, (x + (step === 1 ? 1 : .5)) * h, (y + (step === stride ? 1 : .5)) * h, length)
    }
  }
}
