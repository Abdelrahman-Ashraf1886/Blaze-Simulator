import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { BoardDesign } from '../../electron/ipc/board'
import { validPorts } from '../../src/domain/board-matrix'
import { saveAssemblySchema } from '../../electron/ipc/schemas'
import { steadyPorts, studyWithPorts } from '../../src/domain/board-ports'
import { calculateBoardPower, type BoardPowerCase } from '../../src/domain/board-power'
import { IDEAL_MAP } from '../../src/domain/propulsion'

const pad = (id: string, net: string, x: number, y: number) => ({ id, net, x, y, layers: ['F.Cu'] })
const track = (net: string, x1: number, y1: number, x2: number, y2: number) =>
  ({ net, x1, y1, x2, y2, widthMm: 2, layer: 'F.Cu', lengthMm: Math.hypot(x2 - x1, y2 - y1) })
const board: BoardDesign = {
  name: 'two outputs', widthMm: 40, heightMm: 20, thicknessMm: 1.6, warnings: [], components: [], unsupportedNets: [],
  sourceSha256: '0'.repeat(64), silkscreen: [],
  pads: [pad('in+', 'VBAT', -15, 3), pad('in-', 'GND', -15, -3), pad('a+', 'VBAT', 15, 3),
    pad('a-', 'GND', 15, -3), pad('b+', 'VBAT', 0, 8), pad('b-', 'GND', 0, -8)],
  tracks: ['VBAT', 'GND'].flatMap((net, i) => {
    const s = i ? -1 : 1
    return [track(net, -15, s*3, 0, s*3), track(net, 0, s*3, 15, s*3), track(net, 0, s*3, 0, s*8)]
  }),
}
const loads = [{ positivePad: 'a+', returnPad: 'a-', currentA: 10 }, { positivePad: 'b+', returnPad: 'b-', currentA: 4 }]
const study: BoardPowerCase = { positivePad: 'in+', returnPad: 'in-', voltageV: 12, tempC: 20, copperUm: 35, loads }

it('extracts both shared trunks and independently reproduces a different loading', () => {
  for (const b of [board, { ...board, layers: [{ name: 'F.Cu', zMm: 0 }] }]) {
    const result = studyWithPorts(b, study)
    if (!result.portsOhm) throw Error(JSON.stringify(result))
    const z = result.portsOhm
    // 15 mm shared copper on each rail plus 15 or 5 mm per branch.
    const r = 0.015 / (58 * 2 * 0.035)
    expect(z[0]![0]).toBeCloseTo(4 * r, 11)
    expect(z[1]![1]).toBeCloseTo((2 + 2/3) * r, 11)
    expect(z[0]![1]).toBeCloseTo(2 * r, 11)
    expect(z[0]![1]).toBe(z[1]![0])
    const amps = [1, 13]
    const actual = calculateBoardPower(b, { ...study, loads: loads.map((l, i) => ({ ...l, currentA: amps[i]! })) })
    if (!actual.ok) throw Error(actual.problem)
    const drops = z.map(row => row.reduce((u, x, j) => u + x * amps[j]!, 0))
    expect(actual.copperLossW).toBeCloseTo(drops[0]! + 13 * drops[1]!, 10)
    expect(actual.loads[0]!.voltageV).toBeCloseTo(12 - drops[0]!, 10)
    expect(actual.loads[1]!.voltageV).toBeCloseTo(12 - drops[1]!, 10)
  }
})

it('preserves the DC study while refusing duplicate ports or a converter for flight', () => {
  const same = studyWithPorts(board, { ...study, loads: [loads[0]!, loads[0]!] })
  expect(same.ok).toBe(true)
  expect(same.portsError).toMatch(/distinct/)
  expect(same.portsOhm).toBeUndefined()
  const converter = studyWithPorts(board, { ...study, converter: { inputVoltageV: 16, efficiencyPct: 91 } })
  expect(converter.ok).toBe(true)
  expect(converter.portsOhm).toBeUndefined()
})

it('validates reciprocal, passive matrices and one output per mount at the persistence boundary', () => {
  const schema = saveAssemblySchema.shape.boardFeed
  const feed = {
    partId: '45b89c86-827b-482b-8f54-8fe730575aea', assetId: 'a'.repeat(64), tempC: 20,
    positivePad: 'in+', returnPad: 'in-', portsOhm: [[.02, .005], [.005, .03]],
    outputs: loads.map(({ positivePad, returnPad }, i) => ({ positivePad, returnPad, mountId: `motor-${i+1}` })),
  }
  expect(schema.parse(feed)).toEqual(feed)
  expect(schema.safeParse({ ...feed, resistanceOhm: .01 }).success).toBe(false)
  expect(schema.safeParse({ ...feed, outputs: [feed.outputs[0], feed.outputs[0]] }).success).toBe(false)
  for (const z of [[[.01]], [[.01, .01], [.01, .01]], [[1, .3], [.4, 1]], [[1, -.1], [-.1, 1]], [[Infinity, 0], [0, .1]]]) {
    expect(schema.safeParse({ ...feed, portsOhm: z }).success).toBe(false)
  }
  expect(validPorts([[1,.9,.9],[.9,1,0],[.9,0,1]], 3)).toBe(false)
})

it('solves each steady ESC against the pack and both tap currents', () => {
  const model = { electrical: { kv: 100, kt: .01, resistance: .1, noLoadCurrent: .5, noLoadCondition: null },
    kQ: 1e-7, map: IDEAL_MAP }
  const z = [[.02, .005], [.005, .03]]
  const pack = { openCircuitVoltageV: 10, internalResistanceOhm: .01, capacityC: 18720 }
  const states = steadyPorts([model, model], pack, z, .8)!
  expect(states[0]!.omega).toBeGreaterThan(states[1]!.omega)
  for (const [i, s] of states.entries()) {
    const drop = states.reduce((u, m, j) => u + m.supplyCurrent * (.01 + z[i]![j]!), 0)
    expect(s.motorVoltage).toBeCloseTo(.8 * (10 - drop), 10)
    expect(s.motorVoltage).toBeCloseTo(s.omega / 100 + .1 * s.motorCurrent, 10)
  }
})

it('checks four taps measured from the KiCad fixture against 8 mm copper sections', () => {
  const file = process.env.BLAZE_QUAD_PDB ?? 'documentation/alamein/evidence/P08/quad-pdb.json'
  const input: BoardDesign = JSON.parse(readFileSync(file, 'utf8'))
  const raw = readFileSync('scripts/alamein/boards/quad-pdb.kicad_pcb', 'utf8')
  const source = process.env.BLAZE_QUAD_PDB ? raw : raw.replaceAll('\r\n', '\n')
  expect(input.sourceSha256).toBe(createHash('sha256').update(source).digest('hex'))
  const amps = [2, 3, 4, 5]
  const result = studyWithPorts(input, { ...study, voltageV: 16, positivePad: 'J1.1', returnPad: 'J1.2',
    loads: amps.map((currentA, i) => ({ positivePad: `J${i + 2}.1`, returnPad: `J${i + 2}.2`, currentA })) })
  if (!result.ok || !result.portsOhm) throw Error(JSON.stringify(result))
  const r = 2 * .008 / (58 * 2 * .035)
  for (const [i, row] of result.portsOhm.entries()) {
    row.forEach((value, j) => expect(value).toBeCloseTo(r * (1 + Math.min(i, j)), 10))
  }
  expect(result.copperLossW).toBeCloseTo(r * (14**2 + 12**2 + 9**2 + 5**2), 10)
  expect(result.loads[3]!.voltageV).toBeCloseTo(16 - r * (14 + 12 + 9 + 5), 10)
})
