/**
 * The Analysis reports' inputs: the Engineering Analysis rotor/aero data, its CSV export (the file the
 * other simulators read), the arm vibration model, and end-to-end runs of the aerodynamics analyser on the
 * exported design file when its Python environment is installed (`npm run aero:setup`).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Component } from '../../electron/ipc/component-fields'
import type { AssemblyDocument, FrameParams } from '../../electron/ipc/contract'
import { createAnalysisHandlers, printAnalysisPdf } from '../../electron/main/analysis'
import { analyseArm, DEFAULT_ARM_MATERIAL, vibrationReport, type ArmInput } from '../../src/domain/vibration'
import { analyse } from '../../src/features/analysis/analysis'
import { aeroDesign } from '../../src/features/analysis/aero-design'
import { analysisCsv, analysisRows, CSV_COLUMNS, toCsv } from '../../src/features/analysis/analysis-csv'
import { addPart, updatePart } from '../../src/features/workshop/assembly-ops'
import { buildFrame } from '../../src/three/frame-geometry'

const seed = JSON.parse(readFileSync(join(__dirname, '../../database/seed/components.v1.json'), 'utf8')) as { components: Component[] }
const named = (name: string) => seed.components.find((c) => c.name === name)!
const withSpec = (c: Component, key: string, spec: Component['specs'][string]): Component => ({ ...c, specs: { ...c.specs, [key]: spec } })
const motor = withSpec(withSpec(named('MN3110 KV470'), 'rotorInertia', { value: 150, unit: 'g·cm²', source: 'measured' }), 'referenceDensity', { value: 1.225, unit: 'kg/m³', source: 'user' })
const battery = withSpec(named('Tattu G-Tech 5200mAh 4S 35C'), 'internalResistance', { value: 12, unit: 'mΩ', source: 'measured' })
const prop = named('P13*4.4 CF propeller')
const components = Object.fromEntries([motor, battery, prop].map((c) => [c.id, c]))
const frame: FrameParams = { motorDiagonal: 0.55, armWidth: 0.02, armThickness: 0.004, plateSize: 0.1 }
const geo = buildFrame('quad-x', frame)

function quad(): AssemblyDocument {
  let doc: AssemblyDocument = { frame, frameMass: { valueKg: 0.3, source: 'user' }, motors: {}, parts: [], flight: { ambientAltitudeM: 0, temperatureC: null, cutoffType: 'voltageV', cutoffValue: 12 } }
  for (let n = 1; n <= 4; n++) {
    const m = addPart(doc, 'motor', { kind: 'mount', id: `motor-${n}` }, frame.armThickness, `m${n}`)
    const p = addPart(m.doc, 'propeller', { kind: 'part', id: `m${n}` }, frame.armThickness, `p${n}`)
    doc = updatePart(updatePart(p.doc, `m${n}`, { componentId: motor.id }), `p${n}`, { componentId: prop.id })
  }
  const b = addPart(doc, 'battery', { kind: 'mount', id: 'plate-bottom' }, frame.armThickness, 'batt')
  return updatePart(b.doc, 'batt', { componentId: battery.id })
}

const a = analyse(quad(), geo, components, {}, 25)

describe('rotor and aerodynamics data', () => {
  it('has one rotor per mount at the propeller hub, with the linked propeller and its speeds', () => {
    expect(a.rotors).toHaveLength(4)
    for (const [i, r] of a.rotors.entries()) {
      expect(r.position).toEqual(a.mass.motors[i]!.position)
      expect(r.propDiameterM! / 0.0254).toBeCloseTo(13, 6)
      expect(r.propPitchM! / 0.0254).toBeCloseTo(4.4, 6)
      expect(r.hoverOmegaRadS).toBeGreaterThan(0)
      expect(r.maxOmegaRadS!).toBeGreaterThan(r.hoverOmegaRadS!)
      expect(r.maxThrustN).toBeCloseTo(a.maxThrust!.motors[i]!.thrustN, 9)
    }
  })

  it('gives the analyser a complete spec and leaves the propellers out of the airframe', () => {
    expect(a.aero.missing).toEqual([])
    expect(a.aero.massKg).toBe(a.mass.mp.totalMassKg)
    expect(a.aero.propDiameterIn).toBeCloseTo(13, 6)
    expect(a.aero.mixedProps).toBe(false)
    expect(a.aero.airDensityFrom).toBe('flight-conditions')
    expect(a.airframe.some((s) => s.id.startsWith('p'))).toBe(false)
    expect(a.airframe.some((s) => s.id === 'batt')).toBe(true)
  })

  it('lists what is missing on an empty build', () => {
    const empty = analyse({ frame, frameMass: null, motors: {}, parts: [] }, geo, components, {}, 25)
    expect(empty.aero.missing.join(' ')).toMatch(/Take-off mass/)
    expect(empty.aero.missing.join(' ')).toMatch(/Propeller diameter/)
  })
})

describe('CSV export', () => {
  const csv = analysisCsv(a, { projectName: 'Fixture, "quad"', frameType: 'quad-x', vibration: vibrationReport(a.arms) })
  const lines = csv.trim().split('\r\n')

  it('is a long table with the documented columns and quotes text that needs it', () => {
    expect(lines[0]).toBe(CSV_COLUMNS.join(','))
    expect(csv).toContain('meta,file,File,format,blaze-analysis-csv,,')
    expect(csv).toContain('meta,file,File,project,"Fixture, ""quad""",,')
    expect(toCsv([['s', 'i', 'n', 'q', 'line\nbreak']])).toContain('"line\nbreak"')
  })

  it('carries the analyser spec, every rotor centre and every airframe solid', () => {
    const rows = analysisRows(a, { projectName: 'x', frameType: 'quad-x' })
    const get = (section: string, item: string, q: string) => rows.find((r) => r[0] === section && r[1] === item && r[3] === q)?.[4]
    expect(get('aero_spec', 'spec', 'prop_diameter_in')).toBeCloseTo(13, 6)
    expect(get('aero_spec', 'spec', 'speed_ms')).toBe(12)
    for (const r of a.rotors) expect(get('rotor', r.id, 'x_m')).toBe(r.position[0])
    for (const s of a.airframe) expect(get('airframe', s.id, 'shape')).toBe(s.shape.type)
  })
})

describe('arm vibration model', () => {
  const arm: ArmInput = { id: 'a', name: 'a', lengthM: 0.2, widthM: 0.02, thicknessM: 0.004, tipMassKg: 0.1, hoverOmegaRadS: 2 * Math.PI * 80, maxOmegaRadS: 2 * Math.PI * 160, hoverThrustN: 4, maxThrustN: 12, blades: 2 }

  it('matches the tip-mass cantilever formula', () => {
    const E = DEFAULT_ARM_MATERIAL.modulusPa.value
    const I = (0.02 * 0.004 ** 3) / 12
    const armKg = DEFAULT_ARM_MATERIAL.densityKgM3 * 0.02 * 0.004 * 0.2
    const expected = Math.sqrt((3 * E * I) / 0.2 ** 3 / (0.1 + (33 / 140) * armKg)) / (2 * Math.PI)
    const r = analyseArm(arm)
    expect(r.modes[0]!.frequencyHz.value).toBeCloseTo(expected, 9)
    expect(r.modes[0]!.frequencyHz.low).toBeLessThan(expected)
    expect(r.static.maxDeflectionMm).toBeCloseTo(((12 * 0.2 ** 3) / (3 * E * I)) * 1000, 9)
  })

  it('rates a mode next to the hover excitation poor and a stiff arm good', () => {
    const f = analyseArm(arm).modes[0]!.frequencyHz.value
    const resonant = analyseArm({ ...arm, hoverOmegaRadS: 2 * Math.PI * f * 1.05, maxOmegaRadS: 2 * Math.PI * f * 2 })
    expect(resonant.modes[0]!.rating).toBe('poor')
    const stiff = analyseArm({ ...arm, thicknessM: 0.02, widthM: 0.03, hoverOmegaRadS: 2 * Math.PI * 20, maxOmegaRadS: 2 * Math.PI * 40 })
    expect(stiff.modes.filter((m) => m.mode !== 'vertical-2').every((m) => m.rating === 'good')).toBe(true)
    expect(vibrationReport([{ ...arm, hoverOmegaRadS: resonant.input.hoverOmegaRadS, maxOmegaRadS: resonant.input.maxOmegaRadS }]).suggestions.map((s) => s.id)).toContain('arm-thickness')
  })

  it('reports the fixture build’s arms from the frame', () => {
    const v = vibrationReport(a.arms)
    expect(v.arms).toHaveLength(4)
    expect(v.arms[0]!.input.lengthM).toBeGreaterThan(0.2)
    expect(v.overall).not.toBe('unknown')
  })
})

const analyser = join(__dirname, '../../scripts/aero-analyser')
const python = join(analyser, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
describe.skipIf(!existsSync(python))('the aerodynamics analyser on the exported design file', () => {
  const run = (...extra: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'blaze-aero-test-'))
    const file = join(dir, 'design.json')
    writeFileSync(file, JSON.stringify(aeroDesign('Fixture quad', quad(), geo, components)))
    const out = spawnSync(python, ['-B', join(analyser, 'blaze_aero.py'), file, ...extra], { encoding: 'utf8', timeout: 120_000 })
    return JSON.parse(out.stdout) as {
      ok: boolean; error?: string; model: { trained: boolean }
      report: { conditions: { rotors: number; propeller_in: number; air_density: number }; measures: Record<string, { value: number | null; range?: [number, number]; rating: string }>; warnings: string[] }
      accuracy: { model: string; drag: { test_error_pct: number; test_drones: number; test_range_held_pct: number | null }; this_design: { familiar: boolean | null; distance: number | null } }
    }
  }

  it('writes a rated report with its accuracy, using the trained model', () => {
    const result = run('--rho', '1.2')
    expect(result.error).toBeUndefined()
    expect(result.ok).toBe(true)
    expect(result.model.trained).toBe(true)
    expect(result.report.conditions).toMatchObject({ rotors: 4, air_density: 1.2 })
    expect(result.report.conditions.propeller_in).toBeCloseTo(13, 3)
    const drag = result.report.measures.drag_area_m2!
    expect(drag.value).toBeGreaterThan(0)
    expect(drag.range![0]).toBeLessThan(drag.value!)
    expect(['good', 'average', 'poor']).toContain(result.report.measures.hover_efficiency_g_per_w!.rating)
    expect(result.accuracy).toMatchObject({ model: 'trained', drag: { test_drones: 12 } })
    expect(result.accuracy.drag.test_error_pct).toBeGreaterThan(0)
    expect(result.accuracy.this_design.familiar).toBe(true)
  }, 150_000)

  it('says when the hand formulas made the numbers', () => {
    const result = run('--formulas')
    expect(result.ok).toBe(true)
    expect(result.model.trained).toBe(false)
    expect(result.accuracy).toMatchObject({ model: 'formulas', drag: { test_range_held_pct: null }, this_design: { familiar: null } })
    expect(result.report.warnings.join(' ')).not.toContain('unlike the ones')
  }, 150_000)

  it('uses the air density the app allows at its limits, and refuses one outside them', () => {
    expect(run('--rho', '1.6').report.conditions.air_density).toBe(1.6)
    const out = run('--rho', '2')
    expect(out.ok).toBe(false)
    expect(out.error).toContain('0.5 to 1.6')
  }, 150_000)

  it('explains a file that is not a design', () => {
    const dir = mkdtempSync(join(tmpdir(), 'blaze-aero-test-'))
    const file = join(dir, 'design.json')
    writeFileSync(file, JSON.stringify({ format: 'something-else' }))
    const out = JSON.parse(spawnSync(python, ['-B', join(analyser, 'blaze_aero.py'), file], { encoding: 'utf8', timeout: 60_000 }).stdout) as { ok: boolean; error: string }
    expect(out).toMatchObject({ ok: false })
    expect(out.error).toContain('drone-aero-design')
  }, 60_000)
})

// Found by the scenario sweep: a run that hung or crashed fell through to the next Python, which then
// answered for it ("libraries missing", or another interpreter's result).
describe.skipIf(!existsSync(python))('running the analyser from the main process', () => {
  /** A stand-in blaze_aero.py: `own` runs under the analyser's .venv Python (BLAZE_AERO_PYTHON); any other Python prints a valid answer. */
  const fakeAnalyser = (own: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'blaze-aero-fake-'))
    const venv = join(analyser, '.venv')
    writeFileSync(join(dir, 'blaze_aero.py'), [
      'import os, sys, time',
      `if os.path.realpath(sys.prefix) != os.path.realpath(${JSON.stringify(venv)}): print('{"ok": true, "report": {}, "accuracy": {}}'); sys.exit(0)`,
      own, '',
    ].join('\n'))
    return dir
  }
  const runAero = async (own: string) => {
    const before = process.env.BLAZE_AERO_PYTHON
    process.env.BLAZE_AERO_PYTHON = python
    try {
      const h = createAnalysisHandlers({ folder: fakeAnalyser(own), timeoutMs: 1500, pickFile: () => Promise.resolve(undefined), pickFolder: () => Promise.resolve(undefined) })
      return await h.runAero({ design: '{}' })
    } finally {
      if (before === undefined) delete process.env.BLAZE_AERO_PYTHON
      else process.env.BLAZE_AERO_PYTHON = before
    }
  }

  it('reports a run that took too long, without trying another Python', async () => {
    const r = await runAero('time.sleep(10)')
    expect(r).toMatchObject({ ok: false })
    expect(!r.ok && r.error.message).toContain('took longer than 2 s')
  }, 30_000)

  it('reports a crash, without trying another Python', async () => {
    const r = await runAero('raise SystemExit("segmentation fault in manifold3d")')
    expect(r).toMatchObject({ ok: false })
    expect(!r.ok && r.error.message).toContain('segmentation fault in manifold3d')
  }, 30_000)

  it('says when the answer is cut off', async () => {
    const r = await runAero('sys.stdout.write(\'{"ok": true, "report": \')')
    expect(!r.ok && r.error.message).toContain('cut off')
  }, 30_000)
})

describe('saving a report as a PDF', () => {
  it('is allowed from the Analysis tab of Engineering Analysis and the old reports route only', async () => {
    const { isReportUrl } = await import('../../electron/main/analysis')
    expect(isReportUrl('app://blaze/index.html#/analysis/abc?view=reports')).toBe(true)
    expect(isReportUrl('app://blaze/index.html#/analysis/abc?view=reports&tab=vibration')).toBe(true)
    expect(isReportUrl('app://blaze/index.html#/reports/abc')).toBe(true)
    expect(isReportUrl('app://blaze/index.html#/analysis/abc')).toBe(false)
    expect(isReportUrl('app://blaze/index.html#/analysis/abc?view=engineering')).toBe(false)
    expect(isReportUrl('app://blaze/index.html#/workshop/abc?view=reports')).toBe(false)
  })
})

describe('PDF printing', () => {
  const contents = (url: string) => ({ getURL: () => url, printToPDF: async () => Buffer.from('%PDF') })
  it('prints only an open Analysis report, unless it is the header summary', async () => {
    const page = 'file:///app/index.html#/flight/p1'
    const refused = await printAnalysisPdf(contents(page), { name: 'x', title: 'x' }, async () => undefined)
    expect(refused.ok).toBe(false)
    const cancelled = await printAnalysisPdf(contents(page), { name: 'x', title: 'x', summary: true }, async () => undefined)
    expect(cancelled).toEqual({ ok: true, data: null })
  })
})
