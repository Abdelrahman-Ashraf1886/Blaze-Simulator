import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseMeasuredCsv } from '../../src/domain/measured-csv'
import { BODY_FRAME, QUATERNION_FRAME, WORLD_FRAME, type TraceChannel } from '../../src/domain/measured-log'
import { telemetryCsv } from '../../src/domain/telemetry-csv'
import { compareTraces } from '../../src/domain/trace-compare'
import { parseUlog } from '../../src/domain/ulog'

const header = Buffer.from([0x55, 0x4c, 0x6f, 0x67, 1, 0x12, 0x35, 1, 0, 0, 0, 0, 0, 0, 0, 0])
function message(type: string, payload: string | Buffer): Buffer {
  const body = Buffer.from(payload)
  const prefix = Buffer.alloc(3)
  prefix.writeUInt16LE(body.length)
  prefix[2] = type.charCodeAt(0)
  return Buffer.concat([prefix, body])
}
function subscription(topic: string, id: number, instance = 0) {
  const prefix = Buffer.from([instance, 0, 0])
  prefix.writeUInt16LE(id, 1)
  return message('A', Buffer.concat([prefix, Buffer.from(topic)]))
}
function data(id: number, us: number, size: number, fields: (body: Buffer) => void) {
  const body = Buffer.alloc(10 + size)
  body.writeUInt16LE(id)
  body.writeBigUInt64LE(BigInt(us), 2)
  fields(body.subarray(10))
  return message('D', body)
}
function local(us: number, valid = true, resets = 0) {
  return data(1, us, 36, (body) => {
    body.writeFloatLE(1234, 0)
    body.writeFloatLE(5678, 5)
    for (const [i, value] of [1, 2, 3, 4, 5, 6].entries()) body.writeFloatLE(value, 10 + 4 * i)
    body[34] = Number(valid)
    body[35] = resets
  })
}
const attitude = (us: number, id = 2) => data(id, us, 17, (body) => body.writeFloatLE(1))
const nested = message('F', 'nested:float scalar;uint8_t[1] _padding0;')
const formats = [
  message('F', 'vehicle_local_position:uint64_t timestamp;nested[2] nested_field;float x;float y;float z;float vx;float vy;float vz;bool xy_valid;uint8_t xy_reset_counter;'),
  nested,
  message('F', 'vehicle_attitude:uint64_t timestamp;float[4] q;uint8_t quat_reset_counter;uint8_t[7] _padding0;'),
  message('F', 'sensor_combined:uint64_t timestamp;float[3] gyro_rad;float[3] accelerometer_m_s2;'),
  subscription('vehicle_local_position', 1), subscription('vehicle_attitude', 2),
  subscription('vehicle_attitude', 3, 1), subscription('sensor_combined', 4),
]
const csv = (text: string, requiredChannels?: string[]) => parseMeasuredCsv(Buffer.from(text), { requiredChannels })

describe('bounded PX4 ULog import', () => {
  it('converts nested layouts, padded arrays, multi-instance attitude and FRD/NED frames', () => {
    const sensor = data(4, 1_000_200, 24, (body) => {
      for (const [i, value] of [1, 2, 3, 4, 5, 6].entries()) body.writeFloatLE(value, i * 4)
    })
    const { log } = parseUlog(Buffer.concat([header, ...formats, local(1_000_000), attitude(1_000_100), attitude(1_000_150, 3), sensor]))
    const channel = (name: string) => log.channels.find((c) => c.name === name)!
    expect(log.clock).toEqual({ startTimestamp: 1_000_000, unit: 'µs' })
    expect(channel('state.position.x')).toMatchObject({ class: 'estimated', frame: WORLD_FRAME, source: { field: 'y' }, samples: [{ timeS: 0, value: 2 }] })
    expect(channel('state.position.y').samples[0]!.value).toBe(1)
    expect(channel('state.position.z').samples[0]!.value).toBe(-3)
    expect(channel('state.velocity.y').samples[0]!.value).toBe(4)
    expect(channel('state.quaternion.z')).toMatchObject({ frame: QUATERNION_FRAME, samples: [{ timeS: 0.0001, value: Math.SQRT1_2 }] })
    expect(channel('state.quaternion.w').samples[0]!.value).toBe(Math.SQRT1_2)
    expect(channel('state.quaternion.w@1').source.instance).toBe(1)
    expect(channel('sensor.gyro.y')).toMatchObject({ class: 'measured', frame: BODY_FRAME, samples: [{ value: -2 }] })
    expect(channel('sensor.accelerometer.z').samples[0]!.value).toBe(-6)
    const legacy = parseUlog(Buffer.concat([header, ...formats, local(1), attitude(2)]), 'north-west-up').log
    expect(legacy.channels.find(({ name }) => name === 'state.position.y')?.samples[0]?.value).toBe(-2)
    expect(legacy.channels.find(({ name }) => name === 'state.quaternion.w')?.samples[0]?.value).toBe(1)
  })

  it('records dropout, invalid flags, reset counters and a backwards clock in acquisition order', () => {
    const bytes = Buffer.concat([header, ...formats, local(1_000_000), message('O', Buffer.from([100, 0])),
      local(1_100_000, false), local(1_200_000, true, 1), local(900_000, true, 1)])
    const { log } = parseUlog(bytes)
    const channel = log.channels.find(({ name }) => name === 'state.position.x')!
    expect(channel.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ fromS: 0, toS: 0.1, reason: 'PX4 logger dropout' }),
      expect.objectContaining({ fromS: 0.1, toS: 0.1, reason: 'Invalid PX4 flag: xy_valid' }),
    ]))
    expect(channel.resets.map(({ kind, timeS }) => [kind, timeS])).toEqual([['estimator', 0.2], ['clock', -0.1]])
    expect(channel.samples.map(({ timeS, segment }) => [timeS, segment])).toEqual([[0, 0], [0.2, 0], [-0.1, 1]])
  })

  it('marks non-finite and sparse sensor intervals and classifies actuator commands', () => {
    const command = message('F', 'actuator_motors:uint64_t timestamp;float[2] control;')
    const gyro = (us: number, value: number) => data(4, us, 24, (body) => body.writeFloatLE(value))
    const { log } = parseUlog(Buffer.concat([
      header, command, ...formats, subscription('actuator_motors', 5), gyro(0, 1), gyro(1_000_000, 1),
      gyro(2_000_000, 1), gyro(3_000_000, NaN), gyro(4_000_000, 1), gyro(20_000_000, 1),
      data(5, 20_000_000, 8, (body) => body.writeFloatLE(0.5)),
    ]))
    expect(log.channels.find(({ name }) => name === 'sensor.gyro.x')!.gaps).toMatchObject([
      { fromS: 3, toS: 3, reason: 'Non-finite value' },
      { fromS: 4, toS: 20, reason: 'Sample interval exceeds three median periods' },
    ])
    expect(log.channels.find(({ name }) => name === 'actuator.motor.0')).toMatchObject({ class: 'command', samples: [{ value: 0.5 }] })
  })

  it('keeps complete messages before a truncated tail and rejects malformed files', () => {
    const bytes = Buffer.concat([header, ...formats, local(1), local(2).subarray(0, 10)])
    const { log } = parseUlog(bytes)
    expect(log.diagnostics).toEqual([expect.stringMatching(/truncated.*tail/i)])
    expect(log.channels[0]!.samples).toHaveLength(1)
    expect(() => parseUlog(Buffer.alloc(20))).toThrow(/signature/)
    expect(() => parseUlog(header.subarray(0, 12))).toThrow(/truncated header/)
    expect(() => parseUlog(Buffer.concat([header, message('F', 'bad:float[999999999] x;')]))).toThrow(/array exceeds/)
    expect(() => parseUlog(Buffer.concat([header, message('F', 'bad:bad nested;')]))).toThrow(/recursive/)
    const flags = Buffer.alloc(40)
    flags[8] = 2
    expect(() => parseUlog(Buffer.concat([header, message('B', flags)]))).toThrow(/incompatibility/)
    expect(() => parseUlog(Buffer.concat([header, ...formats, data(1, 0, 2, () => {})]))).toThrow(/wrong data length/)
  })

  it('reads appended data at flagged offsets and records initial parameters before changes', () => {
    const flags = Buffer.alloc(40)
    flags[8] = 1
    const parameter = (value: number) => {
      const key = 'int32_t PARAM'
      const valueBytes = Buffer.alloc(4)
      valueBytes.writeInt32LE(value)
      return message('P', Buffer.concat([Buffer.from([key.length]), Buffer.from(key), valueBytes]))
    }
    const definition = [parameter(7), ...formats, local(1), parameter(8)]
    const partial = Buffer.from([0xff, 0xff, 0x44])
    const offset = header.length + message('B', flags).length + definition.reduce((n, part) => n + part.length, 0) + partial.length
    flags.writeBigUInt64LE(BigInt(offset), 16)
    const { log, initialParameters } = parseUlog(Buffer.concat([header, message('B', flags), ...definition, partial, local(3)]))
    expect(initialParameters).toEqual({ 'int32_t PARAM': '07000000' })
    expect(log.channels[0]!.samples.map(({ timeS }) => timeS)).toEqual([0, 0.000002])
    expect(log.diagnostics).toEqual([expect.stringMatching(/before appended data/)])
  })
})

for (const [name, min, max] of [['square', 100, 5000], ['outage', 100, 3500]] as const) {
  const path = resolve(`tests/unit/.cache/s02/${name}.ulg`)
  it.skipIf(!existsSync(path))(`real PX4 ${name} ULog (requires decompressed tests/unit/.cache/s02/${name}.ulg)`, () => {
    const { log, initialParameters } = parseUlog(readFileSync(path))
    const estimator = log.channels.find(({ name }) => name === 'state.quaternion.w')!
    expect(estimator.class).toBe('estimated')
    expect(estimator.samples.length).toBeGreaterThan(min)
    expect(estimator.samples.length).toBeLessThan(max)
    expect(log.firmware?.ver_sw).toMatch(/^[a-f0-9]{40}$/)
    expect(Object.keys(initialParameters).length).toBeGreaterThan(100)
    if (name === 'outage') expect(log.gaps.some(({ reason }) => /invalid|dropout|no 3D fix|sample interval/i.test(reason))).toBe(true)
  })
}

describe('measured CSV', () => {
  it('converts declared units, preserves NaN-free gaps and clock resets without sorting', () => {
    const { channels: [channel], clock } = csv('time [ms],state.position.x [cm; World Z-up]\n500,100\n600,\n700,200\n400,300')
    expect(clock).toEqual({ startTimestamp: 500, unit: 'ms' })
    expect(channel!.samples).toEqual([{ timeS: 0, value: 1, segment: 0 }, { timeS: 0.2, value: 2, segment: 0 }, { timeS: -0.1, value: 3, segment: 1 }])
    expect(channel!.gaps).toEqual([{ fromS: 0.1, toS: 0.1, reason: 'Empty CSV cell', segment: 0 }])
    expect(channel!.resets).toMatchObject([{ kind: 'clock', timeS: -0.1 }])
  })

  it('reads Vinci exports with a BOM, comments, vector frames and enum labels', () => {
    const exported = telemetryCsv([{ name: 'time', unit: 's' }, { name: 'state.velocity.x', unit: 'm/s' },
      { name: 'controller.mode', unit: '1' }], {
      title: 'Run', projectName: 'Build', startedAt: '2026-01-01', engineVersion: '1', finalStateHash: null, incomplete: false,
    }, { bom: true, comments: true, enumNames: true })
    const { channels } = csv(exported.header + exported.row([2, 4, 1]))
    expect(channels.map(({ name, frame, samples }) => [name, frame, samples[0]!.value])).toEqual([
      ['state.velocity.x', WORLD_FRAME, 4], ['controller.mode', 'Active controller', 1],
    ])
  })

  it.each([
    ['time [s],speed [furlong]\n1,2', /column speed, row 1.*unknown/],
    ['speed [m/s]\n2', /column time, row 1.*missing time/],
    ['time [s]\n2', /column channels, row 1.*missing required/],
    ['time [s],speed\n1,2', /column speed, row 1.*expected name/],
    ['time [s],speed [m/s]\n1,fast', /column speed, row 2.*finite number/],
    ['time [s],speed [m/s],speed [m/s]\n1,2,3', /column speed, row 1.*duplicate/],
    ['time [s],state.position.x [m]\n1,2', /column state.position.x, row 1.*requires a frame/],
  ])('rejects malformed columns and rows %#', (input, error) => expect(() => csv(input)).toThrow(error))

  it('rejects a missing requested replay channel', () => {
    expect(() => csv('time [s],speed [m/s]\n1,2', ['pack.voltage'])).toThrow(/column pack.voltage, row 1.*missing required/)
  })
})

const trace = (pairs: [number, number][], extra: Partial<TraceChannel> = {}): TraceChannel => ({
  name: 'height', frame: WORLD_FRAME, unit: 'm', samples: pairs.map(([timeS, value]) => ({ timeS, value, segment: 0 })),
  gaps: [], resets: [], ...extra,
})

describe('trace comparison', () => {
  it('applies the user offset, interpolates, and computes signed bias and error magnitudes', () => {
    const result = compareTraces(trace([[1, 10], [2, 12], [3, 14]]), trace([[0.5, 10], [1.5, 10]]), 1)
    expect(result).toMatchObject({ status: 'compared', comparedSamples: 2, usableDurationS: 1, bias: 2, rmse: Math.sqrt(5), peakError: 3 })
    expect(result.series.flat().map(({ simulated }) => simulated)).toEqual([11, 13])
  })

  it.each(['simulation', 'measured'] as const)('keeps a gap on the %s side as a plotted break', (side) => {
    const gap = { gaps: [{ fromS: 1.5, toS: 2.5, reason: 'test dropout' }] }
    const samples: [number, number][] = [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]]
    const result = compareTraces(trace(samples, side === 'simulation' ? gap : {}), trace(samples, side === 'measured' ? gap : {}), 0)
    expect(result).toMatchObject({ status: 'compared', comparedSamples: 4, usableDurationS: 2 })
    expect(result.series.map((segment) => segment.map(({ timeS }) => timeS))).toEqual([[0, 1], [3, 4]])
    expect(result.excluded.some(({ reason }) => reason.includes('test dropout'))).toBe(true)
  })

  it('interpolates and computes errors the short way round a heading wrap', () => {
    const heading = { unit: 'rad', name: 'heading' }
    const degrees = (v: number) => v * Math.PI / 180
    const result = compareTraces(trace([[0, degrees(179)], [1, degrees(-179)]], heading), trace([[0.5, degrees(-179)]], heading), 0)
    expect(result.series[0]![0]!.simulated).toBeCloseTo(Math.PI)
    if (result.status !== 'compared') throw new Error(result.status)
    expect(result.bias).toBeCloseTo(degrees(-1))
  })

  it('rejects unlike frames, units and quantities, and returns an explicit empty result outside overlap', () => {
    expect(() => compareTraces(trace([]), trace([], { frame: BODY_FRAME }), 0)).toThrow(/frame mismatch/i)
    expect(() => compareTraces(trace([]), trace([], { unit: 'rad' }), 0)).toThrow(/unit mismatch/i)
    expect(() => compareTraces(trace([]), trace([], { name: 'velocity' }), 0)).toThrow(/quantity mismatch/i)
    expect(compareTraces(trace([[0, 1]]), trace([[2, 3]]), 0)).toMatchObject({ status: 'nothing-to-compare', comparedSamples: 0, series: [] })
  })

  it('does not interpolate through an estimator reset or reuse overlapping reset clocks', () => {
    const simulated = trace([[0, 10], [1, 20]], { resets: [{ timeS: 1, kind: 'estimator', detail: 'position reset', segment: 0 }] })
    expect(compareTraces(simulated, trace([[0.5, 10]]), 0)).toMatchObject({ status: 'nothing-to-compare' })
    simulated.samples.push({ timeS: 0, value: 5, segment: 1 }, { timeS: 1, value: 15, segment: 1 })
    expect(compareTraces(simulated, trace([[0.5, 10]]), 0).excluded).toMatchObject([{ reason: 'Simulation clock segments overlap' }])
  })
})
