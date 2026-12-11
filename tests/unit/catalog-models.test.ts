import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Component } from '../../electron/ipc/component-fields'
import type { AssemblyPart } from '../../electron/ipc/contract'
import { inspectGltf, readGlb as readGltfGlb } from '../../electron/main/assets/gltf'
import { scenePositions } from '../../electron/main/assets/hull'
import { catalogPhysics, glbPieces, modelProblems, physicsHash, readGlb, type CatalogPhysicsInput } from '../../scripts/catalog-physics.mjs'
import { linkedShape } from '../../src/features/workshop/links'
import { CATALOG_MODELS, catalogModelFor, catalogScaleX } from '../../src/three/catalog'
import { materials } from '../../src/three/materials'
import { placePoint } from '../../src/three/model-units'
import { packGlb } from '../fixtures/gltf'

const root = join(import.meta.dirname, '../..')
const catalogDir = join(root, 'src/three/catalog')
const seed = (JSON.parse(readFileSync(join(root, 'database/seed/components.v1.json'), 'utf8')) as { components: Component[] }).components
const models = [...new Map(Object.values(CATALOG_MODELS).map((m) => [m.name, m])).values()]
const looksOnlyModels = models.filter((model) => model.looksOnly)
const MN3110_KV470 = 'ed8bd3e2-a6fa-555f-acae-018e66ef83fd'

function mutateGeneratorByte(glb: Uint8Array): Uint8Array {
  const copy = Uint8Array.from(glb)
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
  const jsonLen = view.getUint32(12, true)
  const jsonBuf = Buffer.from(copy.buffer, copy.byteOffset + 20, jsonLen)
  const keyIdx = jsonBuf.indexOf('"generator"')
  if (keyIdx < 0) throw new Error('GLB JSON has no asset.generator field')
  const colonIdx = jsonBuf.indexOf(0x3a, keyIdx + '"generator"'.length)
  const quoteIdx = jsonBuf.indexOf(0x22, colonIdx + 1)
  const charIdx = 20 + quoteIdx + 1
  const byte = copy[charIdx]
  if (byte === undefined) throw new Error('GLB generator text is empty')
  copy[charIdx] = byte === 0x58 ? 0x59 : 0x58
  return copy
}

function withGlbJson(glb: Uint8Array, mutate: (json: Record<string, unknown>) => void): Uint8Array {
  const { json, bin } = readGlb(glb)
  const copy = structuredClone(json)
  mutate(copy)
  return packGlb(copy, bin)
}

function pieceOf(physics: CatalogPhysicsInput, name: string) {
  const spec = physics.pieces[name]
  if (!spec) throw new Error(`Missing piece ${name}`)
  return spec
}

describe('catalog models', () => {
  it.each(models.map((m) => [m.name, m] as const))('%s fills its stated size, stays inside it and within the limits', (name, model) => {
    const bytes = readFileSync(join(root, `src/three/catalog/${name}.glb`))
    expect(bytes.byteLength).toBeLessThanOrEqual(500_000)
    expect(inspectGltf(bytes, `${name}.glb`).triangles).toBeLessThanOrEqual(15_000)

    // Placed as CatalogModel draws it: metres, +Y up to +Z up, no offset.
    const placement = { offset: [0, 0, 0] as const, rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] as [number, number, number, number], scale: 1, extent: [0, 0, 0] as const }
    const points = scenePositions(bytes, 'glb').map((p) => placePoint(p, placement))
    const height = model.shape.type === 'cylinder' ? model.shape.height : model.shape.size[2]
    if (model.shape.type === 'cylinder') expect(Math.max(...points.map(([x, y]) => Math.hypot(x, y)))).toBeCloseTo(model.shape.radius, 7)
    else
      for (const k of [0, 1] as const) {
        expect(Math.max(...points.map((p) => p[k]))).toBeCloseTo(model.shape.size[k] / 2, 7)
        expect(Math.min(...points.map((p) => p[k]))).toBeCloseTo(-model.shape.size[k] / 2, 7)
      }
    expect(Math.max(...points.map((p) => p[2]))).toBeCloseTo(height / 2, 7)
    expect(Math.min(...points.map((p) => p[2]))).toBeCloseTo(-height / 2, 7)
  })

  it.each(models.map((m) => [m.name] as const))('%s uses only shared material names', (name) => {
    const bytes = readFileSync(join(root, `src/three/catalog/${name}.glb`))
    const json = readGltfGlb(bytes, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)).json as { materials?: { name: string }[] }
    expect(json.materials?.length).toBeGreaterThan(0)
    for (const m of json.materials!) expect(Object.keys(materials())).toContain(m.name)
  })

  it('every entry is a built-in component whose stated size selects its model', () => {
    for (const [id, model] of Object.entries(CATALOG_MODELS)) {
      const component = seed.find((c) => c.id === id)
      expect(component, id).toBeDefined()
      const shape = linkedShape({ shape: { type: 'box', size: [1, 1, 1] } } as AssemblyPart, component!)
      expect(catalogModelFor(id, shape!)).toBe(model)
    }
  })

  it('gives no model for another size, another shape, or an unlinked or unknown component', () => {
    const { shape } = CATALOG_MODELS[MN3110_KV470]!
    if (shape.type !== 'cylinder') throw new Error('The motor is a cylinder')
    expect(catalogModelFor(MN3110_KV470, shape)).not.toBeNull()
    expect(catalogModelFor(MN3110_KV470, { ...shape, radius: shape.radius + 0.0001 })).toBeNull()
    expect(catalogModelFor(MN3110_KV470, { ...shape, height: shape.height + 0.0001 })).toBeNull()
    expect(catalogModelFor(MN3110_KV470, { type: 'box', size: [0.0377, 0.0377, 0.0285] })).toBeNull()
    for (const id of [null, undefined, '', 'unknown', 'toString']) expect(catalogModelFor(id, shape)).toBeNull()
  })

  it('mirrors catalog propellers on x for clockwise spin only', () => {
    expect(catalogScaleX('cw')).toBe(-1)
    expect(catalogScaleX('ccw')).toBe(1)
    expect(catalogScaleX()).toBe(1)
  })

  it.each(models.map((m) => [m.name, m] as const))('%s has all three files and passes every catalog rule', (name, model) => {
    const sourcePath = join(catalogDir, `${name}.sculta`)
    const glbPath = join(catalogDir, `${name}.glb`)
    const physicsPath = join(catalogDir, `${name}.physics.json`)
    expect(existsSync(sourcePath)).toBe(true)
    expect(existsSync(glbPath)).toBe(true)
    expect(existsSync(physicsPath)).toBe(true)
    const source = readFileSync(sourcePath, 'utf8')
    const bytes = readFileSync(glbPath)
    const physics = JSON.parse(readFileSync(physicsPath, 'utf8')) as CatalogPhysicsInput
    expect(modelProblems({ source, bytes, physics })).toEqual([])
    expect(Object.hasOwn(physics, 'looksOnly')).toBe(model.looksOnly === true)
  })

  it.each(looksOnlyModels.map((m) => m.name))('%s requires a looks-only reason', (name) => {
    const source = readFileSync(join(catalogDir, `${name}.sculta`), 'utf8')
    const bytes = readFileSync(join(catalogDir, `${name}.glb`))
    const physics = JSON.parse(readFileSync(join(catalogDir, `${name}.physics.json`), 'utf8')) as CatalogPhysicsInput
    const problems = modelProblems({ source, bytes, physics: { ...physics, looksOnly: {} } })
    expect(problems).toContain('Physics JSON looksOnly must be an object with a non-empty reason string.')
    expect(problems).toEqual(expect.arrayContaining([expect.stringMatching(/differs from statedMass.*limit 10%/)]))
  })

  it('keeps looks-only physics file references inside the catalog', () => {
    const srcDir = join(root, 'src')
    const physicsFiles = looksOnlyModels.map(({ name }) => `${name}.physics.json`)
    for (const entry of globSync('**/*', { cwd: srcDir, exclude: ['three/catalog', 'three/catalog/**'], withFileTypes: true })) {
      if (!entry.isFile()) continue
      const path = join(entry.parentPath, entry.name)
      const content = readFileSync(path)
      for (const file of physicsFiles) expect(content.includes(file), `${path} references ${file}`).toBe(false)
    }
  })

  it('registers exported models and allows source and physics files pending export', () => {
    const known = new Set(models.map((m) => m.name))
    const files = readdirSync(catalogDir).filter((f) => f.endsWith('.glb') || f.endsWith('.sculta'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const name = file.replace(/\.(glb|sculta)$/, '')
      if (file.endsWith('.sculta') && !known.has(name) && !existsSync(join(catalogDir, `${name}.glb`))) {
        const physics = JSON.parse(readFileSync(join(catalogDir, `${name}.physics.json`), 'utf8')) as CatalogPhysicsInput
        expect(physics, file).not.toHaveProperty('calculated')
        continue
      }
      expect(known.has(name), file).toBe(true)
    }
  })

  describe('broken copies of mn3110', () => {
    const baseSource = readFileSync(join(catalogDir, 'mn3110.sculta'), 'utf8')
    const baseBytes = readFileSync(join(catalogDir, 'mn3110.glb'))
    const basePhysics = JSON.parse(readFileSync(join(catalogDir, 'mn3110.physics.json'), 'utf8')) as CatalogPhysicsInput

    it('the unbroken copy has no problems', () => {
      expect(modelProblems({ source: baseSource, bytes: baseBytes, physics: basePhysics })).toEqual([])
      const result = catalogPhysics(baseBytes, basePhysics)
      expect(result.comparisonMassG).toEqual(result.massG)
    })

    it('excludes a piece from the stated mass comparison and still counts it in mass and inertia', () => {
      const physics = structuredClone(basePhysics)
      const original = catalogPhysics(baseBytes, physics)
      pieceOf(physics, 'bell').inStatedMass = false
      const result = catalogPhysics(baseBytes, physics)
      expect(result.comparisonMassG.value).toBeCloseTo(original.massG.value - original.pieces.bell!.massG.value)
      expect(result.massG).toEqual(original.massG)
      expect(result.rotatingMassG).toEqual(original.rotatingMassG)
      expect(result.fixedMassG).toEqual(original.fixedMassG)
      expect(result.rotorInertiaGcm2).toEqual(original.rotorInertiaGcm2)

      // Put the subset 9% above the reference so including the bell crosses the 10% limit.
      physics.statedMass.g = result.comparisonMassG.value / 1.09
      physics.calculated!.physicsSha256 = physicsHash(physics)
      expect(modelProblems({ source: baseSource, bytes: baseBytes, physics })).toEqual([])

      delete pieceOf(physics, 'bell').inStatedMass
      physics.calculated!.physicsSha256 = physicsHash(physics)
      expect(modelProblems({ source: baseSource, bytes: baseBytes, physics })).toEqual([expect.stringMatching(/differs from statedMass.*limit 10%/)])
    })

    const cases: {
      name: string
      mutate: (input: { source: string; bytes: Uint8Array; physics: CatalogPhysicsInput }) => { source: string; bytes: Uint8Array; physics: CatalogPhysicsInput }
      expected: RegExp
      verify?: (ctx: { broken: { source: string; bytes: Uint8Array; physics: CatalogPhysicsInput }; problems: string[] }) => void
    }[] = [
      {
        name: 'missing units line',
        mutate: (m) => ({ ...m, source: m.source.replace(/^units\("mm"\)\r?$/m, '') }),
        expected: /units\("mm"\)/,
      },
      {
        name: 'missing # Estimated',
        mutate: (m) => ({ ...m, source: m.source.replace(/^# Estimated.*\r?$/m, '') }),
        expected: /# Estimated/,
      },
      {
        name: 'no date in Stated',
        mutate: (m) => ({ ...m, source: m.source.replace(/\b\d{4}-\d{2}-\d{2}\b/g, 'undated') }),
        expected: /YYYY-MM-DD/,
      },
      {
        name: 'density without a source',
        mutate: (m) => {
          pieceOf(m.physics, 'bell').density.source = ''
          return m
        },
        expected: /bell.*density.*source/i,
      },
      {
        name: 'fill above 1',
        mutate: (m) => {
          pieceOf(m.physics, 'bell').fill.high = 1.1
          return m
        },
        expected: /bell.*fill/i,
      },
      {
        name: 'a mass miss without the looks-only exception',
        mutate: (m) => {
          m.physics.statedMass.g = 60
          return m
        },
        expected: /differs from statedMass 60 g.*limit 10%/,
      },
      {
        name: 'changed source',
        mutate: (m) => ({ ...m, source: `${m.source}\n# edited\n` }),
        expected: /sourceSha256/,
      },
      {
        name: 'changed physics value',
        mutate: (m) => {
          pieceOf(m.physics, 'bell').density.value = 2.71
          return m
        },
        expected: /physicsSha256/,
        verify: ({ problems }) => {
          expect(problems.some((p) => /calculated\.massG\.value/.test(p))).toBe(true)
        },
      },
      {
        name: 'changed GLB byte',
        mutate: (m) => ({ ...m, bytes: mutateGeneratorByte(m.bytes) }),
        expected: /glbSha256/,
        verify: ({ broken }) => {
          expect(glbPieces(broken.bytes).size).toBeGreaterThan(0)
        },
      },
      {
        name: 'not watertight',
        mutate: (m) => ({
          ...m,
          bytes: withGlbJson(m.bytes, (json) => {
            const nodes = json.nodes as { extras?: { sculta?: { watertight?: boolean } } }[]
            nodes[0]!.extras!.sculta!.watertight = false
          }),
        }),
        expected: /not watertight/i,
      },
      {
        name: 'no calculated',
        mutate: (m) => {
          delete m.physics.calculated
          return m
        },
        expected: /physics\.calculated is missing/,
      },
    ]

    it.each(cases)('reports $name', ({ mutate, expected, verify }) => {
      const broken = mutate({ source: baseSource, bytes: baseBytes, physics: structuredClone(basePhysics) })
      const problems = modelProblems(broken)
      expect(problems.some((p) => expected.test(p)), problems.join('\n')).toBe(true)
      verify?.({ broken, problems })
    })
  })
})
