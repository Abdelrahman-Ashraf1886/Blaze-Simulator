// Runs the real ArduCopter. Set BLAZE_TEST_SITL_FIRMWARE to its folder and BLAZE_TEST_PYTHON to a Python with pymavlink.
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, it } from 'vitest'
import { AutopilotStore } from '../../electron/main/autopilot-store'
import { startTwinReceiver } from '../../electron/main/engine/digital-twin'
import { WindowsSitl } from '../../electron/main/windows-sitl'
import type { Profile } from '../../electron/ipc/firmware'

const firmware = process.env.BLAZE_TEST_SITL_FIRMWARE
const python = process.env.BLAZE_TEST_PYTHON
const engine = resolve(process.env.BLAZE_TEST_ENGINE ?? 'simulation-engine/target/app/drone-engine.exe')
const profile: Profile = { stack: 'ardupilot', mode: 'SITL', port: '9002', board: '' }
const fixture = JSON.parse(readFileSync('scripts/release/fixtures/self-check.json', 'utf8'))
const flightStart = { ...fixture.flight.requests[0], startPositionM: [437.76407, 99.96612, 0.021],
  environment: { ground: { friction: .65, restitution: 0 }, obstacles: [] } }
for (const field of ['type', 'controller', 'sensors', 'sampleEverySteps', 'startClearanceM']) delete flightStart[field]
const json = (gps: boolean) => JSON.stringify({ twinProjectId: 'live', twinWorldId: 'alamein-v9', motorChannels: [1, 2, 3, 4], flightStart,
  vehicleLoad: { ...fixture.vehicleLoad, type: undefined }, sensorProfile: { imu: true, compass: true, barometer: true, gps, positionEstimator: true } })

function groundStation() {
  const child = spawn(python!, ['tests/e2e/fixtures/sitl-practice.py'], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const answer = async () => {
    const line = await lines.next()
    if (line.done) throw new Error('The ground station script stopped.')
    return JSON.parse(line.value) as unknown
  }
  return { started: answer(), stop: () => child.kill(), do: (what: string, values = {}) => { child.stdin.write(JSON.stringify({ do: what, ...values }) + '\n'); return answer() } }
}

async function fly(root: string, gps: boolean, work: (sitl: WindowsSitl, gcs: ReturnType<typeof groundStation>) => Promise<void>) {
  const sitl = new WindowsSitl(join(root, 'sitl'), () => engine, () => () => {}, new AutopilotStore(join(root, 'autopilot')))
  await sitl.start(profile, json(gps))
  const gcs = groundStation()
  try {
    expect(await gcs.started).toBe('ready')
    await expect.poll(async () => (await sitl.autopilot({ type: 'state' }))?.ready, { timeout: 10_000 }).toBe(true)
    await work(sitl, gcs)
  } finally {
    gcs.stop()
    await sitl.stop()
  }
}

it.runIf(firmware && python)('keeps the place, settings and missions, and practises failures with the real ArduCopter', async () => {
  const root = mkdtempSync(join(tmpdir(), 'blaze-live-'))
  const twin = startTwinReceiver()
  cpSync(firmware!, join(root, 'sitl', 'arducopter-7881f75'), { recursive: true })
  try {
    await fly(root, true, async (sitl, gcs) => {
      const steps: Record<string, unknown> = {}
      steps.set = await gcs.do('put', { name: 'AUTO_OPTIONS', value: 7 })
      // The fixture's pack rests at 10 V, below ArduPilot's default limit.
      await gcs.do('put', { name: 'BATT_LOW_VOLT', value: 9 })
      steps.ready = await gcs.do('ready', { seconds: 60 })
      const at = await gcs.do('position', { seconds: 20 }) as { lat: number; lon: number; alt: number }
      console.log('position', at)
      expect(at.lat).toBeCloseTo(30.82928, 4)
      expect(at.lon).toBeCloseTo(28.88473, 4)
      const square = [[16, 0, 0, 0], [22, 0, 0, 10], [16, 308_295_000, 288_850_000, 10], [21, 308_295_000, 288_850_000, 0]]
      steps.upload = await gcs.do('upload', { items: square })
      expect((await sitl.autopilot({ type: 'saveMission', name: 'Square' }))!.missions).toMatchObject([{ name: 'Square', waypoints: 3 }])
      steps.cleared = await gcs.do('upload', { items: [square[0]] })
      const { missions } = (await sitl.autopilot({ type: 'state' }))!
      await sitl.autopilot({ type: 'loadMission', id: missions[0]!.id })
      steps.loaded = await gcs.do('count')
      steps.idle = await gcs.do('beat')
      steps.guided = await gcs.do('mode', { mode: 4 })
      steps.armed = await gcs.do('arm')
      steps.up = await gcs.do('takeoff', { height: 8 })
      expect(steps, String(await gcs.do('texts'))).toMatchObject({ armed: true, up: { up: expect.any(Number) } })
      await expect(sitl.autopilot({ type: 'loadMission', id: missions[0]!.id })).rejects.toThrow(/disarm/)
      await sitl.autopilot({ type: 'failure', kind: 'gps', failed: true })
      steps.gpsLost = await gcs.do('wait-mode', { modes: [9], seconds: 30 })
      steps.note = await gcs.do('wait-text', { text: 'Blaze practice: GPS failed', seconds: 5 })
      await sitl.autopilot({ type: 'failure', kind: 'motor', motor: 1, failed: true })
      // The physics stream tells what really happened, whatever ArduCopter makes of it.
      let fastestFall = 0
      let frontRightRpm = Infinity
      for (const end = Date.now() + 3_000; Date.now() < end; await new Promise((done) => setTimeout(done, 30))) {
        const frame = twin.read('live')
        if (!frame.ok || !frame.data) throw new Error('No physics frame.')
        fastestFall = Math.max(fastestFall, -frame.data.diagnostic.state.linearVelocityMps[2])
        frontRightRpm = Math.min(frontRightRpm, frame.data.diagnostic.motors[0]!.rpm)
      }
      steps.fastestFall = fastestFall
      steps.frontRightRpm = frontRightRpm
      console.log(steps, await gcs.do('texts'))
      expect(steps).toMatchObject({ set: 7, ready: true, upload: 0, loaded: 4, idle: { armed: false }, guided: true, armed: true, gpsLost: 9, note: true })
      expect(fastestFall).toBeGreaterThan(3) // Land descends at 0.5 to 1.5 m/s.
      expect(frontRightRpm).toBeLessThan(500)
    })
    await fly(root, true, async (sitl, gcs) => {
      const steps: Record<string, unknown> = { kept: await gcs.do('get', { name: 'AUTO_OPTIONS' }), gps: await gcs.do('get', { name: 'SIM_GPS1_ENABLE' }) }
      expect((await sitl.autopilot({ type: 'state' }))!.failures).toEqual([])
      steps.ready = await gcs.do('ready', { seconds: 60 })
      steps.guided = await gcs.do('mode', { mode: 4 })
      steps.armed = await gcs.do('arm')
      steps.up = await gcs.do('takeoff', { height: 8 })
      expect(steps, String(await gcs.do('texts'))).toMatchObject({ armed: true, up: { up: expect.any(Number) } })
      await sitl.autopilot({ type: 'failure', kind: 'radio', failed: true })
      steps.radioLost = await gcs.do('wait-mode', { modes: [6, 9, 21], seconds: 20 })
      console.log(steps, await gcs.do('texts'))
      expect(steps).toMatchObject({ kept: 7, gps: 1, armed: true })
      expect(steps.radioLost).not.toBeNull()
    })
    await fly(root, false, async (sitl, gcs) => {
      expect(await gcs.do('get', { name: 'BATT_LOW_VOLT' })).toBe(9)
      await expect(sitl.autopilot({ type: 'failure', kind: 'gps', failed: true })).rejects.toThrow(/no GPS/)
      const { missions } = (await sitl.autopilot({ type: 'state' }))!
      await sitl.autopilot({ type: 'loadMission', id: missions[0]!.id })
      const steps = { ready: await gcs.do('ready', { seconds: 20 }), auto: await gcs.do('mode', { mode: 3, seconds: 5 }), guided: await gcs.do('mode', { mode: 4, seconds: 5 }), armed: await gcs.do('arm', { seconds: 8 }), beat: await gcs.do('beat') }
      console.log(steps, await gcs.do('texts'))
      expect(steps).toMatchObject({ ready: false, armed: false })
    })
  } finally {
    twin.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
}, 400_000)
