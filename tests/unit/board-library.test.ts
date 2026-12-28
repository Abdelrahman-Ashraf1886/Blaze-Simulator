import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

/** Checks every generated part in src/three/boards/library, and the list that maps library parts to models. */
const MARKER_TOLERANCE_MM = 0.01
const BOUNDS_TOLERANCE_MM = 0.05
const SIZE_TOLERANCE_MM = 0.3
const LEGACY_MAX_BYTES = 300_000
const PIXHAWK_MAX_BYTES = 2_000_000
const MAX_TRIANGLES = 50_000

const DIR = resolve(import.meta.dirname, '../../src/three/boards')
/** The three measured boards keep their pin data in src/domain/boards. */
const MASTER = resolve(import.meta.dirname, '../../src/domain/boards')
const dataPath = (file: string) => [resolve(MASTER, file), resolve(DIR, file)].find(existsSync) ?? resolve(DIR, file)

type Vec3 = [number, number, number]
type Sources = Record<string, string | null>
interface Bounds {
  min: Vec3
  max: Vec3
}
interface Model {
  id: string
  kind?: string
  generator?: string
  facts?: Record<string, { value: unknown; source: string }>
  rotation?: { drawn: string; viewedFrom: string; opposite: string }
  optics?: { centresMm: Vec3[]; stereoPair: number[] }
  wiringWarning?: string
  modelBasis?: { reason: string; drawingHeightMm?: number; heightBasis?: string }
  drawing?: {
    views: Record<string, unknown>
    shapes: {
      plate?: number[]
      labels?: [string, number, number, number, number?][]
      node?: string
      prop?: { diameter: number; pitch: number; hub: { bore: number | null } }
    }[]
  }
  mountingHoles?: { position: number[]; diameter: number | null }[]
  bounds: Bounds
  size: { mm: (number | null)[]; source: string; notVerified?: string[] }
  sources: Record<string, { url: string; licence: string; read?: string }>
  connectors: { id: string; name?: string; type: string; pitch: number | null; positionBasis?: string; bounds: Bounds; sources: Sources; notVerified: string[]; colour?: string; wireDirection?: Vec3 | null }[]
  contacts: { id: string; connector: string; number: number | null; signal: string | null; positionBasis?: string; printedLabel: string | null; position: Vec3; voltage: string | null; direction: string | null; sources: Sources; notVerified: string[] }[]
  notVerified: string[]
}
interface Gltf {
  nodes: { name: string; mesh?: number; children?: number[]; translation?: Vec3; rotation?: [number, number, number, number]; scale?: Vec3 }[]
  scenes: { nodes: number[] }[]
  meshes: { primitives: { attributes: { POSITION: number }; indices: number }[] }[]
  accessors: { count: number; min?: Vec3; max?: Vec3 }[]
}

const read = <T,>(file: string) => JSON.parse(readFileSync(dataPath(file), 'utf8')) as T
/** glTF metres, +Y up → JSON millimetres, +Z up. */
const toPart = (v: Vector3): Vec3 => [v.x * 1000, -v.z * 1000, v.y * 1000]
const outside = (inner: Bounds, outer: Bounds) => Math.max(...inner.min.map((v, i) => outer.min[i]! - v), ...inner.max.map((v, i) => v - outer.max[i]!))

function readGlb(name: string) {
  const file = readFileSync(resolve(DIR, `${name}.glb`))
  const gltf = JSON.parse(file.toString('utf8', 20, 20 + file.readUInt32LE(12))) as Gltf
  const markers = new Map<string, Vec3>()
  const meshes: { name: string; box: Bounds }[] = []
  let triangles = 0
  const visit = (index: number, parent: Matrix4) => {
    const node = gltf.nodes[index]!
    const matrix = parent.clone().multiply(new Matrix4().compose(new Vector3(...(node.translation ?? [0, 0, 0])), new Quaternion(...(node.rotation ?? [0, 0, 0, 1])), new Vector3(...(node.scale ?? [1, 1, 1]))))
    if (node.mesh !== undefined) {
      const primitives = gltf.meshes[node.mesh]!.primitives
      triangles += primitives.reduce((sum, primitive) => sum + gltf.accessors[primitive.indices]!.count / 3, 0)
      const corners = primitives.flatMap((p) => [gltf.accessors[p.attributes.POSITION]!.min!, gltf.accessors[p.attributes.POSITION]!.max!]).map((c) => toPart(new Vector3(...c).applyMatrix4(matrix)))
      const pick = (f: (...v: number[]) => number) => [0, 1, 2].map((i) => f(...corners.map((c) => c[i]!))) as Vec3
      meshes.push({ name: node.name, box: { min: pick(Math.min), max: pick(Math.max) } })
    } else if (!node.children?.length) {
      expect(markers.has(node.name), node.name).toBe(false)
      markers.set(node.name, toPart(new Vector3().setFromMatrixPosition(matrix)))
    }
    node.children?.forEach((child) => visit(child, matrix))
  }
  gltf.scenes[0]!.nodes.forEach((n) => visit(n, new Matrix4()))
  return { markers, meshes, triangles }
}

const libraryNames = readdirSync(resolve(DIR, 'library')).filter((f) => f.endsWith('.json')).map((f) => `library/${f.slice(0, -5)}`)
const omitted = 'library/holybro-pixhawk-6x-rt'
const names = libraryNames.filter((name) => name !== omitted)
const pixhawkNames = libraryNames.filter((name) => name.startsWith('library/holybro-pixhawk-'))

describe.each(names)('%s', (name) => {
  const model = read<Model>(`${name}.json`)
  const { markers, meshes, triangles } = readGlb(name)

  it('has one marker per contact, in place, inside its connector', () => {
    expect([...markers.keys()].sort()).toEqual(model.contacts.map((c) => c.id).sort())
    for (const c of model.contacts) {
      expect(c.id).toMatch(/^[A-Z0-9_]+$/)
      expect(Math.hypot(...markers.get(c.id)!.map((v, i) => v - c.position[i]!)), c.id).toBeLessThanOrEqual(MARKER_TOLERANCE_MM)
      const connector = model.connectors.find((k) => k.id === c.connector)!
      expect(outside({ min: c.position, max: c.position }, connector.bounds), c.id).toBeLessThanOrEqual(MARKER_TOLERANCE_MM)
    }
  })

  it('draws every connector at its bounds, and nothing outside the model', () => {
    for (const connector of model.connectors) {
      const drawn = meshes.filter((m) => m.name === `connector:${connector.id}`)
      expect(drawn, connector.id).toHaveLength(1)
      expect(Math.max(outside(drawn[0]!.box, connector.bounds), outside(connector.bounds, drawn[0]!.box)), connector.id).toBeLessThanOrEqual(BOUNDS_TOLERANCE_MM)
    }
    for (const mesh of meshes) expect(outside(mesh.box, model.bounds), mesh.name).toBeLessThanOrEqual(BOUNDS_TOLERANCE_MM)
  })

  it('has the stated size', () => {
    const drawn = [0, 1, 2].map((i) => model.bounds.max[i]! - model.bounds.min[i]!)
    // Wires and plugs may reach past the stated body, so the model is never smaller than it.
    model.size.mm.forEach((v, i) => {
      if (v !== null) expect(drawn[i]!, 'xyz'[i]).toBeGreaterThanOrEqual(v - SIZE_TOLERANCE_MM)
    })
    if (model.size.mm.includes(null)) expect(model.size.notVerified?.length).toBeGreaterThan(0)
  })

  it('gives a source for every value, or says it is not verified', () => {
    for (const s of Object.values(model.sources)) {
      expect(s.url).toMatch(/^https:\/\//)
      expect(s.licence).toBeTruthy()
    }
    expect(model.size.source in model.sources).toBe(true)
    for (const item of [...model.connectors, ...model.contacts]) {
      for (const [field, key] of Object.entries(item.sources)) {
        if (key !== null) expect(key in model.sources, `${item.id} ${field}`).toBe(true)
        else if (['position', 'type', 'number', 'signal', 'positionXY', 'height'].includes(field)) expect(item.notVerified, `${item.id} ${field}`).toContain(field)
      }
    }
    for (const c of model.contacts) {
      if (c.printedLabel !== null) expect(c.sources.label, c.id).toBeTruthy()
      if (c.voltage === null ? c.direction !== 'none' : c.sources.voltage === null && c.direction !== 'ground') expect(c.notVerified, c.id).toContain('voltage')
    }
  })

  it('stays light', () => {
    expect(statSync(resolve(DIR, `${name}.glb`)).size).toBeLessThan(pixhawkNames.includes(name) ? PIXHAWK_MAX_BYTES : LEGACY_MAX_BYTES)
    expect(triangles).toBeLessThan(MAX_TRIANGLES)
  })
})

interface Research {
  id: string
  componentIds: string[]
  size: Model['size']
  connectors: Pick<Model['connectors'][number], 'id' | 'type' | 'pitch' | 'wireDirection'>[]
  contacts: (Omit<Model['contacts'][number], 'position'> & { position: (number | null)[] | null })[]
}

const researchIndex = read<{ components: {
  id: string
  file: string | null
  carrierBoards?: string[]
}[] }>('research/index.json')
const researchManifest = read<{ parts: Entry[]; carrierBoards: Entry[] }>('library-parts.json')
const reusedResearchModels = new Map([
  ['holybro-pm02-v3.json', 'holybro-pm02-v3'],
  ['holybro-pdb-60a.json', 'holybro-pdb-60a'],
  ['holybro-sik-radio-v3-100mw.json', 'holybro-sik-v3-100mw'],
])

const researchFiles = [...new Set(researchIndex.components.flatMap(({ file, carrierBoards }) =>
  [...(file ? [file] : []), ...(carrierBoards ?? [])]))]
const remainingResearchFiles = researchFiles.filter((f) => !f.startsWith('holybro-pixhawk-') && !reusedResearchModels.has(f))

describe.each(remainingResearchFiles)('local research %s', (file) => {
  const research = read<Research>(`research/${file}`)
  const path = `library/${research.id}`
  const model = read<Model>(`${path}.json`)
  const contactTable = (pins: Research['contacts']) => pins.map(({ id, connector, number, signal, printedLabel, voltage, direction }) =>
    ({ id, connector, number, signal, printedLabel, voltage, direction }))
  const connectorTable = (connectors: Research['connectors']) => connectors.map(({ id, type, pitch }) => ({ id, type, pitch }))

  it('preserves research dimensions, electrical tables and measured contact axes', () => {
    expect(model.size).toEqual(research.size)
    expect(connectorTable(model.connectors)).toEqual(connectorTable(research.connectors))
    expect(contactTable(model.contacts)).toEqual(contactTable(research.contacts))
    for (const [i, connector] of research.connectors.entries()) {
      if (connector.wireDirection) expect(model.connectors[i]!.wireDirection, connector.id).toEqual(connector.wireDirection)
    }
    for (const [i, pin] of research.contacts.entries()) {
      const contact = model.contacts[i]!
      for (const field of pin.notVerified) expect(contact.notVerified, pin.id).toContain(field)
      pin.position?.forEach((value, axis) => {
        if (value !== null) expect(contact.position[axis], pin.id).toBe(value)
      })
      if (!pin.position || pin.position.includes(null) || pin.notVerified.some((field) => /contact 1|contact order|^position$/.test(field))) {
        expect(contact.notVerified, pin.id).toContain('position')
        expect(contact.sources.position, pin.id).toBeNull()
        expect(contact.positionBasis, pin.id).toContain('Drawing aid')
        expect(model.connectors.find((c) => c.id === pin.connector)?.colour, pin.id).toBe('yellow')
        expect(model.wiringWarning).toContain('real hardware')
      }
    }
    if (research.size.mm[2] === null) {
      expect(model.modelBasis?.drawingHeightMm).toBeGreaterThan(0)
      expect(model.modelBasis?.heightBasis).toContain('Drawing aid')
    }
  })

  it('registers all variants, the evidence counts and every rendered view', () => {
    const entries = research.componentIds.length
      ? research.componentIds.map((id) => researchManifest.parts.find((part) => part.id === id))
      : [researchManifest.carrierBoards.find((part) => part.id === research.id)]
    for (const entry of entries) {
      expect(entry?.model).toBe(path)
      expect(entry?.sizeMm).toEqual(research.size.mm)
      expect(entry?.sizeSource).toBe(model.sources[model.size.source]!.url)
      expect(entry?.contacts).toBe(model.contacts.length)
      expect(entry?.connectors).toBe(model.connectors.length)
      expect(entry?.unverifiedContactPositions).toBe(model.contacts.filter((pin) => pin.notVerified.includes('position')).length)
    }
    const views = Object.keys(model.drawing!.views)
    expect(views).toContain('angle')
    for (const view of views) {
      const picture = readFileSync(resolve(DIR, `pictures/${path}-${view}.jpg`))
      expect(picture.subarray(0, 3).toString('hex')).toBe('ffd8ff')
    }
  })
})

describe('existing and omitted batch 2 models', () => {
  it('uses the finished PM02 V3, 60 A PDB and 100 mW radio', () => {
    for (const { id, file } of researchIndex.components) {
      const existing = file && reusedResearchModels.get(file)
      if (existing) expect(researchManifest.parts.find((entry) => entry.id === id)?.model).toBe(existing)
    }
  })

  it('explains the missing Pix32 v5 standard carrier contact table', () => {
    const entry = researchManifest.carrierBoards.find((part) => part.id === 'holybro-pix32-v5-baseboard')
    expect(entry?.model).toBeNull()
    expect(entry?.reason).toContain('contact table')
  })
})

interface Entry {
  id: string
  category?: string
  name?: string
  model: string | null
  reason?: string
  sizeMm?: (number | null)[]
  sizeSource?: string
  pinoutSources?: string[]
  connectors?: number
  contacts?: number
  unverifiedContactPositions?: number
  checkedSources?: { url: string; read: string }[]
  sharedBody?: { representative: string; url: string; read: string }
}

describe('library-parts.json', () => {
  const { parts, carrierBoards, models, partsWithModel } = read<{
    parts: Entry[]
    carrierBoards: Entry[]
    models: number
    partsWithModel: number
  }>('library-parts.json')
  const seed = JSON.parse(readFileSync(resolve(DIR, '../../../database/seed/components.v1.json'), 'utf8')) as { components: { id: string }[] }

  it('covers the whole component library, with a model or a reason for each part', () => {
    expect(parts.map((p) => p.id)).toEqual(seed.components.map((c) => c.id))
    for (const p of parts) {
      if (p.model === null) expect(p.reason, p.id).toBeTruthy()
      else for (const ext of ['json', 'glb']) expect(existsSync(dataPath(`${p.model}.${ext}`)), p.model).toBe(true)
    }
  })

  it('uses every generated model', () => {
    const used = new Set([...parts, ...carrierBoards].flatMap((p) => p.model === null ? [] : [p.model]))
    expect(models).toBe(used.size)
    expect(partsWithModel).toBe(parts.filter((part) => part.model !== null).length)
    expect(names.filter((n) => !used.has(n))).toEqual([])
  })
})

const catalogKinds = ['propeller', 'battery', 'camera']
const batchEntries = researchManifest.parts.filter(({ category }) => catalogKinds.includes(category ?? ''))
const batchModels = names.filter((name) => read<Model>(`${name}.json`).generator === 'catalog_library.py')

describe('propeller, battery and camera catalog coverage', () => {
  it('covers every catalog entry with a finished model or a dated size-research record', () => {
    expect(batchEntries.filter((part) => part.category === 'propeller' && part.model)).toHaveLength(15)
    expect(batchEntries.filter((part) => part.category === 'battery' && part.model)).toHaveLength(13)
    for (const entry of batchEntries) {
      if (entry.model === null) {
        expect(entry.category).toBe('camera')
        expect(entry.reason).toBeTruthy()
        expect(entry.checkedSources?.length).toBeGreaterThan(0)
        for (const source of entry.checkedSources ?? []) {
          expect(source.url).toMatch(/^https:\/\//)
          expect(source.read).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        }
      } else {
        expect(entry.model === 'tattu-5200-4s-35c' || batchModels.includes(entry.model), entry.name).toBe(true)
      }
      if (entry.sharedBody) {
        const base = batchEntries.find((part) => part.id === entry.sharedBody?.representative)
        expect(base?.id).not.toBe(entry.id)
        expect(base?.model).toBe(entry.model)
        expect(entry.sharedBody.url).toMatch(/^https:\/\//)
        expect(entry.sharedBody.read).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      }
    }
  })
})

describe.each(batchModels)('%s category details', (name) => {
  const doc = read<Model>(`${name}.json`)
  const facts = doc.facts!

  it('includes dated evidence, limitations and all rendered views', () => {
    expect(doc.modelBasis?.reason).toBeTruthy()
    expect(doc.notVerified.length).toBeGreaterThan(0)
    for (const fact of Object.values(facts)) expect(doc.sources[fact.source]?.read).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    for (const view of Object.keys(doc.drawing!.views)) {
      const picture = readFileSync(resolve(DIR, `pictures/${name}-${view}.jpg`))
      expect(picture.subarray(0, 3).toString('hex')).toBe('ffd8ff')
    }
    for (const contact of doc.contacts) {
      expect(contact.notVerified).toContain('position')
      expect(contact.sources.position).toBeNull()
      expect(doc.connectors.find((connector) => connector.id === contact.connector)?.colour).toBe('yellow')
      expect(doc.wiringWarning).toContain('real hardware')
    }
  })

  it('preserves category-specific sourced geometry and omits unsupported wiring', () => {
    if (doc.kind === 'propeller') {
      const shape = doc.drawing!.shapes.find((item) => item.prop)?.prop
      expect(shape?.diameter).toBe(facts.diameterMm?.value)
      expect(shape?.pitch).toBe(facts.pitchMm?.value)
      expect(shape?.hub.bore).toBe(facts.hubBoreMm?.value ?? null)
      const blades = readGlb(name).meshes.find((mesh) => mesh.name === 'propeller')
      expect(blades).toBeDefined()
      expect(blades!.box.max[0] - blades!.box.min[0]).toBeCloseTo(shape!.diameter, 2)
      expect(doc.rotation?.drawn).toMatch(/^C(C)?W$/)
      expect(doc.rotation?.viewedFrom).toContain('+Z')
      expect(doc.rotation?.opposite).toMatch(/opposite/i)
      expect(doc.connectors).toEqual([])
      expect(doc.contacts).toEqual([])
      if (facts.construction?.value === 'Folding') expect(doc.drawing!.shapes.some((item) => item.node === 'hinges')).toBe(true)
    } else if (doc.kind === 'battery') {
      expect(typeof facts.series?.value).toBe('number')
      const balance = doc.connectors.find((connector) => connector.id === 'BALANCE')
      expect(balance?.type).toBe(facts.balanceConnector?.value)
      expect(balance?.name).toBe(`${String(facts.series?.value)}S balance interface`)
      const main = doc.connectors.find((connector) => connector.id === 'MAIN')
      expect(main?.type).toBe(facts.connector?.value === 'No plug' ? 'Bare leads' : (facts.dischargeConnectorVariant ?? facts.connector)?.value)
      for (const contact of doc.contacts) if (contact.signal !== null) expect(contact.sources.signal).toBeTruthy()
    } else {
      expect(doc.kind).toBe('camera')
      expect(doc.optics?.centresMm).toHaveLength(facts.lensCount!.value as number)
      if (facts.baseline && doc.optics) {
        expect(doc.optics.stereoPair).toEqual([0, 1])
        const [a, b] = doc.optics.centresMm
        expect(Math.abs(b![0] - a![0])).toBeCloseTo(facts.baseline.value as number, 3)
      }
      for (const connector of doc.connectors.filter(({ type }) => /USB-C|Ethernet|CSI/.test(type))) {
        expect(doc.contacts.filter((pin) => pin.connector === connector.id)).toEqual([])
      }
      for (const contact of doc.contacts) expect(contact.sources.signal).toBeTruthy()
    }
  })
})


describe.each([
  '5x-6x-rev3', '6x-rev8', '6x-pro', '6x-rt', '6c-mini', '4',
  'baseboard-v1', 'baseboard-v2a', 'mini-baseboard', 'jetson-baseboard', 'rpi-cm4-5-baseboard',
])('Pixhawk research %s', (suffix) => {
  const id = `holybro-pixhawk-${suffix}`
  const research = read<{
    componentIds: string[]
    size: Model['size']
    connectors: { id: string; type: string; pitch: number | null }[]
    contacts: (Omit<Model['contacts'][number], 'position'> & { position: (number | null)[] | null })[]
  }>(`research/${id}.json`)
  const model = read<Model>(`library/${id}.json`)
  const manifest = read<{ parts: Entry[]; carrierBoards: Entry[] }>('library-parts.json')
  const entries = research.componentIds.length
    ? manifest.parts.filter((part) => research.componentIds.includes(part.id))
    : manifest.carrierBoards.filter((part) => part.id === id)

  it('preserves the research dimensions, connector types and numbered electrical tables', () => {
    expect(model.size).toEqual(research.size)
    const connectorData = ({ id, type, pitch }: typeof research.connectors[number]) => ({ id, type, pitch })
    const electrical = ({ id, connector, number, signal, printedLabel, voltage, direction }: Omit<Model['contacts'][number], 'position'>) =>
      ({ id, connector, number, signal, printedLabel, voltage, direction })
    expect(model.connectors.map(connectorData)).toEqual(research.connectors.map(connectorData))
    expect(model.contacts.map(electrical)).toEqual(research.contacts.map(electrical))
  })

  it('preserves measured axes and flags drawn coordinates and unresolved contact order', () => {
    for (const [i, pin] of research.contacts.entries()) {
      const contact = model.contacts[i]!
      pin.position?.forEach((coordinate, axis) => {
        if (coordinate !== null) expect(contact.position[axis], contact.id).toBe(coordinate)
      })
      const needsWarning = !pin.position || pin.position.includes(null) || pin.notVerified.some((field) => ['contact order along the socket', 'contact 1 side'].includes(field))
      expect(contact.positionBasis, contact.id).toBeTruthy()
      if (needsWarning) {
        expect(contact.notVerified, contact.id).toContain('position')
        expect(contact.sources.position, contact.id).toBeNull()
        expect(model.wiringWarning).toContain('real hardware')
      }
    }
    for (const connector of model.connectors.filter((item) => item.positionBasis?.startsWith('Drawing aid only'))) {
      for (const hole of model.mountingHoles ?? []) {
        if (hole.diameter === null) continue
        const distance = Math.hypot(...hole.position.slice(0, 2).map((value, axis) =>
          Math.max(connector.bounds.min[axis]! - value, value - connector.bounds.max[axis]!, 0)))
        expect(distance, connector.id).toBeGreaterThanOrEqual(hole.diameter / 2)
      }
    }
  })

  it('registers each model and its pictures or records why it was omitted', () => {
    expect(entries).toHaveLength(research.componentIds.length || 1)
    for (const entry of entries) {
      expect(entry.sizeMm).toEqual(model.size.mm)
      expect(entry.sizeSource).toBe(model.sources[model.size.source]!.url)
      expect(entry.pinoutSources).toEqual([...new Set(Object.values(model.sources).map((source) => source.url))].sort())
      expect(entry.contacts).toBe(model.contacts.length)
      expect(entry.connectors).toBe(model.connectors.length)
      expect(entry.unverifiedContactPositions).toBe(model.contacts.filter((pin) => pin.notVerified.includes('position')).length)
      if (suffix === '6x-rt') {
        expect(entry.model).toBeNull()
        expect(entry.reason).toMatch(/height is unverified/i)
        expect(model.size.notVerified).toContain('height')
        expect(existsSync(resolve(DIR, `library/${id}.glb`))).toBe(false)
      } else {
        expect(entry.model).toBe(`library/${id}`)
        for (const view of Object.keys(model.drawing!.views)) {
          const picture = readFileSync(resolve(DIR, `pictures/library/${id}-${view}.jpg`))
          expect(picture.subarray(0, 3).toString('hex')).toBe('ffd8ff')
        }
      }
    }
  })

  it('keeps case labels outside connector footprints', () => {
    for (const shape of model.drawing?.shapes ?? []) {
      if (!shape.plate) continue
      const top = shape.plate[5]!
      for (const [label, x, y, size, rotation] of shape.labels ?? []) {
        const length = label.length * size * 0.4
        const halfWidth = rotation ? size * 0.55 : length
        const halfHeight = rotation ? length : size * 0.55
        for (const { bounds: box } of model.connectors) {
          if (box.max[2] <= top) continue
          const clear = x + halfWidth <= box.min[0] || x - halfWidth >= box.max[0] ||
            y + halfHeight <= box.min[1] || y - halfHeight >= box.max[1]
          expect(clear, label).toBe(true)
        }
      }
    }
  })

  it('fits the documented exterior dimensions', () => {
    if (suffix === '6x-rt') return
    model.size.mm.forEach((size, axis) => {
      if (size !== null) expect(model.bounds.max[axis]! - model.bounds.min[axis]!).toBeCloseTo(size, 3)
    })
  })
})
