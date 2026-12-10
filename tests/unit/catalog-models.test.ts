import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Component } from '../../electron/ipc/component-fields'
import type { AssemblyPart } from '../../electron/ipc/contract'
import { inspectGltf, readGlb } from '../../electron/main/assets/gltf'
import { scenePositions } from '../../electron/main/assets/hull'
import { linkedShape } from '../../src/features/workshop/links'
import { CATALOG_MODELS, catalogModelFor } from '../../src/three/catalog'
import { materials } from '../../src/three/materials'
import { placePoint } from '../../src/three/model-units'

const root = join(import.meta.dirname, '../..')
const seed = (JSON.parse(readFileSync(join(root, 'database/seed/components.v1.json'), 'utf8')) as { components: Component[] }).components
const models = [...new Map(Object.values(CATALOG_MODELS).map((m) => [m.name, m])).values()]
const MN3110_KV470 = 'ed8bd3e2-a6fa-555f-acae-018e66ef83fd'

describe('catalog models', () => {
  it.each(models.map((m) => [m.name, m] as const))('%s fills its stated size, stays inside it and within the limits', (name, model) => {
    const bytes = readFileSync(join(root, `src/three/catalog/${name}.glb`))
    expect(bytes.byteLength).toBeLessThanOrEqual(500_000)
    expect(inspectGltf(bytes, `${name}.glb`).triangles).toBeLessThanOrEqual(15_000)

    // Placed as CatalogModel draws it: metres, +Y up to +Z up, no offset.
    const placement = { offset: [0, 0, 0] as const, rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] as [number, number, number, number], scale: 1, extent: [0, 0, 0] as const }
    const points = scenePositions(bytes, 'glb').map((p) => placePoint(p, placement))
    const { radius, height } = model.shape
    expect(Math.max(...points.map(([x, y]) => Math.hypot(x, y)))).toBeCloseTo(radius, 7)
    expect(Math.max(...points.map((p) => p[2]))).toBeCloseTo(height / 2, 7)
    expect(Math.min(...points.map((p) => p[2]))).toBeCloseTo(-height / 2, 7)
  })

  it.each(models.map((m) => [m.name] as const))('%s uses only shared material names', (name) => {
    const bytes = readFileSync(join(root, `src/three/catalog/${name}.glb`))
    const json = readGlb(bytes, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)).json as { materials?: { name: string }[] }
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
    expect(catalogModelFor(MN3110_KV470, shape)).not.toBeNull()
    expect(catalogModelFor(MN3110_KV470, { ...shape, radius: shape.radius + 0.0001 })).toBeNull()
    expect(catalogModelFor(MN3110_KV470, { ...shape, height: shape.height + 0.0001 })).toBeNull()
    expect(catalogModelFor(MN3110_KV470, { type: 'box', size: [0.0377, 0.0377, 0.0285] })).toBeNull()
    for (const id of [null, undefined, '', 'unknown', 'toString']) expect(catalogModelFor(id, shape)).toBeNull()
  })
})
