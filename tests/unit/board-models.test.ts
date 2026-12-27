import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

/** Markers must sit within this distance of the JSON position. */
const MARKER_TOLERANCE_MM = 0.01
/** Drawn connectors must match their stated bounds within this distance. */
const BOUNDS_TOLERANCE_MM = 0.05
const MAX_BYTES = 2_000_000
const MAX_TRIANGLES = 50_000

const DIR = resolve(import.meta.dirname, '../../src/three/boards')
const DATA = resolve(import.meta.dirname, '../../src/domain/boards')
const BOARDS = { 'arduino-uno-r3': 54, 'holybro-pixhawk-6c': 114, 'esp32-devkitc-v4': 43 }
const STACKS = ['PX4', 'ArduPilot', 'Betaflight', 'INAV', 'Arduino sketch']
const STATUSES = ['supported', 'not supported', 'not verified']
/** A contact without a source for one of these must list the matching word in notVerified. */
const SOURCED = ['number', 'signal', 'positionXY', 'height'] as const

type Vec3 = [number, number, number]
interface Bounds {
  min: Vec3
  max: Vec3
}
type Sources = Record<string, string | null>
interface Contact {
  id: string
  connector: string
  number: number | null
  printedLabel: string | null
  position: Vec3
  voltage: string | null
  direction: string | null
  functions: string[]
  sources: Sources
  notVerified: string[]
}
interface Board {
  id: string
  bounds: Bounds
  size: { mm: Vec3; source: string }
  sources: Record<string, { url: string; licence: string }>
  flightStacks: Record<string, { status: string; detail: string; source: string }>
  connectors: { id: string; bounds: Bounds; wireDirection: Vec3; sources: Sources; notVerified: string[] }[]
  contacts: Contact[]
}
interface Gltf {
  nodes: { name: string; mesh?: number; children?: number[]; translation?: Vec3; rotation?: [number, number, number, number]; scale?: Vec3; matrix?: number[] }[]
  scenes: { nodes: number[] }[]
  meshes: { primitives: { attributes: { POSITION: number }; indices: number; mode?: number }[] }[]
  accessors: { count: number; min?: Vec3; max?: Vec3 }[]
}

function readGlb(name: string): Gltf {
  const file = readFileSync(resolve(DIR, `${name}.glb`))
  expect(file.toString('ascii', 0, 4)).toBe('glTF')
  return JSON.parse(file.toString('utf8', 20, 20 + file.readUInt32LE(12))) as Gltf
}

/** glTF metres, +Y up → board millimetres, +Z up. */
const toBoard = (v: Vector3): Vec3 => [v.x * 1000, -v.z * 1000, v.y * 1000]

function worldNodes(gltf: Gltf) {
  const out: { name: string; mesh?: number; children: number; matrix: Matrix4 }[] = []
  const visit = (index: number, parent: Matrix4) => {
    const node = gltf.nodes[index]!
    const local = node.matrix
      ? new Matrix4().fromArray(node.matrix)
      : new Matrix4().compose(new Vector3(...(node.translation ?? [0, 0, 0])), new Quaternion(...(node.rotation ?? [0, 0, 0, 1])), new Vector3(...(node.scale ?? [1, 1, 1])))
    const matrix = parent.clone().multiply(local)
    out.push({ name: node.name, mesh: node.mesh, children: node.children?.length ?? 0, matrix })
    node.children?.forEach((child) => visit(child, matrix))
  }
  gltf.scenes[0]!.nodes.forEach((n) => visit(n, new Matrix4()))
  return out
}

function meshBounds(gltf: Gltf, mesh: number, matrix: Matrix4): Bounds {
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const primitive of gltf.meshes[mesh]!.primitives) {
    const a = gltf.accessors[primitive.attributes.POSITION]!
    for (const corner of [a.min!, a.max!]) {
      toBoard(new Vector3(...corner).applyMatrix4(matrix)).forEach((value, i) => {
        min[i] = Math.min(min[i]!, value)
        max[i] = Math.max(max[i]!, value)
      })
    }
  }
  return { min, max }
}

const within = (p: Vec3, b: Bounds, tolerance: number) => p.every((v, i) => v >= b.min[i]! - tolerance && v <= b.max[i]! + tolerance)

describe.each(Object.entries(BOARDS))('%s', (name, contactCount) => {
  const board = JSON.parse(readFileSync(resolve(DATA, `${name}.json`), 'utf8')) as Board
  const gltf = readGlb(name)
  const nodes = worldNodes(gltf)
  const markers = nodes.filter((n) => n.mesh === undefined && n.children === 0)
  const connectors = new Map(board.connectors.map((c) => [c.id, c]))

  it('has unique contact and connector names', () => {
    expect(board.contacts).toHaveLength(contactCount)
    expect(new Set(board.contacts.map((c) => c.id)).size).toBe(contactCount)
    expect(connectors.size).toBe(board.connectors.length)
    const numbered = board.contacts.filter((c) => c.number !== null).map((c) => `${c.connector}/${c.number}`)
    expect(new Set(numbered).size).toBe(numbered.length)
  })

  it('has exactly one marker per contact, at the same position', () => {
    expect(markers.map((m) => m.name).sort()).toEqual(board.contacts.map((c) => c.id).sort())
    for (const contact of board.contacts) {
      const marker = markers.find((m) => m.name === contact.id)!
      const at = toBoard(new Vector3().setFromMatrixPosition(marker.matrix))
      const distance = Math.hypot(...at.map((v, i) => v - contact.position[i]!))
      expect(distance, contact.id).toBeLessThanOrEqual(MARKER_TOLERANCE_MM)
    }
  })

  it('keeps every contact inside its connector and the board bounds', () => {
    for (const contact of board.contacts) {
      expect(connectors.has(contact.connector), contact.id).toBe(true)
      expect(within(contact.position, connectors.get(contact.connector)!.bounds, MARKER_TOLERANCE_MM), contact.id).toBe(true)
      expect(within(contact.position, board.bounds, MARKER_TOLERANCE_MM), contact.id).toBe(true)
    }
  })

  it('draws every connector at its stated bounds, and nothing outside the board bounds', () => {
    const meshes = nodes.filter((n) => n.mesh !== undefined)
    for (const connector of board.connectors) {
      const drawn = meshes.filter((n) => n.name === `connector:${connector.id}`)
      expect(drawn, connector.id).toHaveLength(1)
      const box = meshBounds(gltf, drawn[0]!.mesh!, drawn[0]!.matrix)
      for (const end of ['min', 'max'] as const) {
        box[end].forEach((v, i) => expect(Math.abs(v - connector.bounds[end][i]!), `${connector.id} ${end} ${'xyz'[i]}`).toBeLessThanOrEqual(BOUNDS_TOLERANCE_MM))
      }
    }
    for (const node of meshes) {
      const box = meshBounds(gltf, node.mesh!, node.matrix)
      expect(within(box.min, board.bounds, BOUNDS_TOLERANCE_MM) && within(box.max, board.bounds, BOUNDS_TOLERANCE_MM), node.name).toBe(true)
    }
  })

  it('gives a source for every value, or says it is not verified', () => {
    const known = (key: string | null) => key === null || key in board.sources
    for (const source of Object.values(board.sources)) {
      expect(source.url).toMatch(/^https:\/\//)
      expect(source.licence).toBeTruthy()
    }
    expect(known(board.size.source)).toBe(true)
    for (const connector of board.connectors) {
      expect(Object.values(connector.sources).every(known), connector.id).toBe(true)
      if (connector.sources.height === null) expect(connector.notVerified, connector.id).toContain('height')
    }
    for (const contact of board.contacts) {
      expect(Object.values(contact.sources).every(known), contact.id).toBe(true)
      for (const field of SOURCED) if (contact.sources[field] === null) expect(contact.notVerified, `${contact.id} ${field}`).toContain(field)
      if (contact.printedLabel !== null) expect(contact.sources.label, contact.id).toBeTruthy()
      if (contact.voltage !== null && contact.sources.voltage === null) expect(contact.notVerified, contact.id).toContain('voltage')
      if (contact.direction !== 'none' && contact.sources.direction === null) expect(contact.notVerified, contact.id).toContain('direction')
      if (contact.functions.length > 0) expect(contact.sources.functions, contact.id).toBeTruthy()
    }
  })

  it('states the support of each flight stack with a source', () => {
    expect(Object.keys(board.flightStacks)).toEqual(STACKS)
    for (const stack of Object.values(board.flightStacks)) {
      expect(STATUSES).toContain(stack.status)
      expect(stack.source in board.sources).toBe(true)
    }
  })

  it('stays light', () => {
    expect(statSync(resolve(DIR, `${name}.glb`)).size).toBeLessThan(MAX_BYTES)
    const triangles = nodes.filter((n) => n.mesh !== undefined).flatMap((n) => gltf.meshes[n.mesh!]!.primitives).reduce((sum, p) => sum + gltf.accessors[p.indices]!.count / 3, 0)
    expect(triangles).toBeLessThan(MAX_TRIANGLES)
  })
})
