/**
 * Feed voltage is specified at the board pads. Loads draw fixed DC current.
 * Imported stackups support plated barrels and meshed copper sheets.
 * No connector resistance, switching or self-heating in this operating point.
 * Current density identifies a geometric bottleneck, never a current rating.
 */
import type { BoardDesign } from '../../electron/ipc/board'
import { copperResistivity } from './electrical'
import { solveBoardNetwork } from './board-network'
import { requireCase, Unsupported } from './board-network-solver'

type Track = BoardDesign['tracks'][number]
type Pad = BoardDesign['pads'][number]
type Rail = 'positive' | 'return'
type Terminals = { positivePad: string; returnPad: string }

export type BoardLoad = Terminals & { id?: string; currentA: number }
export interface BoardPowerCase extends Terminals {
  voltageV: number
  copperUm: number
  tempC: number
  platingUm?: number
  sheetPitchMm?: number
  terminalLayer?: 'F.Cu' | 'B.Cu'
  useStackCopper?: boolean
  loads: readonly BoardLoad[]
  /** Optional upstream converter. Its regulated output is voltageV. */
  converter?: { inputVoltageV: number; efficiencyPct: number }
}

export interface BoardSegmentPower {
  trackId: number // index in board.tracks, −1 for barrel and sheet elements
  kind?: 'track' | 'via' | 'pad' | 'sheet'
  layer?: string
  widthMm?: number
  xMm?: number
  yMm?: number
  net: string
  rail: Rail
  lengthMm: number
  resistanceMohm: number
  currentA: number
  densityAmm2: number
  dropV: number
  lossW: number
}

export type BoardPowerResult =
  | { ok: false; problem: string }
  | {
      ok: true
      currentA: number
      copperLossW: number
      boardInputW: number
      deliveredW: number
      efficiencyPct: number
      loads: (BoardLoad & { positiveDropV: number; returnDropV: number; voltageV: number; powerW: number })[]
      segments: BoardSegmentPower[]
      bottleneck: BoardSegmentPower
      mesh?: { pitchMm: number; nodes: number; edges: number; relativeChange: number }
      converter: null | { inputCurrentA: number; inputPowerW: number; lossW: number; overallEfficiencyPct: number }
    }

const positive = (n: number) => Number.isFinite(n) && n > 0
// The KiCad coordinate grid is 1 nm. Do not bridge gaps using pad radius.
const vertex = (x: number, y: number) => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`
const endpoints = (t: Track) => [vertex(t.x1, t.y1), vertex(t.x2, t.y2)]
const onLayer = (p: Pad, layer: string) => p.layers.includes(layer) || p.layers.includes('*.Cu')

/** Distance from a point to the finite centerline, in mm. */
function distance(t: Track, x: number, y: number) {
  const dx = t.x2 - t.x1, dy = t.y2 - t.y1
  const f = Math.max(0, Math.min(1, ((x - t.x1) * dx + (y - t.y1) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(x - t.x1 - dx * f, y - t.y1 - dy * f)
}

function straddles(a: Track, b: Track) {
  const side = (x: number, y: number) => (a.x2 - a.x1) * (y - a.y1) - (a.y2 - a.y1) * (x - a.x1)
  return side(b.x1, b.y1) * side(b.x2, b.y2) < 0
}

// A short acute fork can merge along an entire leg even if its two
// centerlines share only the root. Do not count that leg as a separate wire.
function foldsBack(a: Track, b: Track, shared: string, reach: number) {
  const [x, y, ax, ay] = vertex(a.x1, a.y1) === shared ? [a.x1, a.y1, a.x2, a.y2] : [a.x2, a.y2, a.x1, a.y1]
  const [bx, by] = vertex(b.x1, b.y1) === shared ? [b.x2, b.y2] : [b.x1, b.y1]
  const dot = (ax - x) * (bx - x) + (ay - y) * (by - y)
  return dot > 1e-12 * a.lengthMm * b.lengthMm && Math.min(distance(a, bx, by), distance(b, ax, ay)) <= reach
}

// The graph accepts only explicit endpoint junctions. Refuse crossings,
// unsplit tees, overlaps and shorts instead of reporting an invented split.
function checkCopper(board: BoardDesign, selected: Set<string>) {
  const ordered = board.tracks.map((t) => ({
    t, left: Math.min(t.x1, t.x2) - t.widthMm / 2, right: Math.max(t.x1, t.x2) + t.widthMm / 2,
  })).sort((a, b) => a.left - b.left)
  const pads = [...board.pads].sort((a, b) => a.x - b.x)
  let pairs = 0, firstPad = 0
  const countPair = () => requireCase(++pairs <= 2_000_000, 'Too many overlapping copper bounds for the DC estimator.')
  for (const [i, { t: a, left, right }] of ordered.entries()) {
    // The export contains pad centers. KiCad checks the full pad shapes.
    while (firstPad < pads.length && pads[firstPad]!.x < left) firstPad++
    for (let j = firstPad; j < pads.length && pads[j]!.x <= right; j++) {
      countPair()
      const p = pads[j]!
      if ((!selected.has(a.net) && !selected.has(p.net)) || !onLayer(p, a.layer)) continue
      if (distance(a, p.x, p.y) <= a.widthMm / 2) {
        requireCase(p.net === a.net && endpoints(a).includes(vertex(p.x, p.y)),
          `Pad ${p.id} overlaps a ${a.net} track away from a valid junction on ${a.layer}.`)
      }
    }
    for (let j = i + 1; j < ordered.length && ordered[j]!.left <= right; j++) {
      countPair()
      const b = ordered[j]!.t
      if (a.layer !== b.layer || (!selected.has(a.net) && !selected.has(b.net))) continue
      const reach = (a.widthMm + b.widthMm) / 2
      if (Math.min(a.y1, a.y2) - Math.max(b.y1, b.y2) > reach ||
          Math.min(b.y1, b.y2) - Math.max(a.y1, a.y2) > reach) continue
      const shared = a.net === b.net && endpoints(a).find((p) => endpoints(b).includes(p))
      if (shared) {
        requireCase(!foldsBack(a, b, shared, reach), `Overlapping tracks on ${a.net}.`)
        continue
      }
      const touches = (straddles(a, b) && straddles(b, a)) ||
        Math.min(distance(a, b.x1, b.y1), distance(a, b.x2, b.y2), distance(b, a.x1, a.y1), distance(b, a.x2, a.y2)) <= reach
      requireCase(!touches, `Check crossing or touching copper on ${a.net} and ${b.net}. Only explicit end junctions are supported.`)
    }
  }
}

function solve(board: BoardDesign, load: BoardPowerCase): BoardPowerResult {
  requireCase(positive(load.voltageV) && (load.useStackCopper
    ? !!board.layers?.length && board.layers.every(l => positive(l.copperUm ?? 0))
    : positive(load.copperUm)), 'Enter positive feed voltage and copper thickness for all layers.')
  requireCase(Number.isFinite(load.tempC) && load.tempC >= -50 && load.tempC <= 150, 'Enter copper temperature from −50 to 150 °C.')
  requireCase(load.loads.length > 0 && load.loads.every((l) => positive(l.currentA)), 'Enter a positive DC current for each load.')
  const currentA = load.loads.reduce((sum, l) => sum + l.currentA, 0)
  const boardInputW = currentA * load.voltageV
  requireCase(positive(boardInputW), 'Input power is out of range.')

  const pads = new Map(board.pads.map((p) => [p.id, p]))
  requireCase(pads.size === board.pads.length, 'Duplicate pad identifiers.')
  function pad(id: string) {
    const p = pads.get(id)
    requireCase(p !== undefined && !!p.net.trim(), `Choose a connected pad (${id || 'none selected'}).`)
    return p
  }
  const positivePad = pad(load.positivePad)
  const returnPad = pad(load.returnPad)
  requireCase(positivePad.net !== returnPad.net, 'Feed positive and return must be different nets.')
  const nets = new Set([positivePad.net, returnPad.net])
  requireCase(!board.unsupportedNets.includes('*'), 'DC estimation disabled for this board. Check the import warnings.')
  for (const net of nets) {
    requireCase(!board.unsupportedNets.includes(net),
      `${net} contains unsupported copper. Check the import warnings.`)
  }

  // A malformed third-party trace could conceal a short in the bounds sweep.
  for (const t of board.tracks) {
    requireCase(/^(?:F|B|In[1-9]\d?)\.Cu$/.test(t.layer), `Invalid copper layer on ${t.net}.`)
    requireCase(positive(t.widthMm) && positive(t.lengthMm) &&
      Math.abs(Math.hypot(t.x2 - t.x1, t.y2 - t.y1) - t.lengthMm) <= 1e-6 &&
      vertex(t.x1, t.y1) !== vertex(t.x2, t.y2), `Invalid straight track on ${t.net}.`)
  }

  const segments: BoardSegmentPower[] = []
  const rho = copperResistivity(load.tempC)
  let mesh: { pitchMm: number; nodes: number; edges: number; relativeChange: number } | undefined
  function route(rail: Rail, source: Pad) {
    const net = source.net
    if (board.layers || board.pours?.some((p) => p.net === net) || board.vias?.some((v) => v.net === net)) {
      const sinks = load.loads.map((l) => pad(rail === 'positive' ? l.positivePad : l.returnPad))
      const result = solveBoardNetwork({ board, load, rail, source, sinks, rho })
      for (const segment of result.segments) segments.push(segment)
      if (result.mesh) {
        mesh = {
          pitchMm: result.mesh.pitchMm,
          nodes: (mesh?.nodes ?? 0) + result.mesh.nodes,
          edges: (mesh?.edges ?? 0) + result.mesh.edges,
          relativeChange: Math.max(mesh?.relativeChange ?? 0, result.mesh.relativeChange),
        }
      }
      return result.drops
    }
    // Earlier saved boards have no stackup. Only explicit single-layer trees
    // can be estimated from these metadata.
    const layer = board.tracks.find((t) => t.net === net)?.layer
    requireCase(!!layer && onLayer(source, layer), `No track layer matches source pad ${source.id} on ${net}.`)
    type Edge = { trackId: number; to: string }
    const graph = new Map<string, Edge[]>()
    function connect(from: string, edge: Edge) {
      if (!graph.has(from)) graph.set(from, [])
      graph.get(from)!.push(edge)
    }
    for (const [trackId, t] of board.tracks.entries()) {
      if (t.net !== net) continue
      requireCase(t.layer === layer, `Multiple layers on ${net} need a plated connection model.`)
      const a = vertex(t.x1, t.y1), b = vertex(t.x2, t.y2)
      connect(a, { trackId, to: b })
      connect(b, { trackId, to: a })
    }

    const root = vertex(source.x, source.y)
    const order = [root]
    const parent = new Map<string, Edge>()
    for (const node of order) {
      for (const { trackId, to } of graph.get(node) ?? []) {
        if (parent.get(node)?.trackId === trackId) continue
        requireCase(to !== root && !parent.has(to), `Loop or parallel route on ${net}. Only copper trees are supported.`)
        parent.set(to, { trackId, to: node })
        order.push(to)
      }
    }
    requireCase(graph.has(root) && graph.size === order.length, `Disconnected track or source pad gap on ${net}.`)
    for (const p of board.pads) {
      if (p.net !== net) continue
      requireCase(onLayer(p, layer) && graph.has(vertex(p.x, p.y)),
        `Pad ${p.id} needs an explicit track endpoint on ${net}. Check layer and gaps.`)
    }
    const amps = new Map<string, number>()
    const terminals = load.loads.map((l) => {
      const p = pad(rail === 'positive' ? l.positivePad : l.returnPad)
      const key = vertex(p.x, p.y)
      requireCase(p.net === net && onLayer(p, layer) && parent.has(key),
        `Pad ${p.id} must end on a routed ${net} track on ${layer}. Check net, layer and gaps.`)
      amps.set(key, (amps.get(key) ?? 0) + l.currentA)
      return key
    })

    // Accumulate all downstream loads before evaluating a shared trunk.
    const drops = new Map<string, number>([[root, 0]])
    for (let i = order.length - 1; i > 0; i--) {
      const node = order[i]!
      const { trackId, to } = parent.get(node)!
      const t = board.tracks[trackId]!
      const currentA = amps.get(node) ?? 0
      amps.set(to, (amps.get(to) ?? 0) + currentA)
      const areaMm2 = t.widthMm * load.copperUm / 1000
      const resistance = rho * (t.lengthMm / 1000) / (areaMm2 * 1e-6)
      const dropV = currentA * resistance
      const densityAmm2 = currentA / areaMm2
      requireCase(positive(resistance * 1000) && Number.isFinite(densityAmm2), `Invalid copper cross-section on ${net}.`)
      drops.set(node, dropV)
      segments.push({ trackId, net, rail, lengthMm: t.lengthMm, resistanceMohm: resistance * 1000,
        currentA, densityAmm2, dropV, lossW: dropV * currentA })
    }
    for (const [node, edge] of parent) drops.set(node, drops.get(node)! + drops.get(edge.to)!)
    return terminals.map((key) => drops.get(key)!)
  }

  const plus = route('positive', positivePad)
  const minus = route('return', returnPad)
  checkCopper(board, nets)
  const loads = load.loads.map((l, i) => {
    const positiveDropV = plus[i]!, returnDropV = minus[i]!
    const voltageV = load.voltageV - (positiveDropV + returnDropV)
    requireCase(positive(voltageV), `Voltage exhausted at ${l.positivePad}. This constant-current case is infeasible.`)
    return { ...l, positiveDropV, returnDropV, voltageV, powerW: voltageV * l.currentA }
  })
  const deliveredW = loads.reduce((sum, l) => sum + l.powerW, 0)
  const copperLossW = segments.reduce((sum, s) => sum + s.lossW, 0)
  requireCase(positive(deliveredW) && positive(copperLossW) &&
    Math.abs((deliveredW + copperLossW) / boardInputW - 1) < 1e-9, 'Power balance is out of range.')
  const efficiencyPct = 100 * (deliveredW / boardInputW)
  let converter = null
  if (load.converter) {
    const { inputVoltageV, efficiencyPct } = load.converter
    requireCase(positive(inputVoltageV) && positive(efficiencyPct) && efficiencyPct <= 100, 'Enter converter input voltage and efficiency above 0 and at most 100%.')
    const inputPowerW = boardInputW / (efficiencyPct / 100)
    const inputCurrentA = inputPowerW / inputVoltageV
    requireCase(positive(inputPowerW) && positive(inputCurrentA), 'Converter operating point is out of range.')
    converter = { inputPowerW, inputCurrentA, lossW: inputPowerW - boardInputW, overallEfficiencyPct: 100 * (deliveredW / inputPowerW) }
  }
  segments.sort((a, b) => a.trackId - b.trackId)
  const bottleneck = segments.reduce((a, b) => b.densityAmm2 > a.densityAmm2 ? b : a)
  return { ok: true, currentA, copperLossW, boardInputW, deliveredW, efficiencyPct, segments, loads, bottleneck, converter,
    ...(mesh && { mesh }) }
}

export function calculateBoardPower(board: BoardDesign, load: BoardPowerCase): BoardPowerResult {
  try {
    return solve(board, load)
  } catch (error) {
    if (error instanceof Unsupported) return { ok: false, problem: error.message }
    throw error
  }
}
