import { describe, expect, it } from 'vitest'
import type { AeroImprovement, AeroPartDrag, AeroRunResult } from '../../electron/ipc/contract'
import type { AeroDesign } from '../../src/features/analysis/aero-design'
import { dragNotes } from '../../src/features/workshop/drag-notes'

const box = (id: string, name: string, kind: AeroDesign['parts'][number]['kind'], size: [number, number, number], position: [number, number, number]) =>
  ({ id, name, kind, shape: { type: 'box' as const, size }, position, quaternion: [0, 0, 0, 1] as [number, number, number, number] })
const design = {
  format: 'drone-aero-design', version: 1, name: 'q', mass_kg: 1.2, speed_ms: 12, propeller: { diameter_in: 13, pitch_in: 4.4 }, rotors: [],
  parts: [
    box('frame:arm-1', 'Frame arm 1', 'frame-arm', [0.2, 0.02, 0.004], [0.1, 0.1, 0]),
    box('frame:arm-2', 'Frame arm 2', 'frame-arm', [0.2, 0.02, 0.004], [-0.1, 0.1, 0]),
    box('frame:plate-top', 'Frame top plate', 'frame-plate', [0.1, 0.1, 0.002], [0, 0, 0.01]),
    box('frame:plate-bottom', 'Frame bottom plate', 'frame-plate', [0.1, 0.1, 0.002], [0, 0, -0.01]),
    box('b', 'Battery 1', 'battery', [0.13, 0.045, 0.03], [0, 0, 0.03]),
  ],
} as AeroDesign
const part = (id: string, name: string, kind: string, group: string, pct: number): AeroPartDrag => ({ id, name, kind, group, pct, drag_area_m2: pct / 1e4, frontal_area_m2: 0.001, sheltered_pct: 10 })
const thinner: AeroImprovement = {
  change: 'Make the arms 25% thinner', parameter: 'frame.armThickness', from: '4.0 mm', to: '3.0 mm', trade_off: 'Check vibration.', recalculated: true, simulated: false,
  predicted_effect: { drag_area_pct: -6.8, drag_area_range_pct: [-12, -3], hover_power_pct: 0, cruise_power_pct: -2.3 },
}
const run = {
  report: { improvements: [thinner] },
  parts: [part('frame:arm-1', 'Frame arm 1', 'frame-arm', 'arms', 20), part('frame:arm-2', 'Frame arm 2', 'frame-arm', 'arms', 18), part('frame:plate-top', 'Frame top plate', 'frame-plate', 'body', 3),
    part('frame:plate-bottom', 'Frame bottom plate', 'frame-plate', 'body', 2), part('b', 'Battery 1', 'battery', 'body', 15)],
} as unknown as AeroRunResult

describe('drag notes', () => {
  const notes = dragNotes(run, design)
  it('groups identical parts into one note, pinned to each of them, largest first', () => {
    expect(notes.map((n) => [n.title, n.count, n.pct])).toEqual([['Frame arms', 2, 38], ['Battery 1', 1, 15], ['Frame plates', 2, 5]])
    expect(notes[0]!.anchors).toEqual([[0.1, 0.1, 0], [-0.1, 0.1, 0]])
    expect(notes[0]!.eachPct).toBe(19)
  })
  it('rates the share of drag and gives each part the model’s suggestions that change it', () => {
    expect(notes.map((n) => n.rating)).toEqual(['high', 'moderate', 'low'])
    expect(notes[0]!.suggestions).toEqual([thinner])
    expect(notes[1]!.suggestions).toEqual([])
    expect(notes[2]!.summary).toContain('Fine as it is')
    expect(notes.map((n) => n.minor)).toEqual([false, false, false])
  })
  it('folds a tiny part with nothing to change, but never one the model has a change for', () => {
    const tiny = { ...run, parts: [...run.parts!, part('s', 'Sensor 1', 'sensor', 'body', 0.4)] } as AeroRunResult
    const withSensor = { ...design, parts: [...design.parts, box('s', 'Sensor 1', 'sensor', [0.01, 0.01, 0.01], [0, 0, 0.05])] } as AeroDesign
    const n = dragNotes(tiny, withSensor)
    expect(n.find((x) => x.title === 'Sensor 1')!.minor).toBe(true)
    expect(n.find((x) => x.title === 'Frame arms')!.minor).toBe(false)
  })
})
