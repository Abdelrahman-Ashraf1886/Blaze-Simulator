/**
 * Where everything on the 3D wiring bench sits, and where each contact and cable end is.
 * Works in metres, Z up, on a table at z = 0. No React; three.js only for the matrices.
 */
import { Euler, Matrix4, Quaternion, Vector3 } from 'three'
import type { AssemblyDocument, AssemblyPart } from '../../../electron/ipc/contract'
import { benchIndex, benchParts, conductorsOf, pinsOf, pinWireColor, type BenchIndex, type BenchPart } from '../../domain/pins'
import type { Board, BoardContact } from '../../domain/boards'
import { libraryModelZ } from '../../three/boards'
import { libraryModelFor } from '../../three/boards/library-models'
import { legacyM10Contacts, mappedContacts } from './library-contacts'
import { portsOf, type WiringPart } from '../../domain/wiring'
import type { FrameGeometry } from '../../three/frame-geometry'
import { connectorBasis, partConnectors, type WireConnector } from '../../three/wire-connectors'
import { halfHeight, type AssetBounds } from '../workshop/assembly-ops'
import { effectiveShape, type ComponentIndex } from '../workshop/links'

type V3 = [number, number, number]

export interface PlacedPin {
  id: string
  /** Where the wire meets the contact, and the way it leaves, on the bench. */
  at: V3
  out: V3
  radius: number
}

export interface PlacedPart {
  bench: BenchPart
  /** The drone part with its library size, or null for a microcontroller. */
  part: AssemblyPart | null
  position: V3
  yaw: number
  /** Largest half-size on the table, for the camera. */
  extent: number
  pins: PlacedPin[]
  connectors: Map<string, WireConnector>
  model?: string
}

export interface BenchLayout {
  parts: PlacedPart[]
  index: BenchIndex
}

const MM = 0.001
const roleOf = (p: WiringPart) => p.component?.category ?? p.kind

/** Default places in millimetres: power behind the flight controller, sensors ahead, motors at their corners. */
function defaultPlaces(parts: readonly BenchPart[], geo: FrameGeometry): Map<string, { x: number; y: number; yaw: number }> {
  const out = new Map<string, { x: number; y: number; yaw: number }>()
  const of = (role: string) => parts.filter((p) => p.part && roleOf(p.part) === role)
  const angle = (n: number) => {
    const at = geo.motors.find((m) => m.number === n)?.position
    return at ? Math.atan2(at[1], at[0]) : null
  }
  let spare = 0
  const beside = () => ({ x: -260 + 90 * (spare % 8), y: 300 + 90 * Math.floor(spare++ / 8), yaw: 0 })
  of('flight-controller').forEach((p, i) => out.set(p.id, { x: 0, y: 110 * i, yaw: 0 }))
  of('power-module').forEach((p, i) => out.set(p.id, { x: -230, y: 60 * i, yaw: 0 }))
  of('battery').forEach((p, i) => out.set(p.id, { x: -330, y: 170 * i + 40, yaw: Math.PI / 2 }))
  const escs = of('esc').sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  const single = escs.length > 1
  escs.forEach((p, i) => {
    const a = single ? angle(i + 1) : null
    out.set(p.id, a !== null ? { x: 140 * Math.cos(a), y: 140 * Math.sin(a), yaw: a } : single ? beside() : { x: -120, y: 0, yaw: Math.PI })
  })
  for (const p of of('motor')) {
    const a = p.part!.motorNumber ? angle(p.part!.motorNumber) : null
    out.set(p.id, a !== null ? { x: 235 * Math.cos(a), y: 235 * Math.sin(a), yaw: a } : beside())
  }
  const extras = parts.filter((p) => p.part && !out.has(p.id))
  extras.forEach((p, i) => {
    const role = p.part!.component?.specs.role?.value
    out.set(p.id, { x: 190, y: (i - (extras.length - 1) / 2) * 62, yaw: role === 'gps' || role === 'telemetry-radio' ? 0 : Math.PI })
  })
  parts.filter((p) => !p.part).forEach((p, i) => out.set(p.id, { x: -60 + 130 * i, y: -300, yaw: 0 }))
  return out
}

export function benchLayout(doc: AssemblyDocument, wiring: readonly WiringPart[], geo: FrameGeometry, components: ComponentIndex, assets: AssetBounds, library: ReadonlyMap<string, Board> = new Map()): BenchLayout {
  const bench = benchParts(wiring, doc.boards)
  const places = defaultPlaces(bench, geo)
  const byId = new Map(doc.parts.map((p) => [p.id, p]))
  const displayed = new Set(bench.map((b) => b.id))
  // Library parts with no saved wiring ports get a separate row. Propellers take no wires, and would only shrink the view.
  let right = -320
  for (const part of wiring) {
    const source = byId.get(part.id)
    if (displayed.has(part.id) || !source || source.kind === 'propeller' || !libraryModelFor(source.componentId)) continue
    const shape = effectiveShape(source, components)
    const radius = shape.type === 'cylinder' ? shape.radius * 1000 : shape.type === 'box' ? Math.max(...shape.size) * 500 : 25
    bench.push({ id: part.id, name: part.name, part, board: null })
    places.set(part.id, { x: right + radius, y: 550, yaw: 0 })
    right += radius * 2 + 30
  }
  const positions = new Map<string, Map<string, BoardContact>>()
  const m10 = new Map<string, { model: string; board: Board; contacts: Map<string, BoardContact> }>()
  const index = benchIndex(bench, (b) => {
    const pins = pinsOf(b)
    const model = libraryModelFor(byId.get(b.id)?.componentId)
    const board = model && library.get(model)
    if (b.board?.id === 'holybro-m10-gps' && board && model) {
      const contacts = legacyM10Contacts(b.board, board)
      if (contacts.size === pins.length) {
        m10.set(b.id, { model, board, contacts })
        return pins.map((pin) => {
          const physical = contacts.get(pin.id)!
          return { ...pin, notVerified: [...pin.notVerified, ...physical.notVerified] }
        })
      }
    }
    if (b.board || !b.part || !board) return pins
    const mapped = new Map(portsOf(b.part).flatMap((port) =>
      [...mappedContacts(board, roleOf(b.part!), port, pins.filter((p) => p.port === port.id))],
    ))
    positions.set(b.id, mapped)
    return pins.map((pin) => {
      const contact = mapped.get(pin.id)
      return contact
        ? { ...pin, label: contact.printedLabel ?? contact.id.replaceAll('_', ' '), notVerified: [...pin.notVerified, ...contact.notVerified] }
        : { ...pin, notVerified: [...pin.notVerified, 'socket mapping'] }
    })
  })
  const escs = bench.filter((b) => b.part && roleOf(b.part) === 'esc').sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  const parts = bench.map((b): PlacedPart => {
    const place = places.get(b.id)!
    const { x, y } = doc.bench?.[b.id] ?? place
    const source = byId.get(b.id)
    const part = source ? { ...source, shape: effectiveShape(source, components) } : null
    const newerM10 = m10.get(b.id)
    const board = newerM10?.board ?? b.board
    const model = newerM10?.model ?? b.board?.id ?? libraryModelFor(part?.componentId)
    const data = model ? library.get(model) : undefined
    const measured = positions.get(b.id)
    const offsetZ = model && part ? libraryModelZ(model, part.shape) : 0
    const rotation = new Quaternion().setFromEuler(new Euler(0, 0, place.yaw))
    const turned = new Matrix4().makeRotationFromQuaternion(rotation)
    const connectors = b.board || !part || !b.part ? new Map<string, WireConnector>() : partConnectors(b.part, part.shape, turned, geo, b.part.motorNumber ?? (escs.length > 1 && escs.includes(b) ? escs.indexOf(b) + 1 : undefined))
    // The M10's cable leaves through its underside, which lies on the table: bring it out at the back edge.
    if (part?.shape.type === 'box' && b.part?.component?.specs.role?.value === 'gps') {
      const gps = connectors.get('data')
      if (gps) connectors.set('data', { ...gps, anchor: [-part.shape.size[0] / 2, 0, 0.002 - part.shape.size[2] / 2], direction: [-1, 0, 0] })
    }
    const z = board ? -board.bounds.min[2] * MM
      : part ? Math.max(halfHeight(part.shape, assets), -(data?.bounds.min[2] ?? 0) * MM - offsetZ) : 0
    const position: V3 = [x * MM, y * MM, z]
    const world = (v: Vector3): V3 => v.applyQuaternion(rotation).add(new Vector3(...position)).toArray()
    const turn = (v: Vector3): V3 => v.applyQuaternion(rotation).toArray()
    const pins: PlacedPin[] = []
    if (board) {
      const sockets = new Map(board.connectors.map((c) => [c.id, c]))
      for (const [id, c] of newerM10?.contacts ?? board.contacts.map((c) => [c.id, c] as const)) {
        const connector = sockets.get(c.connector)
        const direction = connector?.wireDirection ?? [0, 0, 1]
        // A pin that points down is joined at its solder point on top, where it can be seen and clicked.
        const down = direction[2] < 0 && board.id === 'arduino-uno-r3'
        const at = world(new Vector3(c.position[0] * MM, c.position[1] * MM, down ? 0.0024 : c.position[2] * MM))
        pins.push({ id, at, out: turn(down ? new Vector3(0, 0, 1) : new Vector3(...direction)), radius: (connector?.pitch ?? 2) * MM * 0.42 })
      }
    } else if (b.part) {
      for (const port of portsOf(b.part)) {
        const socket = connectors.get(port.id)
        const own = index.pins(b.id).filter((p) => p.port === port.id)
        // Imported shapes have no connector layout: spread their ports along the edge.
        const anchor = socket?.anchor ?? [0, (portsOf(b.part).indexOf(port) - 1) * 0.006, 0]
        const direction = new Vector3(...(socket?.direction ?? [1, 0, 0]))
        const basis = connectorBasis(direction)
        const pitch = ((socket?.width ?? 0.005) * 0.85) / own.length
        own.forEach((pin, i) => {
          const contact = measured?.get(pin.id)
          const physical = contact && data?.connectors.find((c) => c.id === contact.connector)
          if (contact && physical?.wireDirection) {
            const at = new Vector3(...contact.position).multiplyScalar(MM)
            at.z += offsetZ
            pins.push({ id: pin.id, at: world(at), out: turn(new Vector3(...physical.wireDirection)), radius: (physical.pitch ?? 2) * MM * 0.42 })
            return
          }
          const at = new Vector3((i - (own.length - 1) / 2) * pitch, 0, 0).applyMatrix4(basis).add(new Vector3(...anchor))
          const point = world(at)
          pins.push({ id: pin.id, at: point, out: turn(direction.clone()), radius: Math.min(0.0016, Math.max(0.0005, pitch * 0.48)) })
        })
      }
    }
    const extent = board ? Math.max(...board.bounds.min.map(Math.abs), ...board.bounds.max.map(Math.abs)) * MM
      : part?.shape.type === 'cylinder' ? part.shape.radius : part?.shape.type === 'box' ? Math.max(...part.shape.size) / 2 : 0.04
    return { bench: b, part, position, yaw: place.yaw, extent, pins, connectors, model }
  })
  return { parts, index }
}

export interface DrawnWire {
  key: string
  /** The cable or single wire this conductor belongs to. */
  wireId: string
  single: boolean
  color: string
  radius: number
  points: V3[]
}

const smooth = (index: number, count: number, spacing: number) => (index - (count - 1) / 2) * spacing

/** A conductor's path: straight out of each contact, over the bench between them. */
export function wirePath(from: PlacedPin, to: PlacedPin, lift = 0.02, shift = 0): V3[] {
  const a = new Vector3(...from.at)
  const b = new Vector3(...to.at)
  const reach = Math.min(0.012, Math.max(0.004, a.distanceTo(b) / 4))
  const leave = (at: Vector3, out: V3) => {
    const p = at.clone().addScaledVector(new Vector3(...out), reach)
    p.z = Math.max(p.z, 0.0015)
    return p
  }
  const a1 = leave(a, from.out)
  const b1 = leave(b, to.out)
  const side = new Vector3(b.y - a.y, a.x - b.x, 0)
  if (side.lengthSq() > 0) side.normalize()
  const top = Math.max(a1.z, b1.z) + Math.min(lift, a.distanceTo(b) / 5)
  const middle = (t: number) => {
    const p = a1.clone().lerp(b1, t).addScaledVector(side, shift)
    p.z = top
    return p
  }
  return [a, a1, middle(0.3), middle(0.7), b1, b].map((p) => p.toArray())
}

const HEX = { red: '#d23b34', black: '#26282b', yellow: '#e3b93a', blue: '#3f7fd0', white: '#e6e6e2', green: '#46a15c', orange: '#dd8130', grey: '#8d949c' } as const

export function drawnWires(doc: AssemblyDocument, layout: BenchLayout): DrawnWire[] {
  const pins = new Map(layout.parts.flatMap((p) => p.pins.map((pin) => [`${p.bench.id}\n${pin.id}`, pin])))
  const pin = (end: { partId: string; pin: string }) => pins.get(`${end.partId}\n${layout.index.pin(end)?.id ?? end.pin}`)
  const cables = (doc.wires ?? []).flatMap((w) => {
    const conductors = conductorsOf(layout.index, w)
    const power = [w.from, w.to].some((end) => {
      const part = layout.index.part(end.partId)?.part
      return part && portsOf(part).some((p) => p.id === end.port && p.kind === 'power')
    })
    const phases = [w.from.port, w.to.port].includes('phases')
    const radius = power ? 0.0016 : phases ? 0.0011 : 0.00042
    return conductors.flatMap((c, i): DrawnWire[] => {
      const a = pin(c.from)
      const b = pin(c.to)
      return a && b ? [{ key: `${w.id}:${i}`, wireId: w.id, single: false, color: HEX[w.color ?? c.color], radius, points: wirePath(a, b, 0.024, smooth(i, conductors.length, radius * 2.3)) }] : []
    })
  })
  const singles = (doc.pinWires ?? []).flatMap((w): DrawnWire[] => {
    const a = pin(w.from)
    const b = pin(w.to)
    return a && b ? [{ key: w.id, wireId: w.id, single: true, color: HEX[pinWireColor(layout.index, w)], radius: 0.0006, points: wirePath(a, b, 0.045) }] : []
  })
  return [...cables, ...singles]
}
