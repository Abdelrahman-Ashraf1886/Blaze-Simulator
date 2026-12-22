import type { BoardDesign } from '../../electron/ipc/board'
import type { BoardPowerCase, BoardSegmentPower } from './board-power'
import { type Contact, sheet } from './board-network-sheet'
import { requireCase, solveDrops } from './board-network-solver'

type Pad = BoardDesign['pads'][number]
type Rail = BoardSegmentPower['rail']
type Geometry = Pick<BoardSegmentPower, 'trackId' | 'kind' | 'layer' | 'lengthMm' | 'widthMm' | 'xMm' | 'yMm'>
type Resistor = { a: number; b: number; ohm: number; area: number; geometry: Geometry }
type Input = { board: BoardDesign; load: BoardPowerCase; rail: Rail; source: Pad; sinks: Pad[]; rho: number }
const valid = (n: number | undefined): n is number => n !== undefined && n > 0 && Number.isFinite(n)
const point = (layer: string, x: number, y: number) => `${layer}:${Math.round(x * 1e6)},${Math.round(y * 1e6)}`

function network({ board, load, source, rail, sinks, rho }: Input, pitch: number) {
  const net = source.net
  const stack = board.layers
  requireCase(!!stack?.length, 'A copper stackup with layer depths is required.')
  const byName = new Map(stack.map((l) => [l.name, l]))
  requireCase(byName.size === stack.length && stack.every((l, i) =>
    /^(?:F|B|In[1-9]\d?)\.Cu$/.test(l.name) && l.zMm >= 0 && l.zMm <= board.thicknessMm &&
    (!i || l.zMm > stack[i - 1]!.zMm)), 'Invalid layer names or copper depths.')
  function thickness(layer: string) {
    const foil = byName.get(layer)
    requireCase(!!foil, `Unknown copper layer ${layer}.`)
    return (load.useStackCopper ? foil.copperUm! : load.copperUm) / 1000
  }
  const tracks = board.tracks.map((t, trackId) => ({ ...t, trackId })).filter((t) => t.net === net)
  const pours = (board.pours ?? []).filter((p) => p.net === net)
  const vias = (board.vias ?? []).filter((v) => v.net === net)
  const planes = new Set(pours.map((p) => p.layer))
  const active = new Set([...planes, ...tracks.map((t) => t.layer)])
  requireCase(active.size > 0, `No routed copper on ${net}.`)
  const nodes = new Map<string, number>(), edges: Resistor[] = []
  function node(key: string) {
    if (!nodes.has(key)) {
      requireCase(nodes.size < 24_000, 'Network exceeds 24,000 nodes per rail. Increase pitch or isolate a smaller circuit.')
      nodes.set(key, nodes.size)
    }
    return nodes.get(key)!
  }
  function resistor(a: number, b: number, area: number, geometry: Geometry) {
    requireCase(edges.length < 50_000, 'Network exceeds 50,000 resistors per rail.')
    const ohm = rho * 1000 * geometry.lengthMm / area
    requireCase(a !== b && valid(area) && valid(ohm), `Degenerate copper element on ${net}.`)
    edges.push({ a, b, ohm, area, geometry })
  }

  const terminals = new Set([source, ...sinks])
  const sides = (p: Pad) => p.layers.includes('*.Cu') ? [...byName.keys()] : p.layers
  function external(p: Pad) {
    const layers = sides(p)
    const side = layers.length === 1 ? layers[0]! : load.terminalLayer ?? 'F.Cu'
    requireCase(p.net === net && layers.includes(side) && byName.has(side), `Check net and terminal layer at ${p.id} on ${net}.`)
    return node(point(side, p.x, p.y))
  }
  external(source) // index 0 is the Dirichlet reference
  const outputs = sinks.map(external)
  requireCase(!outputs.includes(0), `Source and load coincide on ${net}.`)

  const contacts = new Map<string, Contact[]>()
  const seen = new Set<number>()
  function contact(x: number, y: number, diameter: number | undefined, drill: number | undefined,
    layers: string[], kind: 'via' | 'pad') {
    requireCase(layers.length > 0 && layers.every((l) => byName.has(l)), `Missing copper layer for ${kind} on ${net}.`)
    const ordered = layers.map((l) => byName.get(l)!).sort((a, b) => a.zMm - b.zMm)
    let previous = -1
    for (const [i, l] of ordered.entries()) {
      const id = node(point(l.name, x, y))
      requireCase(!seen.has(id), `Ambiguous stacked contacts on ${net}.`)
      seen.add(id)
      if (planes.has(l.name)) {
        requireCase(valid(diameter), `Missing plane contact size on ${net}.`)
        if (!contacts.has(l.name)) contacts.set(l.name, [])
        contacts.get(l.name)!.push({ x, y, diameter, node: id })
      }
      if (i > 0) {
        const prev = ordered[i - 1]!
        const t = (load.platingUm ?? 0) / 1000
        requireCase(valid(diameter) && valid(drill) && diameter > drill, `A round plated hole is required on ${net}.`)
        requireCase(valid(t) && 2 * t < drill, 'Enter positive barrel plating thinner than half the nominal drill diameter.')
        // Drill diameter d before plating. Annulus area π/4 [d² − (d − 2t)²].
        resistor(previous, id, Math.PI * t * (drill - t), {
          kind, trackId: -1, layer: prev.name + ' → ' + l.name,
          xMm: x, yMm: y, lengthMm: l.zMm - prev.zMm, widthMm: Math.PI * (drill - t),
        })
      }
      previous = id
    }
  }
  for (const p of board.pads) {
    if (p.net !== net) continue
    const layers = sides(p).filter((l) => active.has(l) || (terminals.has(p) && l === load.terminalLayer))
    if (terminals.has(p) && sides(p).length > 1 && !layers.includes(load.terminalLayer ?? 'F.Cu')) layers.push(load.terminalLayer ?? 'F.Cu')
    contact(p.x, p.y, p.contactMm, p.drillMm, layers, 'pad')
  }
  for (const v of vias) contact(v.x, v.y, v.diameterMm, v.drillMm, v.layers, 'via')
  for (const t of tracks) {
    if (planes.has(t.layer)) continue
    resistor(node(point(t.layer, t.x1, t.y1)), node(point(t.layer, t.x2, t.y2)), t.widthMm * thickness(t.layer), {
      kind: 'track', trackId: t.trackId, layer: t.layer, widthMm: t.widthMm, lengthMm: t.lengthMm,
      xMm: (t.x1 + t.x2) / 2, yMm: (t.y1 + t.y2) / 2,
    })
  }
  let budget = 8_000_000
  for (const layer of planes) {
    const foil = thickness(layer)
    sheet({
      pitch,
      spend: (amount) => {
        budget -= amount
        requireCase(budget >= 0, 'Sheet geometry exceeds the meshing budget.')
      },
      cell: (id) => node(`cell:${layer}:${id}`),
      link: (a, b, x, y, length) => resistor(a, b, pitch * foil, {
        trackId: -1, kind: 'sheet', layer, xMm: x, yMm: y, widthMm: pitch, lengthMm: length,
      }),
    }, pours.filter((p) => p.layer === layer), tracks.filter((t) => t.layer === layer), contacts.get(layer) ?? [])
  }

  const amps = new Float64Array(nodes.size)
  outputs.forEach((id, i) => { amps[id]! += load.loads[i]!.currentA })
  const v = solveDrops(edges, amps, net)
  const drops = outputs.map((id) => v[id]!)
  requireCase(drops.every(valid), `Invalid terminal drop on ${net}.`)
  const segments = edges.map(({ a, b, area, geometry, ohm }) => {
    const dropV = Math.abs(v[b]! - v[a]!), currentA = dropV / ohm
    return { ...geometry, rail, net, currentA, dropV, resistanceMohm: ohm * 1000,
      lossW: currentA * dropV, densityAmm2: currentA / area }
  })
  return { drops, segments, nodes: nodes.size, edges: edges.length }
}

export function solveBoardNetwork(input: Input) {
  const hasSheet = input.board.pours?.some((p) => p.net === input.source.net)
  const pitch = input.load.sheetPitchMm ?? .5
  requireCase(!hasSheet || (pitch >= .05 && pitch <= 2), 'Enter a coarse sheet pitch between 0.05 and 2 mm.')
  const coarse = network(input, pitch)
  if (!hasSheet) return { ...coarse, mesh: undefined }
  const fine = network(input, pitch / 2)
  const relativeChange = Math.max(...fine.drops.map((v, i) => Math.abs(coarse.drops[i]! / v - 1)))
  requireCase(relativeChange <= .1, 'A rail drop changed by over 10% on mesh refinement. Reduce the sheet pitch.')
  return { ...fine, mesh: { pitchMm: pitch / 2, relativeChange, nodes: fine.nodes, edges: fine.edges } }
}
