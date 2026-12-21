import { describe, expect, it } from 'vitest'
import type { BoardDesign } from '../../electron/ipc/board'
import { calculateBoardPower, type BoardPowerCase } from '../../src/domain/board-power'

function pad(id: string, net: string, x: number, y: number) {
  return { id, net, x, y, layers: ['F.Cu', 'B.Cu'] }
}
function track(net: string, x1: number, y1: number, x2: number, y2: number, widthMm = 2, layer = 'F.Cu') {
  return { net, x1, y1, x2, y2, widthMm, layer, lengthMm: Math.hypot(x2 - x1, y2 - y1) }
}
// scripts/alamein/boards/demo.kicad_pcb in board coordinates.
function board(): BoardDesign {
  return {
    name: 'demo', widthMm: 40, heightMm: 20, thicknessMm: 1.6, warnings: [], components: [], unsupportedNets: [],
    sourceSha256: '0'.repeat(64), silkscreen: [],
    pads: [pad('J1.1', 'VBAT', -15, 3), pad('J1.2', 'GND', -15, -3),
      pad('J2.1', 'VBAT', 15, 3), pad('J2.2', 'GND', 15, -3)],
    tracks: [track('VBAT', -15, 3, 15, 3), track('GND', -15, -3, 15, -3)],
  }
}
const study: BoardPowerCase = {
  positivePad: 'J1.1', returnPad: 'J1.2', voltageV: 12, tempC: 20, copperUm: 35,
  loads: [{ positivePad: 'J2.1', returnPad: 'J2.2', currentA: 10 }],
}
function solve(b: BoardDesign, options: Partial<BoardPowerCase> = {}) {
  const result = calculateBoardPower(b, { ...study, ...options })
  if (!result.ok) throw Error(result.problem)
  return result
}
function refused(b: BoardDesign, reason: RegExp, options: Partial<BoardPowerCase> = {}) {
  const result = calculateBoardPower(b, { ...study, ...options })
  if (result.ok) throw Error('Expected an unsupported DC case')
  expect(result.problem).toMatch(reason)
  expect(result).not.toHaveProperty('efficiencyPct')
}

describe('steady DC board power', () => {
  it('reproduces a hand calculation for both 30 mm rails at 35 µm and 10 A', () => {
    const result = solve(board())
    // (1/58 Ω mm²/m) × 0.030 m / (2 × 0.035 mm²) = 7.38916256 mΩ per rail.
    expect(result.segments).toHaveLength(2)
    for (const s of result.segments) {
      expect(s.resistanceMohm).toBeCloseTo(7.38916256, 7)
      expect(s.currentA).toBe(10)
      expect(s.densityAmm2).toBeCloseTo(142.857143, 6)
      expect(s.dropV).toBeCloseTo(.0738916256, 9)
      expect(s.lossW).toBeCloseTo(.738916256, 8)
    }
    expect(result.copperLossW).toBeCloseTo(1.47783251, 8)
    expect(result.boardInputW).toBe(120)
    expect(result.loads[0]!.voltageV).toBeCloseTo(11.85221675, 8)
    expect(result.efficiencyPct).toBeCloseTo(98.76847291, 7)
    expect(result.converter).toBeNull()
  })

  it('distinguishes return geometry, copper temperature, foil thickness and upstream conversion', () => {
    const b = board()
    b.tracks[1]!.widthMm = 1
    b.tracks[1]!.layer = 'B.Cu'
    const result = solve(b, { copperUm: 70, tempC: 60, converter: { inputVoltageV: 24, efficiencyPct: 80 } })
    const load = result.loads[0]!
    expect(load.positiveDropV).toBeCloseTo(.0738916256 * 1.1572 / 2, 9)
    expect(load.returnDropV).toBeCloseTo(2 * load.positiveDropV, 10)
    expect(result.bottleneck).toMatchObject({ trackId: 1, net: 'GND', rail: 'return' })
    expect(result.converter).toMatchObject({ inputPowerW: 150, inputCurrentA: 6.25, lossW: 30 })
    expect(result.converter!.overallEfficiencyPct).toBeCloseTo(.8 * result.efficiencyPct, 10)
    expect(result.deliveredW + result.copperLossW + result.converter!.lossW).toBeCloseTo(150, 10)
  })

  it('sums shared trunks on both rails once, independent of direction and ordering', () => {
    const b = board()
    b.pads.push(pad('J3.1', 'VBAT', 0, 8), pad('J3.2', 'GND', 0, -8))
    b.tracks = [
      track('GND', 0, -8, 0, -3), track('VBAT', 0, 3, 15, 3),
      track('GND', 15, -3, 0, -3), track('VBAT', 0, 3, 0, 8),
      track('VBAT', 0, 3, -15, 3), track('GND', -15, -3, 0, -3),
      track('VBAT', 15, 3, 18, 3), // unloaded stub
      track('SIGNAL', 0, 7, 0, -7, 1, 'B.Cu'),
    ]
    b.unsupportedNets = ['SIGNAL']
    const result = solve(b, { loads: [...study.loads, { positivePad: 'J3.1', returnPad: 'J3.2', currentA: 4 }] })
    expect(result.segments.map((s) => s.currentA)).toEqual([4, 10, 10, 4, 14, 14, 0])
    const ohmsPerMm = .001 / (58 * .07)
    expect(result.loads[0]!.voltageV).toBeCloseTo(12 - 2 * ohmsPerMm * (14 * 15 + 10 * 15), 10)
    expect(result.loads[1]!.voltageV).toBeCloseTo(12 - 2 * ohmsPerMm * (14 * 15 + 4 * 5), 10)
    expect(result.copperLossW).toBeCloseTo(2 * ohmsPerMm * (14 ** 2 * 15 + 10 ** 2 * 15 + 4 ** 2 * 5), 10)
    expect(result.deliveredW + result.copperLossW).toBeCloseTo(168, 10)
  })

  it('rejects missing return, floating endpoints, wrong layer and net, and ambiguous terminals', () => {
    const b = board()
    refused({ ...b, tracks: b.tracks.slice(0, 1) }, /GND/)
    refused(b, /pad/i, { positivePad: 'missing' })
    refused(b, /different nets/, { positivePad: 'J2.2' })
    refused(b, /gap/, { loads: [{ ...study.loads[0]!, positivePad: 'J1.1' }] })
    refused({ ...b, pads: [...b.pads, b.pads[0]!] }, /Duplicate/)
    b.pads[3]!.layers = ['B.Cu']
    refused(b, /layer/)
    b.pads[3]!.layers = ['*.Cu']
    b.pads[3]!.x -= .000001
    refused(b, /gap/)
  })

  it('propagates unequal feed and return currents across taps with a common output pad', () => {
    const b = board()
    b.pads.push(pad('J3.1', 'VBAT', -5, 3), pad('J3.2', 'GND', 5, -3))
    b.tracks = [
      track('VBAT', -15, 3, -5, 3), track('VBAT', -5, 3, 15, 3),
      track('GND', 5, -3, 15, -3), track('GND', 5, -3, -15, -3),
    ]
    const result = solve(b, { loads: [
      { positivePad: 'J3.1', returnPad: 'J2.2', currentA: 3 },
      { positivePad: 'J2.1', returnPad: 'J3.2', currentA: 4 },
      ...study.loads,
    ] })
    expect(result.segments.map((s) => s.currentA)).toEqual([17, 14, 13, 17])
    const ohmsPerMm = .001 / (58 * .07)
    const sharedDrop = ohmsPerMm * 17 * (10 + 20)
    expect(result.loads[0]!.voltageV).toBeCloseTo(12 - sharedDrop - ohmsPerMm * 13 * 10, 10)
    expect(result.loads[1]!.voltageV).toBeCloseTo(12 - sharedDrop - ohmsPerMm * 14 * 20, 10)
    expect(result.loads[2]!.voltageV).toBeCloseTo(12 - sharedDrop - ohmsPerMm * (13 * 10 + 14 * 20), 10)
  })

  it('refuses planes, unmodeled plated transitions, invalid geometry, islands and loops', () => {
    const b = board()
    refused({ ...b, unsupportedNets: ['*'] }, /disabled/)
    for (const net of ['VBAT', 'GND']) refused({ ...b, unsupportedNets: [net] }, /unsupported/)
    const extra = (...tracks: BoardDesign['tracks']) => ({ ...b, tracks: [...b.tracks, ...tracks] })
    refused(extra(track('GND', 15, -3, 18, -3, 2, 'B.Cu')), /Multiple layers/)
    refused(extra(track('GND', 16, -4, 18, -4)), /Disconnected/)
    refused(extra(track('VBAT', 15, 3, 15, 8), track('VBAT', 15, 8, -15, 3)), /Loop/)
    refused(extra(track('VBAT', 15, 3, 8, 3)), /Overlapping/)
    b.tracks[1]!.widthMm = 0
    refused(b, /Invalid straight track/)
    b.tracks[1]!.widthMm = 1
    b.tracks[1]!.lengthMm = 100
    refused(b, /Invalid straight track/)
  })

  it('detects same-layer crossing and touching copper even when net labels differ', () => {
    const b = board()
    for (const trackToAdd of [track('SIGNAL', 2, -9, 2, 9), track('SIGNAL', -6, 4.9, 6, 4.9)]) {
      refused({ ...b, tracks: [...b.tracks, trackToAdd] }, /touching copper/)
    }
  })

  it('rejects a foreign pad center touching copper, including a through-hole pad from the other side', () => {
    const b = board()
    const signal = pad('TP.1', 'SIGNAL', 1, 4)
    b.pads.push(signal)
    refused(b, /TP\.1.*VBAT/)
    signal.layers = ['B.Cu']
    expect(solve(b).currentA).toBe(10)
    // With an isolated trace on the bottom, the feed pad still reaches both sides.
    b.tracks.push(track('SIGNAL', -16, 3, -9, 3, .25, 'B.Cu'))
    refused(b, /J1\.1.*SIGNAL/)
  })

  it('requires all pads on a selected net to be explicit nodes, including unloaded test points', () => {
    const b = board()
    const tap = pad('TP.1', 'VBAT', 0, 3)
    b.pads.push(tap)
    refused(b, /TP\.1/)
    b.tracks.splice(0, 1, track('VBAT', -15, 3, 0, 3), track('VBAT', 0, 3, 15, 3))
    expect(solve(b).copperLossW).toBeCloseTo(solve(board()).copperLossW, 10)
    tap.y = 6
    refused(b, /TP\.1/)
  })

  it('rejects a narrow fork that runs back over its own feed beyond the explicit junction', () => {
    const b = board()
    b.tracks.push(track('VBAT', -15, 3, 0, 4.5))
    refused(b, /Overlapping/)
  })

  it('checks geometry and copper layers before allowing other tracks to pass through selected rails', () => {
    const b = board()
    b.tracks.push(track('SIGNAL', 0, -8, 0, 8, NaN))
    refused(b, /Invalid straight track/)
    b.tracks.pop()
    b.tracks[0]!.layer = 'F.SilkS'
    b.pads[0]!.layers = ['*.Cu']
    b.pads[2]!.layers = ['*.Cu']
    refused(b, /copper layer/)
  })

  it('never presents a collapsed rail or invalid input as a successful result', () => {
    for (const invalid of [
      { voltageV: NaN }, { copperUm: 0 }, { tempC: Infinity }, { loads: [] },
      { loads: [{ ...study.loads[0]!, currentA: -1 }] },
      { converter: { inputVoltageV: 10, efficiencyPct: 101 } },
      { converter: { inputVoltageV: 0, efficiencyPct: 90 } },
    ]) refused(board(), /enter/i, invalid)
    refused(board(), /infeasible/, { voltageV: .1 })
  })
})
