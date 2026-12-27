import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { autopilotProfileSchema, WindowsSitl } from '../../electron/main/windows-sitl'
import { AutopilotStore } from '../../electron/main/autopilot-store'
import { benchRecord, firmware, planAutopilot, quadChannels, type Profile, type Stack } from '../../electron/ipc/firmware'
import { loadProgress } from '../../src/features/flight/load-progress'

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

it('says what is missing before a software autopilot can fly', () => {
  for (const port of ['0', '900', '1234 --help', '0.0.0.0:4560', '65536', '-1', '']) {
    expect(planAutopilot({ ...profile, port }, input)).toMatch(/TCP port/)
  }
  const imuOnly = { ...input, sensorProfile: { ...sensors, gps: false } }
  expect(planAutopilot(profile)).toMatch(/missing flight values/)
  expect(planAutopilot(profile, imuOnly)).toMatch(/every sensor/)
  expect(planAutopilot(profile, { ...input, sensorProfile: { ...sensors, imu: false } })).toMatch(/IMU/)
  expect(planAutopilot({ ...profile, stack: 'inav' }, input)).toMatch(/cannot fly in the app yet/)
  expect(planAutopilot({ ...profile, stack: 'betaflight' }, input)).toMatch(/cannot fly in the app yet/)
  expect(planAutopilot({ ...profile, stack: 'esp32' }, { ...input, twinWorldId: 'forest' })).toMatch(/Alamein/)
  expect(planAutopilot({ ...profile, stack: 'ardupilot' }, input, false)).toMatch(/Windows/)
})

it('picks the engine adapter and sensors for each flight stack and world', () => {
  expect(planAutopilot(profile, input)).toMatchObject({ adapter: 'px4-sitl', endpoint: '127.0.0.1:4560', sensorSuite: { mode: 'receiver' }, args: ['--pace-px4'] })
  expect(planAutopilot({ ...profile, rtk: true }, { ...input, twinWorldId: 'alamein-v9' })).toMatchObject({ sensorSuite: { mode: 'rtk' } })
  expect(planAutopilot(profile, { ...input, twinWorldId: 'forest' })).not.toHaveProperty('sensorSuite')
  expect(planAutopilot({ ...profile, stack: 'esp32' }, { ...input, sensorProfile: { ...sensors, gps: false } })).toMatchObject({ adapter: 'custom-sitl', sensorSuite: { mode: 'calibrated' } })
  expect(planAutopilot({ ...profile, stack: 'ardupilot', port: firmware.ardupilot.port }, input)).toMatchObject({ adapter: 'ardupilot-sitl', endpoint: '127.0.0.1:9002' })
})

it('opens a real board only with a plain device name and the propellers off', () => {
  const plan = (stack: Stack, port: string, propellersOff = true) => planAutopilot({ ...profile, mode: 'HITL', stack, port, propellersOff }, input)
  expect(plan('px4', 'COM3')).toMatchObject({ adapter: 'px4-hitl', endpoint: 'COM3:921600', args: [] })
  expect(plan('px4', '/dev/ttyACM0:57600')).toMatchObject({ endpoint: '/dev/ttyACM0:57600' })
  expect(plan('custom', 'COM12')).toMatchObject({ adapter: 'custom-hitl', endpoint: 'COM12', args: ['--isolated-bench'] })
  expect(plan('ardupilot', '192.168.10.20:9002')).toMatchObject({ adapter: 'ardupilot-hitl', args: ['--sensor-profile-applied'] })
  for (const port of ['', 'COM', 'COM3 --help', '--help', '../COM3', '\\\\.\\C:', 'C:\\file', 'COM3:1:2']) expect(plan('px4', port)).toMatch(/serial port/)
  for (const port of ['COM3', '192.168.10.20', '300.1.1.1:9002', '192.168.10.20:80']) expect(plan('ardupilot', port)).toMatch(/address/)
  for (const stack of ['px4', 'custom'] as const) expect(plan(stack, 'COM3', false)).toMatch(/propellers off/)
  expect(plan('ardupilot', '192.168.10.20:9002', false)).toMatch(/propellers off/)
})

it('refuses an unsafe or unknown choice in the main process before starting a program', async () => {
  const sitl = new WindowsSitl(tmpdir(), () => { throw new Error('Should never spawn') }, () => () => {}, new AutopilotStore(tmpdir()))
  for (const patch of [{ mode: 'HITL', port: 'COM3' }, { stack: 'inav' }, { port: '80' }] as Partial<Profile>[]) {
    await expect(sitl.start({ ...profile, ...patch }, JSON.stringify(input))).rejects.not.toThrow(/never spawn/)
    expect(sitl.status().running).toBe(false)
  }
  expect(autopilotProfileSchema.safeParse({ ...profile, binary: 'other' }).success).toBe(false)
})

const exe = resolve('simulation-engine/target/app/drone-engine' + (process.platform === 'win32' ? '.exe' : ''))
it.runIf(existsSync(exe))('opens both real listeners one at a time, keeps a record and frees the port on stop', async () => {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('No ephemeral port')
  const port = String(address.port)
  await new Promise<void>((done) => server.close(() => done()))
  const root = await mkdtemp(join(tmpdir(), 'blaze-link-'))
  const sitl = new WindowsSitl(root, () => exe, () => () => {}, new AutopilotStore(join(root, 'autopilot')))
  const flightStart = { ...model.flight.requests[0], startClearanceM: 0,
    environment: { ground: { friction: .65, restitution: 0 }, obstacles: [] } }
  for (const field of ['type', 'controller', 'sensors', 'sampleEverySteps', 'startPositionM']) delete flightStart[field]
  const json = JSON.stringify({ ...input, twinProjectId: 'link-test', vehicleLoad: { ...input.vehicleLoad, type: undefined }, flightStart })
  try {
    for (const stack of ['custom', 'px4'] as const) {
      await sitl.start({ ...profile, port, stack }, json)
      expect(sitl.status()).toMatchObject({ running: true, error: undefined })
      await expect(sitl.start({ ...profile, port }, json)).rejects.toThrow(/already running/)
      await sitl.stop()
      expect(sitl.status().running).toBe(false)
      // The port is free again.
      await vi.waitFor(() => new Promise<void>((done, fail) => connect(+port, '127.0.0.1').once('error', () => done()).once('connect', () => fail(new Error('Still open')))), { timeout: 3000 })
    }
    await vi.waitFor(async () => {
      const files = await readdir(join(root, 'records'))
      const records = await Promise.all(files.map(async (file) => JSON.parse(await readFile(join(root, 'records', file), 'utf8'))))
      expect(records.map(({ stack, state }) => [stack, state]).sort()).toEqual([['custom', 'closed'], ['px4', 'closed']])
    }, { timeout: 3000 })
  } finally {
    await sitl.stop()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}, 20_000)

it('records slow sensor capabilities, controller ownership and build independently of board', () => {
  const target: Profile = { ...profile, stack: 'custom', build: 'bench-02', board: 'ESP32', auxiliary: true }
  const plan = planAutopilot(target, input)
  if (typeof plan === 'string') throw Error(plan)
  expect(benchRecord(target, input, plan)).toMatchObject({
    stack: 'custom', target: 'ESP32', declaredBuild: 'bench-02', mixing: 'External firmware',
    sensors: { imu: true, pressure: true, range: true, compass: true, gnss: true },
  })
})

it('moves the loading bar at the pace of the last load and never fills it early', () => {
  expect(loadProgress(0, 20)).toBe(0)
  expect(loadProgress(20, 20)).toBeCloseTo(0.9, 2)
  expect(loadProgress(10, 20)).toBeGreaterThan(0.5)
  expect(loadProgress(10_000, 20)).toBeLessThan(1)
})
