import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import seed from '../../database/seed/components.v1.json'
import type { Component } from '../../electron/ipc/component-fields'
import type { AssemblyDocument } from '../../electron/ipc/contract'
import { aeroDesign } from '../../src/features/analysis/aero-design'
import { DRONE_PRESETS, presetAssembly } from '../../src/features/projects/presets'
import { addPart, updatePart } from '../../src/features/workshop/assembly-ops'
import type { ComponentIndex } from '../../src/features/workshop/links'
import { massBodies } from '../../src/features/workshop/mass-input'
import { buildFrame } from '../../src/three/frame-geometry'

const components: ComponentIndex = Object.fromEntries((seed.components as unknown as Component[]).map((c) => [c.id, c]))

describe('design file for the aerodynamics analyser', () => {
  it.each(DRONE_PRESETS.map((p) => [p.name, p] as const))('%s has every part except the propellers', (_name, preset) => {
    const doc = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components)
    const geo = buildFrame(preset.frameType, doc.frame, doc.motors)
    const design = aeroDesign(preset.name, doc, geo, components)
    expect(design).toMatchObject({ format: 'drone-aero-design', version: 1, propeller: { diameter_in: preset.id.endsWith('15') ? 15 : 13 } })
    expect(design.rotors).toHaveLength(4)
    expect(design.mass_kg).toBeGreaterThan(1)
    expect(design.parts.filter((p) => p.kind === 'frame-arm')).toHaveLength(4)
    expect(design.parts.filter((p) => p.kind === 'motor')).toHaveLength(4)
    expect(design.parts).toHaveLength(doc.parts.length - 4 + 6)
  })

  it.each([['hex-x', 6], ['octo-x', 8]] as const)('puts one rotor at each prop hub and labels the frame of a %s', (frameType, n) => {
    const preset = { ...DRONE_PRESETS[0]!, frameType, frame: { ...DRONE_PRESETS[0]!.frame, motorDiagonal: 0.9, plateSize: 0.16 } }
    const doc = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components)
    const geo = buildFrame(frameType, doc.frame, doc.motors)
    const design = aeroDesign(preset.name, doc, geo, components)
    const hubs = massBodies(doc, geo, components).filter((b) => b.model === 'propeller').map((b) => b.position)
    expect(design.rotors).toHaveLength(n)
    for (const r of design.rotors) expect(Math.min(...hubs.map((h) => Math.hypot(h[0] - r[0], h[1] - r[1], h[2] - r[2])))).toBeLessThan(1e-9)
    expect(design.parts.filter((p) => p.kind === 'frame-arm').map((p) => p.id)).toEqual(Array.from({ length: n }, (_, i) => `frame:arm-${i + 1}`))
    expect(design.parts.filter((p) => p.kind === 'frame-plate')).toHaveLength(2)
  })

  // Found by the scenario sweep: a mount without a propeller was still exported as a full-size rotor.
  const survey = () => {
    const preset = DRONE_PRESETS[0]!
    return presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components)
  }
  const exportOf = (doc: AssemblyDocument) => aeroDesign('x', doc, buildFrame('quad-x', doc.frame, doc.motors), components)
  const motorOn = (doc: AssemblyDocument, mount: string) => doc.parts.find((p) => p.kind === 'motor' && p.mountId === mount)!

  it('refuses a motor mount without a propeller instead of exporting a rotor there', () => {
    const doc = survey()
    const m3 = motorOn(doc, 'motor-3')
    expect(() => exportOf({ ...doc, parts: doc.parts.filter((p) => !(p.kind === 'propeller' && p.parentId === m3.id)) })).toThrow('Motor mount 3 has no motor with a propeller')
    expect(() => exportOf({ ...doc, parts: doc.parts.filter((p) => p.id !== m3.id && p.parentId !== m3.id), wires: [] })).toThrow('Motor mount 3 has no motor')
    expect(() => exportOf({ ...doc, parts: doc.parts.filter((p) => p.kind !== 'propeller') })).toThrow('No motor mount has a motor with a propeller')
  })

  it('ignores a spare propeller that is not on a motor', () => {
    const doc = survey()
    const spare = addPart(doc, 'propeller', { kind: 'mount', id: 'plate-top' }, doc.frame.armThickness, 'spare')
    const design = exportOf(updatePart(spare.doc, 'spare', { componentId: Object.values(components).find((c) => c.name === 'P15*5 CF propeller')!.id }))
    expect(design.propeller).toEqual({ diameter_in: 13, pitch_in: 4.4 })
    expect(design.rotors).toHaveLength(4)
    expect(design.parts.some((p) => p.id === 'spare')).toBe(false)
  })

  it('names the propeller without a pitch, and writes "pitches"', () => {
    const doc = survey()
    const prop = doc.parts.find((p) => p.kind === 'propeller')!
    const pitch = (value: number) => ({ value, unit: 'in', source: 'user' }) as Component['specs'][string]
    expect(() => exportOf(updatePart(doc, prop.id, { overrides: { ...prop.overrides, pitch: pitch(5.5) } }))).toThrow('The propellers have different pitches (5.5, 4.4 in)')
    const ms = Object.values(components).find((c) => c.name === 'MS1503')!
    const noPitch = updatePart(doc, prop.id, { componentId: ms.id, overrides: { diameter: pitch(13), mass: { value: 14, unit: 'g', source: 'user' } as Component['specs'][string] } })
    expect(() => exportOf(noPitch)).toThrow(`${prop.name} has no pitch, but the other propellers do`)
  })

  it('says which part has no mass', () => {
    const preset = DRONE_PRESETS[0]!
    const doc = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components)
    const bare = { ...doc, parts: doc.parts.map((p) => (p.name === 'GPS mast' ? { ...p, mass: null } : p)) }
    expect(() => aeroDesign('x', bare, buildFrame(preset.frameType, bare.frame, bare.motors), components)).toThrow('GPS mast')
  })
})

// Requested fix: a thin custom tube was always read as the GPS mast, so an antenna was "halved" or
// removed by the GPS suggestions. Only a tube carrying the GPS is the mast now.
describe('the GPS mast and other thin tubes', () => {
  const preset = DRONE_PRESETS[0]!
  const withAntenna = () => {
    const doc = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components)
    const a = addPart(doc, 'custom', { kind: 'mount', id: 'plate-top' }, doc.frame.armThickness, 'antenna')
    const out = updatePart(a.doc, 'antenna', { name: 'Antenna', shape: { type: 'cylinder', radius: 0.004, height: 0.15 }, mass: { valueKg: 0.01, source: 'user' } })
    return { doc: out, geo: buildFrame(preset.frameType, out.frame, out.motors) }
  }

  it('exports the tube that carries the GPS as the mast and leaves an antenna custom', () => {
    const { doc, geo } = withAntenna()
    const design = aeroDesign(preset.name, doc, geo, components)
    expect(design.parts.find((p) => p.name === 'GPS mast')?.kind).toBe('mast')
    expect(design.parts.find((p) => p.name === 'Antenna')?.kind).toBe('custom')
  })

  const analyser = join(__dirname, '../../scripts/aero-analyser')
  const python = join(analyser, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
  it.skipIf(!existsSync(python))('keeps the antenna out of the mast and its suggestions, also in older files', () => {
    const { doc, geo } = withAntenna()
    const design = aeroDesign(preset.name, doc, geo, components)
    // An older file labelled the mast 'custom' too: the model finds it from the GPS on top.
    const old = { ...design, parts: design.parts.map((p) => (p.kind === 'mast' ? { ...p, kind: 'custom' as const } : p)) }
    for (const d of [design, old]) {
      const dir = mkdtempSync(join(tmpdir(), 'blaze-mast-'))
      writeFileSync(join(dir, 'd.json'), JSON.stringify(d))
      const out = JSON.parse(spawnSync(python, ['-B', join(analyser, 'blaze_aero.py'), join(dir, 'd.json')], { encoding: 'utf8', timeout: 120_000 }).stdout) as { ok: boolean; parts: { name: string; group: string }[]; report: { improvements: { parameter: string }[] } }
      expect(out.ok).toBe(true)
      const group = Object.fromEntries(out.parts.map((p) => [p.name, p.group]))
      expect(group['GPS mast']).toBe('mast')
      expect(group['Antenna']).toBe('body')
      expect(out.report.improvements.map((i) => i.parameter)).toContain('mast.present')
    }
  }, 150_000)
})
