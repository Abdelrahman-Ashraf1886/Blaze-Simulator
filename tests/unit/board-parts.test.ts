import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { quadChannels } from '../../electron/ipc/firmware'

/** Markers must sit within this distance of the JSON position. */
const MARKER_TOLERANCE_MM = 0.01
/** Drawn connectors must match their stated bounds within this distance. */
const BOUNDS_TOLERANCE_MM = 0.05
/** A seated plug contact must line up with its socket contact within this distance. */
const MATING_TOLERANCE_MM = 0.05
const MAX_BYTES = 2_000_000
const MAX_TRIANGLES = 50_000

const DIR = resolve(import.meta.dirname, '../../src/three/boards')
/** The three measured boards keep their pin data in src/domain/boards. */
const MASTER = resolve(import.meta.dirname, '../../src/domain/boards')
const dataPath = (file: string) => [resolve(MASTER, file), resolve(DIR, file)].find(existsSync) ?? resolve(DIR, file)
const PARTS = { 'holybro-m10-gps': 10, 'holybro-tekko32-f4-45a': 8, 'tmotor-mn3110-kv470': 3, 'frsky-x4r-sb': 16, 'holybro-pm02-v3': 10, 'holybro-pdb-60a': 14, 'tattu-5200-4s-35c': 7, 'holybro-sik-v3-100mw': 8 }

type Vec3 = [number, number, number]
interface Bounds {
  min: Vec3
  max: Vec3
}
interface Contact {
  id: string
  connector: string
  number: number | null
  printedLabel: string | null
  signal: string
  position: Vec3
  voltage: string | null
  direction: string | null
  functions: string[]
  sources: Record<string, string | null>
  notVerified: string[]
}
interface Connector {
  id: string
  type: string
  gender?: 'male' | 'female'
  bounds: Bounds
  sources: Record<string, string | null>
  notVerified: string[]
}
interface Model {
  bounds: Bounds
  size: { mm: Vec3; source: string }
  sources: Record<string, { url: string; licence: string }>
  connectors: Connector[]
  contacts: Contact[]
}
interface Gltf {
  nodes: { name: string; mesh?: number; children?: number[]; translation?: Vec3; rotation?: [number, number, number, number]; scale?: Vec3 }[]
  scenes: { nodes: number[] }[]
  meshes: { primitives: { attributes: { POSITION: number }; indices: number }[] }[]
  accessors: { count: number; min?: Vec3; max?: Vec3 }[]
}
interface End {
  part: string
  connector: string
}
interface Connection {
  id: string
  kind: 'plug' | 'cable' | 'wires'
  from: End
  to: End
  contacts: { from: string; to: string }[]
  interchangeable?: boolean
  connectorsDiffer?: string
  seatedPose?: { rotation: [Vec3, Vec3, Vec3]; translation: Vec3 }
  sources: string[]
}
interface Example {
  parts: { id: string; model: string; output?: string; direction?: [number, number]; spin?: string }[]
  connections: Connection[]
  warnings: { sources: string[] }[]
  sources: Record<string, { url: string; licence: string }>
}

const read = <T,>(file: string) => JSON.parse(readFileSync(dataPath(file), 'utf8')) as T
const within = (p: Vec3, b: Bounds, tolerance: number) => p.every((v, i) => v >= b.min[i]! - tolerance && v <= b.max[i]! + tolerance)
/** glTF metres, +Y up → JSON millimetres, +Z up. */
const toPart = (v: Vector3): Vec3 => [v.x * 1000, -v.z * 1000, v.y * 1000]

function readGlb(name: string) {
  const file = readFileSync(resolve(DIR, `${name}.glb`))
  const gltf = JSON.parse(file.toString('utf8', 20, 20 + file.readUInt32LE(12))) as Gltf
  const nodes: { name: string; mesh?: number; children: number; matrix: Matrix4 }[] = []
  const visit = (index: number, parent: Matrix4) => {
    const node = gltf.nodes[index]!
    const local = new Matrix4().compose(new Vector3(...(node.translation ?? [0, 0, 0])), new Quaternion(...(node.rotation ?? [0, 0, 0, 1])), new Vector3(...(node.scale ?? [1, 1, 1])))
    const matrix = parent.clone().multiply(local)
    nodes.push({ name: node.name, mesh: node.mesh, children: node.children?.length ?? 0, matrix })
    node.children?.forEach((child) => visit(child, matrix))
  }
  gltf.scenes[0]!.nodes.forEach((n) => visit(n, new Matrix4()))
  return { gltf, nodes }
}

function meshBounds(gltf: Gltf, mesh: number, matrix: Matrix4): Bounds {
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const primitive of gltf.meshes[mesh]!.primitives) {
    const a = gltf.accessors[primitive.attributes.POSITION]!
    for (const corner of [a.min!, a.max!]) {
      toPart(new Vector3(...corner).applyMatrix4(matrix)).forEach((value, i) => {
        min[i] = Math.min(min[i]!, value)
        max[i] = Math.max(max[i]!, value)
      })
    }
  }
  return { min, max }
}

describe.each(Object.entries(PARTS))('%s', (name, contactCount) => {
  const model = read<Model>(`${name}.json`)
  const { gltf, nodes } = readGlb(name)
  const meshes = nodes.filter((n) => n.mesh !== undefined)
  const connectors = new Map(model.connectors.map((c) => [c.id, c]))

  it('has one marker per contact, at the same position, inside its connector', () => {
    expect(model.contacts).toHaveLength(contactCount)
    expect(new Set(model.contacts.map((c) => c.id)).size).toBe(contactCount)
    const markers = nodes.filter((n) => n.mesh === undefined && n.children === 0)
    expect(markers.map((m) => m.name).sort()).toEqual(model.contacts.map((c) => c.id).sort())
    for (const contact of model.contacts) {
      expect(contact.id).toMatch(/^[A-Z0-9_]+$/)
      const at = toPart(new Vector3().setFromMatrixPosition(markers.find((m) => m.name === contact.id)!.matrix))
      expect(Math.hypot(...at.map((v, i) => v - contact.position[i]!)), contact.id).toBeLessThanOrEqual(MARKER_TOLERANCE_MM)
      expect(within(contact.position, connectors.get(contact.connector)!.bounds, MARKER_TOLERANCE_MM), contact.id).toBe(true)
    }
  })

  it('draws connectors at their stated bounds, and nothing outside the model bounds', () => {
    for (const connector of model.connectors) {
      const drawn = meshes.filter((n) => n.name === `connector:${connector.id}`)
      expect(drawn, connector.id).toHaveLength(1)
      const box = meshBounds(gltf, drawn[0]!.mesh!, drawn[0]!.matrix)
      for (const end of ['min', 'max'] as const) {
        box[end].forEach((v, i) => expect(Math.abs(v - connector.bounds[end][i]!), `${connector.id} ${end} ${'xyz'[i]}`).toBeLessThanOrEqual(BOUNDS_TOLERANCE_MM))
      }
    }
    for (const node of meshes) {
      const box = meshBounds(gltf, node.mesh!, node.matrix)
      expect(within(box.min, model.bounds, BOUNDS_TOLERANCE_MM) && within(box.max, model.bounds, BOUNDS_TOLERANCE_MM), `${node.name} ${JSON.stringify(box)}`).toBe(true)
    }
  })

  it('gives a source for every value, or says it is not verified', () => {
    const known = (key: string | null) => key === null || key in model.sources
    for (const source of Object.values(model.sources)) {
      expect(source.url).toMatch(/^https:\/\//)
      expect(source.licence).toBeTruthy()
    }
    expect(model.size.source in model.sources).toBe(true)
    for (const connector of model.connectors) {
      expect(Object.values(connector.sources).every(known), connector.id).toBe(true)
      for (const [field, key] of Object.entries(connector.sources)) if (key === null) expect(connector.notVerified, `${connector.id} ${field}`).toContain(field)
    }
    for (const contact of model.contacts) {
      expect(Object.values(contact.sources).every(known), contact.id).toBe(true)
      for (const field of ['number', 'signal', 'positionXY', 'height']) if (contact.sources[field] === null) expect(contact.notVerified, `${contact.id} ${field}`).toContain(field)
      if (contact.printedLabel !== null) expect(contact.sources.label, contact.id).toBeTruthy()
      if (contact.voltage === null ? contact.direction !== 'none' : contact.sources.voltage === null && contact.direction !== 'ground') expect(contact.notVerified, contact.id).toContain('voltage')
      if (!['none', 'ground'].includes(contact.direction!) && contact.sources.direction === null) expect(contact.notVerified, contact.id).toContain('direction')
    }
  })

  it('stays light', () => {
    expect(statSync(resolve(DIR, `${name}.glb`)).size).toBeLessThan(MAX_BYTES)
    const triangles = meshes.flatMap((n) => gltf.meshes[n.mesh!]!.primitives).reduce((sum, p) => sum + gltf.accessors[p.indices]!.count / 3, 0)
    expect(triangles).toBeLessThan(MAX_TRIANGLES)
  })
})

describe('example-pixhawk-quad connections', () => {
  const example = read<Example>('example-pixhawk-quad.connections.json')
  const models = new Map([...new Set(example.parts.map((p) => p.model))].map((name) => [name, read<Model>(`${name}.json`)]))
  const modelOf = (part: string) => models.get(example.parts.find((p) => p.id === part)!.model)!
  const connectorOf = (end: End) => modelOf(end.part).connectors.find((c) => c.id === end.connector)!
  const contactOf = (end: End, id: string) => modelOf(end.part).contacts.find((c) => c.id === id && c.connector === end.connector)

  it('connects only contacts that exist', () => {
    expect(new Set(example.parts.map((p) => p.id)).size).toBe(example.parts.length)
    expect(new Set(example.connections.map((c) => c.id)).size).toBe(example.connections.length)
    for (const c of example.connections) {
      expect(connectorOf(c.from), c.id).toBeDefined()
      expect(connectorOf(c.to), c.id).toBeDefined()
      expect(c.sources.length, c.id).toBeGreaterThan(0)
      for (const pair of c.contacts) {
        expect(contactOf(c.from, pair.from), `${c.id} ${pair.from}`).toBeDefined()
        expect(contactOf(c.to, pair.to), `${c.id} ${pair.to}`).toBeDefined()
      }
    }
    for (const used of [...example.connections, ...example.warnings]) for (const key of used.sources) expect(key in example.sources, key).toBe(true)
  })

  it('uses each contact once, except the shared ESC ground', () => {
    const used = example.connections.flatMap((c) => c.contacts.flatMap((p) => [`${c.from.part}/${p.from}`, `${c.to.part}/${p.to}`]))
    const repeated = used.filter((id, i) => used.indexOf(id) !== i)
    expect([...new Set(repeated)]).toEqual(['fc/MAIN_GND'])
  })

  it('leaves out no part, and says why any contact in use elsewhere is free', () => {
    const joined = new Set(example.connections.flatMap((c) => [c.from.part, c.to.part]))
    expect(example.parts.filter((p) => !joined.has(p.id))).toEqual([])
    const main = new Set(example.connections.flatMap((c) => c.contacts.flatMap((p) => [p.from, p.to])))
    expect(main.has('MAIN_SERVO_VDD'), 'the servo rail stays empty').toBe(false)
  })

  it('feeds every ESC from the battery, and the flight controller only through POWER1', () => {
    const start = example.connections.filter((c) => c.from.part === 'battery')
    expect(start.map((c) => c.to.part)).toEqual(['power'])
    const reached = new Set(['battery'])
    for (let grew = true; grew; ) {
      grew = false
      for (const c of example.connections) {
        const carriesBattery = c.contacts.some((p) => /BATT_POS|OUT\d?_POS|IN_POS/.test(p.from))
        if (carriesBattery && reached.has(c.from.part) && !reached.has(c.to.part)) {
          reached.add(c.to.part)
          grew = true
        }
      }
    }
    expect([...reached].sort()).toEqual(['battery', 'esc1', 'esc2', 'esc3', 'esc4', 'pdb', 'power'])
    const supply = example.connections.filter((c) => c.from.part === 'power' && c.to.part === 'fc')
    expect(supply.map((c) => c.to.connector)).toEqual(['POWER1'])
  })

  it('joins outputs to inputs, supplies to supplies and grounds to grounds', () => {
    const ALLOWED: Record<string, string[]> = {
      output: ['input'], input: ['output'], 'input/output': ['input/output'], 'power output': ['power input'], 'power input': ['power output'], ground: ['ground'],
    }
    for (const c of example.connections) {
      for (const pair of c.contacts) {
        const from = contactOf(c.from, pair.from)!
        const to = contactOf(c.to, pair.to)!
        if ([from.direction, to.direction].includes('none')) continue
        // Not stated by a maker: the data must say so.
        if (from.direction === null || to.direction === null) {
          expect([...from.notVerified, ...to.notVerified], pair.from).toContain('direction')
          continue
        }
        // An I2C clock line is listed as input on the sensor and input/output on the controller.
        if (from.signal === 'SCL' && to.signal.startsWith('SCL')) continue
        expect(ALLOWED[from.direction!], `${c.id} ${pair.from} to ${pair.to}`).toContain(to.direction)
      }
    }
  })

  it('plugs together only connectors of the same type and contact count, and they line up', () => {
    const family = (end: End) => connectorOf(end).type.split(',').slice(0, 2).join(',')
    const plugs = example.connections.filter((c) => c.kind !== 'wires')
    expect(plugs.map((c) => c.id)).toEqual(['gps-to-fc', 'battery-to-power', 'power-to-pdb', 'power-to-fc', 'radio-to-fc'])
    for (const c of example.connections.filter((k) => k.kind === 'wires' && /^XT/.test(connectorOf(k.from).type))) {
      expect(c.connectorsDiffer, `${c.id}: say that these do not plug together`).toBeTruthy()
    }
    for (const c of plugs) {
      expect(family(c.from), c.id).toBe(family(c.to))
      const count = (end: End) => modelOf(end.part).contacts.filter((k) => k.connector === end.connector).length
      expect(count(c.from), c.id).toBe(count(c.to))
      expect(c.contacts, c.id).toHaveLength(count(c.from))
      const genders = [connectorOf(c.from).gender, connectorOf(c.to).gender].filter(Boolean)
      if (genders.length) expect(genders.sort(), c.id).toEqual(['female', 'male'])
      if (!genders.length) for (const pair of c.contacts) expect(contactOf(c.from, pair.from)!.number, `${c.id} ${pair.from}`).toBe(contactOf(c.to, pair.to)!.number)
      if (!c.seatedPose) continue
      const { rotation: [x, y, z], translation } = c.seatedPose
      expect(new Matrix4().set(...x, 0, ...y, 0, ...z, 0, 0, 0, 0, 1).determinant(), 'a real turn, not a mirror image').toBeCloseTo(1)
      for (const pair of c.contacts) {
        const from = contactOf(c.from, pair.from)!
        const to = contactOf(c.to, pair.to)!
        const seated = [x, y, z].map((row, i) => row.reduce((sum, v, k) => sum + v * from.position[k]!, translation[i]!))
        expect(Math.hypot(seated[0]! - to.position[0], seated[1]! - to.position[1]), pair.from).toBeLessThanOrEqual(MATING_TOLERANCE_MM)
        expect(seated[2]!, 'mating face is inside the socket').toBeLessThan(to.position[2])
        expect(seated[2]!).toBeGreaterThan(connectorOf(c.to).bounds.min[2])
      }
    }
  })

  it('puts MAIN 1 to 4 on the quad X corners used by PX4, ArduCopter and the app', () => {
    const motors = example.parts.filter((p) => p.output)
    // [forward, left] signs: front right, rear left, front left, rear right.
    expect(motors.map((m) => [m.output, m.direction, m.spin])).toEqual([
      ['MAIN_1', [1, -1], 'ccw'], ['MAIN_2', [-1, 1], 'ccw'], ['MAIN_3', [1, 1], 'cw'], ['MAIN_4', [-1, -1], 'cw'],
    ])
    expect(quadChannels(motors.map((m) => ({ position: m.direction!, spin: m.spin! })))).toEqual([1, 2, 3, 4])
    // Follow the wires from each motor back to the flight controller.
    for (const motor of motors) {
      const phases = example.connections.find((c) => c.to.part === motor.id)!
      expect(phases.interchangeable, motor.id).toBe(true)
      expect(phases.contacts).toHaveLength(3)
      const signal = example.connections.find((c) => c.to.part === phases.from.part && c.to.connector === 'SIGNAL')!
      expect(signal.contacts).toEqual([{ from: motor.output, to: 'PWM' }, { from: 'MAIN_GND', to: 'GND' }])
    }
  })
})
