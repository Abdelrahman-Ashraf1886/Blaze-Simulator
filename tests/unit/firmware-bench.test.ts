import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer } from 'node:net'
import { expect, it, vi } from 'vitest'
import { FirmwareBench } from '../../electron/main/firmware-bench'
import { benchRecord, planBench, quadChannels, type Profile } from '../../electron/ipc/firmware'

const model = JSON.parse(readFileSync('scripts/release/fixtures/self-check.json', 'utf8'))
const motors = model.vehicleLoad.vehicle.motors
const profile: Profile = { stack: 'px4', mode: 'SITL', port: '4560', board: '' }
const sensors = { imu: true, gps: true, barometer: true, compass: true, positionEstimator: true }
const input = { twinWorldId: 'alamein', vehicleLoad: model.vehicleLoad, sensorProfile: sensors }

it('assigns Quad X channels from geometry and rotation instead of part order', () => {
  expect(quadChannels([...motors].reverse())).toEqual([4, 3, 2, 1])
  expect(quadChannels([...motors.slice(0, 3), motors[0]])).toBeNull()
  expect(quadChannels([{ ...motors[0], spin: 'cw' }, ...motors.slice(1)])).toBeNull()
  expect(quadChannels([{ position: [0, 1], spin: 'ccw' }, ...motors.slice(1)])).toBeNull()
})

it('keeps device names, hardware and reserved sockets out of the desktop launcher', () => {
  for (const port of ['0', '900', '1234 --help', '0.0.0.0:4560', '65536', '-1', '']) {
    expect(typeof planBench({ ...profile, port }, input)).toBe('string')
  }
  const bench = new FirmwareBench(() => { throw new Error('Should never spawn') })
  for (const patch of [{ mode: 'HITL', board: 'test' }, { stack: 'inav' }, { binary: 'other' }]) {
    expect(() => bench.start({ ...profile, ...patch }, JSON.stringify(input))).toThrow()
    expect(bench.status().running).toBe(false)
  }
})

it('distinguishes IMU-only host builds from PX4 navigation and native idle probes', () => {
  const imu = { ...input, sensorProfile: { ...sensors, gps: false } }
  expect(planBench(profile, imu)).toMatch(/five sensors/)
  expect(planBench(profile, { ...input, twinWorldId: 'warehouse' })).toMatch(/Alamein/)
  expect(planBench({ ...profile, stack: 'inav' }, input)).toMatch(/Disarmed/)
  expect(planBench({ ...profile, stack: 'betaflight' }, input)).toMatch(/Disarmed/)
  expect(planBench({ ...profile, stack: 'ardupilot' }, input)).toMatch(/Windows/)
  expect(planBench({ ...profile, stack: 'esp32' }, imu)).toMatchObject({ adapter: 'custom-sitl' })
  expect(planBench(profile, input)).toMatchObject({ adapter: 'px4-sitl', endpoint: '127.0.0.1:4560' })
  expect(planBench(profile, input)).toMatchObject({ sensorSuite: { mode: 'receiver' } })
  expect(planBench({ ...profile, rtk: true }, input)).toMatchObject({ sensorSuite: { mode: 'rtk' } })
})

const exe = resolve('simulation-engine/target/app/drone-engine' + (process.platform === 'win32' ? '.exe' : ''))
it.runIf(existsSync(exe))('starts both real listeners exclusively and releases their port on stop', async () => {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('No ephemeral port')
  const port = String(address.port)
  await new Promise<void>((done) => server.close(() => done()))
  const bench = new FirmwareBench(() => exe)
  const flightStart = { ...model.flight.requests[0], startClearanceM: 0,
    environment: { ground: { friction: .65, restitution: 0 }, obstacles: [] } }
  for (const field of ['type', 'controller', 'sensors', 'sampleEverySteps', 'startPositionM']) delete flightStart[field]
  const json = JSON.stringify({ ...input, vehicleLoad: { ...input.vehicleLoad, type: undefined }, flightStart })
  for (const stack of ['custom', 'px4']) {
    try {
      bench.start({ ...profile, port, stack }, json)
      await vi.waitFor(() => expect(bench.status().message).toContain('127.0.0.1:' + port), { timeout: 3000 })
      expect(() => bench.start(profile, json)).toThrow(/Stop/)
    } finally {
      expect((await bench.stop()).running).toBe(false)
    }
  }
})

it('records slow sensor capabilities, controller ownership and build independently of board', () => {
  const target: Profile = { ...profile, stack: 'custom', build: 'bench-02', board: 'ESP32', auxiliary: true }
  const plan = planBench(target, input)
  if (typeof plan === 'string') throw Error(plan)
  expect(benchRecord(target, input, plan)).toMatchObject({
    stack: 'custom', target: 'ESP32', declaredBuild: 'bench-02', mixing: 'External firmware',
    sensors: { imu: true, pressure: true, range: true, compass: true, gnss: true },
  })
  expect(typeof planBench({ ...profile, auxiliary: true }, input)).toBe('string')
})
