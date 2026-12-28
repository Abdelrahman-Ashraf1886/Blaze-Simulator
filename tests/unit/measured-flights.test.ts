import { describe, expect, it } from 'vitest'
import { extremaBuckets } from '../../electron/main/measured/extrema'
import { unknownFact, type AircraftIdentity } from '../../src/domain/aircraft-identity'
import { comparablePairs, recordingWorld } from '../../src/domain/measured-pairs'
import { aircraftDifferences, aircraftUnknowns, axisTicks, graphSegments } from '../../src/features/telemetry/measured-format'

describe('Measured flights', () => {
  it('describes changes and unknown facts in plain words', () => {
    const before = { battery: unknownFact('Missing') } as AircraftIdentity
    const after = { ...before, battery: [{ name: 'New pack', manufacturer: 'Vinci', category: 'battery', specs: {} }] }
    expect(aircraftDifferences(after, before)).toEqual(['Battery changed'])
    expect(aircraftDifferences(after, after)).toEqual([])
    expect(aircraftUnknowns(before)).toEqual(['Battery'])
    const changedPack = { ...after.battery[0]!, specs: { internalResistance: unknownFact('Missing') } }
    expect(aircraftUnknowns({ ...before, battery: [changedPack] })).toEqual(['Battery: internal resistance'])
    const pack = { kind: 'battery', component: after.battery[0] } as AircraftIdentity['parts'][number]
    expect(aircraftDifferences(
      { ...before, battery: [changedPack], parts: [{ ...pack, component: changedPack }] },
      { ...after, parts: [pack] },
    )).toEqual(['Battery changed'])
  })

  it.each([
    [0.0000011, 0.0000089, ['2e-6', '4e-6', '6e-6', '8e-6']],
    [1100000, 8900000, ['2e6', '4e6', '6e6', '8e6']],
    [-0.91, -0.12, ['-0.8', '-0.6', '-0.4', '-0.2']],
  ] as const)('uses round ticks inside %s to %s', (from, to, labels) => {
    expect(axisTicks(from, to).map((tick) => tick.label)).toEqual(labels)
    expect(axisTicks(from, to).every(({ value }) => from <= value && value <= to)).toBe(true)
  })

  it('matches quantity, unit and frame against available numeric run channels', () => {
    const header = { channels: [{ name: 'pack.voltage', unit: 'V', label: 'Pack voltage' }] }
    const voltage = { name: 'voltage', quantity: 'pack.voltage', unit: 'V', frame: 'Held throttle', samples: 5 }
    expect(comparablePairs([voltage, { ...voltage, unit: 'A' }, { ...voltage, frame: 'Scalar' },
      { ...voltage, quantity: 'board.busVoltage' }, { ...voltage, samples: 0 }], header))
      .toEqual([{ measured: voltage, recording: header.channels[0] }])
  })

  it('uses explicitly recorded axes and leaves unspecified axes open', () => {
    expect(recordingWorld({ startRequest: '{"worldFrame":"map_enu"}' })).toBe('enu')
    expect(recordingWorld({ startRequest: '{"worldConvention":"north-west-up"}' })).toBe('north-west-up')
    expect(recordingWorld({ startRequest: '{"worldId":"alamein"}' })).toBe('enu')
    expect(recordingWorld({ startRequest: '{"worldId":"warehouse"}' })).toBe('north-west-up')
    expect(recordingWorld({ startRequest: '{"worldId":"unknown"}' })).toBeUndefined()
    expect(recordingWorld({ startRequest: '{}' })).toBeUndefined()
  })

  it('breaks paths at gaps and clock resets without reordering points', () => {
    const points = [0, 1, 3, 4, 0, 1].map((timeS, i) => ({ timeS, segment: Number(i >= 4) }))
    const gaps = [{ fromS: 1, toS: 3, segment: 0, reason: 'Gap' }]
    expect(graphSegments(points, gaps).map((segment) => segment.map(({ timeS }) => timeS)))
      .toEqual([[0, 1], [3, 4], [0, 1]])
  })

  it('retains brief trace extrema and the largest error independently', () => {
    const points = Array.from({ length: 50 }, (_, i) => ({
      i, measured: i === 7 ? 11 : i === 17 ? -9 : i === 23 ? 10 : 0,
      simulated: i === 7 ? 11 : i === 17 ? -9 : i === 23 ? -8 : 0,
    }))
    const picked = extremaBuckets(points, 5, [(p) => p.measured, (p) => p.simulated], (p) => Math.abs(p.simulated - p.measured))
    expect(picked.map(({ i }) => i)).toEqual([0, 7, 17, 23, 49])
    expect(extremaBuckets(points, 1, [(p) => p.measured], (p) => Math.abs(p.simulated - p.measured))).toEqual([points[23]])
  })
})
