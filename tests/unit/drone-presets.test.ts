import { describe, expect, it } from 'vitest'
import seed from '../../database/seed/components.v1.json'
import { saveAssemblySchema } from '../../electron/ipc/schemas'
import { DRONE_PRESETS, presetAssembly } from '../../src/features/projects/presets'
import { KIND_CATEGORIES, type ComponentIndex } from '../../src/features/workshop/links'

const catalog = ((seed as { components?: unknown[] }).components ?? (seed as unknown as unknown[])) as {
  id: string; category: string; specs: Record<string, unknown>
}[]
const components = Object.fromEntries(catalog.map((c) => [c.id, c])) as unknown as ComponentIndex

describe('ready drone presets', () => {
  for (const preset of DRONE_PRESETS) {
    it(`${preset.name} builds a valid, fully linked assembly`, () => {
      let n = 0
      const doc = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components, () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`)
      const rotors = preset.frameType === 'quad-x' ? 4 : preset.frameType === 'hex-x' ? 6 : 8
      expect(doc.parts).toHaveLength(rotors * 2 + preset.parts.length)
      for (const part of doc.parts) {
        const c = components[part.componentId!]
        expect(c, part.name).toBeDefined()
        expect(KIND_CATEGORIES[part.kind]).toContain(c!.category)
      }
      expect(doc.parts.filter((p) => p.kind === 'propeller').every((p) => p.parentId)).toBe(true)
      expect(saveAssemblySchema.safeParse({ ...doc, projectId: '00000000-0000-4000-8000-000000000000', baseRevision: 0 }).success).toBe(true)
    })
  }
})
