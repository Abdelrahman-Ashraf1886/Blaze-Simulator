import { describe, expect, it } from 'vitest'
import { boardDesignSchema, type BoardDesign } from '../../electron/ipc/board'
import { calculateBoardPower, type BoardPowerCase } from '../../src/domain/board-power'

const study: BoardPowerCase = {
  positivePad: 'J1.1', returnPad: 'J1.2', voltageV: 16, copperUm: 35, tempC: 20,
  loads: [{ positivePad: 'J2.1', returnPad: 'J2.2', currentA: 10 }],
  platingUm: 25, sheetPitchMm: .125,
}
const positive = 'VBAT', negative = 'GND'
const front = 'F.Cu', back = 'B.Cu'
const track = (net: string, x1: number, y1: number, x2: number, y2: number, layer = front, widthMm = 1) =>
  ({ net, x1, y1, x2, y2, layer, widthMm, lengthMm: Math.hypot(x2 - x1, y2 - y1) })
function board(): BoardDesign {
  const pads = [0, 4].flatMap((x, i) => [positive, negative].map((net, j) => ({
    id: 'J' + (i + 1) + '.' + (j + 1), x, y: j === 0 ? 3 : .125, contactMm: 1.05, drillMm: 0, net, layers: [front],
  })))
  return boardDesignSchema.parse({
    name: 'PDB', sourceSha256: '0'.repeat(64), widthMm: 20, heightMm: 14, thicknessMm: 1.6,
    silkscreen: [], warnings: [], components: [], unsupportedNets: [], pads,
    layers: [{ name: front, zMm: .0175, copperUm: 35 }, { name: back, zMm: 1.565, copperUm: 70 }],
    tracks: [track(positive, 0, 3, 1, 3), track(positive, 1, 3, 3, 3, back), track(positive, 3, 3, 4, 3),
      track(negative, 0, .125, 4, .125)],
    vias: [1, 3].map(x => ({ net: positive, x, y: 3, diameterMm: 1.2, drillMm: .4, layers: [front, back] })),
  })
}

function solve(b: BoardDesign, options?: Partial<BoardPowerCase>) {
  const result = calculateBoardPower(b, { ...study, ...options })
  if (!result.ok) throw Error(result.problem)
  return result
}
function reject(b: BoardDesign, reason: RegExp, options?: Partial<BoardPowerCase>) {
  expect(calculateBoardPower(b, { ...study, ...options })).toEqual({ ok: false, problem: expect.stringMatching(reason) })
}

function strip() {
  const b = board()
  b.tracks.pop()
  b.pours = [{ net: negative, layer: front, outer: [[0, 0], [4, 0], [4, .25], [0, .25]], holes: [] }]
  return b
}

describe('DC network from imported foil depths, through holes and saved fills', () => {
  it('balances both rails and uses measured foil and annular barrel cross sections', () => {
    const b = board()
    const result = solve(b, { useStackCopper: true, copperUm: NaN })
    const barrel = .001 / 58 * 1.5475 / (Math.PI * .025 * (.4 - .025))
    const vbat = .001 / 58 * (2 / .035 + 2 / .07) + 2 * barrel
    const gnd = .001 / 58 * 4 / .035
    expect(result.loads[0]!.positiveDropV).toBeCloseTo(10 * vbat, 11)
    expect(result.loads[0]!.returnDropV).toBeCloseTo(10 * gnd, 11)
    expect(result.copperLossW).toBeCloseTo(100 * (vbat + gnd), 11)
    expect(result.bottleneck.kind).toBe('via')
    expect(result.bottleneck.resistanceMohm).toBeCloseTo(1000 * barrel, 10)
    expect(solve(b).copperLossW).toBeGreaterThan(result.copperLossW)
    delete b.layers![0]!.copperUm
    reject(b, /thickness/, { useStackCopper: true })
  })

  it('splits current along parallel routes including the actual vias', () => {
    const b = board()
    b.tracks.push(track(positive, 1, 3, 3, 3))
    const result = solve(b)
    const bypass = result.segments.find(s => s.trackId === 4)!
    const through = result.segments.find(s => s.trackId === 1)!
    const vias = result.segments.filter(s => s.kind === 'via')
    expect(vias).toHaveLength(2)
    expect(bypass.currentA + through.currentA).toBeCloseTo(10, 10)
    expect(through.currentA).toBeLessThan(bypass.currentA)
    expect(bypass.dropV).toBeCloseTo(through.dropV + 2 * vias[0]!.dropV, 10)
    expect(result.deliveredW + result.copperLossW).toBeCloseTo(160, 10)
  })

  it('applies the user-selected contact side to plated pads only', () => {
    const b = board()
    for (const p of b.pads.filter(p => p.net === negative)) {
      p.layers.push(back)
      p.drillMm = .6
    }
    const top = solve(b), bottom = solve(b, { terminalLayer: back })
    expect(bottom.segments.filter(s => s.kind === 'pad')).toHaveLength(2)
    const r = .001 / 58 * 1.5475 / (Math.PI * .025 * (.6 - .025))
    expect(bottom.copperLossW - top.copperLossW).toBeCloseTo(200 * r, 11)
  })

  it('reproduces the exact 12-square strip with no double counting of an overlapping trace', () => {
    const b = strip()
    // Both pitches resolve the equipotential faces at x = 0.5 and 3.5.
    const result = solve(b)
    expect(result.mesh!.relativeChange).toBeLessThan(1e-9)
    expect(result.mesh!.pitchMm).toBe(.0625)
    expect(result.loads[0]!.returnDropV).toBeCloseTo(10 * .001 / 58 * 12 / .035, 10)
    b.tracks.push(track(negative, 0, .125, 4, .125, front, .25))
    expect(solve(b).copperLossW).toBeCloseTo(result.copperLossW, 10)
  })

  it('preserves a sub-cell cut across a strip and limits unresolved or excessive grids', () => {
    const b = strip()
    b.pours![0]!.holes.push([[1.95, .001], [1.96, .001], [1.96, .249], [1.95, .249]])
    reject(b, /Disconnected/)
    reject(strip(), /unresolved|Disconnected/, { sheetPitchMm: 1 })
    reject(strip(), /pitch/, { sheetPitchMm: 0 })
    b.pours![0]!.outer = [[0, 0], [200, 0], [200, 200], [0, 200]]
    reject(b, /mesh too large|budget/)
  })

  it('withholds results for impossible plating, open barrels, invalid stackups and wrong terminals', () => {
    reject(board(), /plating/, { platingUm: undefined })
    reject(board(), /plating/, { platingUm: 200 })
    const b = board()
    b.vias!.pop()
    reject(b, /Disconnected/)
    reject(board(), /terminal layer/, { loads: [{ positivePad: 'J2.2', returnPad: 'J2.1', currentA: 10 }] })
    const bad = board()
    bad.layers!.reverse()
    reject(bad, /depths/)
    delete bad.layers
    reject(bad, /stackup/)
  })
})
