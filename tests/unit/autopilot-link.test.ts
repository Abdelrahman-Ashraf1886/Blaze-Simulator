import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { homeArgument } from '../../electron/ipc/firmware'
import { AutopilotLink } from '../../electron/main/autopilot-link'
import { AutopilotStore, keepsParameter, savedParameterLines, type MissionItem } from '../../electron/main/autopilot-store'
import { Decoder, encode, type Message } from '../../electron/main/mavlink'

const cleanUp: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanUp.splice(0).reverse()) await step() })

const point = (x: number, command = 16): MissionItem => ({ command, frame: 3, autocontinue: 1, params: [0, 0, 0, null], x, y: 288_801_460, z: 20 })
const heartbeat = (armed = false) => encode('HEARTBEAT', { customMode: 0, type: 2, autopilot: 3, baseMode: armed ? 128 : 0, status: 3, version: 3 }, 0, 1, 1)

/** A small ArduCopter: keeps missions and parameters, and loses the first answer to test the retry. */
async function vehicle(armed = false) {
  const lists: MissionItem[][] = [[], [], []]
  const seen: Message[] = []
  const values: Record<string, number> = {}
  let client: Socket | undefined
  let dropped = false
  let receiving: { type: number; count: number; items: MissionItem[] } | undefined
  const send = (...args: Parameters<typeof encode>) => { client?.write(encode(...args)) }
  const server = createServer((socket) => {
    client = socket
    const decoder = new Decoder()
    socket.on('error', () => {})
    socket.write(heartbeat(armed))
    socket.on('data', (bytes) => {
      for (const message of decoder.push(bytes)) {
        seen.push(message)
        const to = { system: 254, component: 191 }
        if (message.name === 'MISSION_REQUEST_LIST') {
          if (!dropped) { dropped = true; continue }
          send('MISSION_COUNT', { ...to, count: lists[message.fields.missionType]!.length, missionType: message.fields.missionType }, 0, 1, 1)
        } else if (message.name === 'MISSION_REQUEST_INT') {
          const { seq, missionType } = message.fields
          const { params: [p1, p2, p3, p4], z, ...item } = lists[missionType]![seq]!
          send('MISSION_ITEM_INT', { ...to, ...item, seq, missionType, current: 0, p1: p1 ?? NaN, p2: p2 ?? NaN, p3: p3 ?? NaN, p4: p4 ?? NaN, z: z ?? NaN }, 0, 1, 1)
        } else if (message.name === 'MISSION_COUNT') {
          receiving = { type: message.fields.missionType, count: message.fields.count, items: [] }
          if (!receiving.count) { lists[receiving.type] = []; send('MISSION_ACK', { ...to, result: 0, missionType: receiving.type }, 0, 1, 1) }
          else send('MISSION_REQUEST', { ...to, seq: 0, missionType: receiving.type }, 0, 1, 1)
        } else if (message.name === 'MISSION_ITEM_INT' && receiving) {
          const { command, frame, autocontinue, p1, p2, p3, p4, x, y, z } = message.fields
          receiving.items.push({ command, frame, autocontinue, params: [p1, p2, p3, Number.isNaN(p4) ? null : p4], x, y, z })
          if (receiving.items.length === receiving.count) {
            lists[receiving.type] = receiving.items
            send('MISSION_ACK', { ...to, result: 0, missionType: receiving.type }, 0, 1, 1)
          } else send('MISSION_REQUEST', { ...to, seq: receiving.items.length, missionType: receiving.type }, 0, 1, 1)
        } else if (message.name === 'PARAM_SET') {
          values[message.fields.id] = message.fields.value
          send('PARAM_VALUE', { value: message.fields.value, count: 1, index: 65535, id: message.fields.id, type: 9 }, 0, 1, 1)
        }
      }
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const changed = vi.fn()
  const motor = vi.fn()
  const link = new AutopilotLink((server.address() as AddressInfo).port, changed, motor, 100)
  cleanUp.push(() => { link.close(); client?.destroy(); server.close() })
  await vi.waitFor(() => expect(link.ready).toBe(true))
  return { link, lists, seen, values, changed, motor, send }
}

it('reads the same bytes as pymavlink writes, and skips damaged ones', () => {
  // pymavlink 2.4.50: PARAM_SET AUTO_OPTIONS 7 from 254/191, and a MAVLink 1 heartbeat.
  const parameter = encode('PARAM_SET', { value: 7, system: 1, component: 1, id: 'AUTO_OPTIONS', type: 9 }, 5, 254, 191)
  expect(parameter.toString('hex')).toBe('fd17000005febf1700000000e04001014155544f5f4f5054494f4e5300000000095fe6')
  const old = Buffer.from('fe0900010100000000000203000303d598', 'hex')
  const damaged = Buffer.from(parameter)
  damaged[12]! ^= 1
  const decoder = new Decoder()
  const stream = Buffer.concat([Buffer.from([1, 0xfd, 2]), damaged, parameter, old])
  const found = [...stream].flatMap((byte) => decoder.push(Buffer.from([byte])))
  expect(found).toMatchObject([{ name: 'PARAM_SET', system: 254, fields: { id: 'AUTO_OPTIONS', value: 7 } }, { name: 'HEARTBEAT', fields: { autopilot: 3, type: 2 } }])
})

it('reads a mission and puts it back without arming or starting anything', async () => {
  const { link, lists, seen } = await vehicle()
  lists[0] = [point(308_283_850), point(308_290_000), point(308_295_000, 21)]
  lists[1] = [point(308_280_000, 5001)]
  const saved = await link.readMissions()
  expect(saved).toEqual({ waypoints: lists[0], fence: lists[1], rally: [] })
  lists[0] = []; lists[1] = []; lists[2] = [point(1, 5100)]
  await link.writeMissions(saved)
  expect(lists).toEqual([saved.waypoints, saved.fence, []])
  expect(new Set(seen.map(({ name }) => name))).not.toContain('PARAM_SET')
})

it('does not replace a mission while the motors run', async () => {
  const { link, lists } = await vehicle(true)
  lists[0] = [point(1)]
  await expect(link.writeMissions({ waypoints: [], fence: [], rally: [] })).rejects.toThrow(/disarm/)
  expect(lists[0]).toHaveLength(1)
})

it('reports a ground station change once, and never its own practice failures', async () => {
  const { link, send, changed, values, motor, seen } = await vehicle()
  const report = (id: string, value: number, index = 65535) => send('PARAM_VALUE', { id, value, index, count: 900, type: 9 }, 0, 1, 1)
  report('RTL_ALT', 1500, 12) // An answer to someone's full list.
  report('WPNAV_ACCEL', 0.1)
  report('AUTO_OPTIONS', 7)
  await link.setFailure('gps', undefined, true)
  await link.setFailure('gps', undefined, true)
  await link.setFailure('radio', undefined, true)
  await link.setFailure('motor', 2, true)
  await link.setFailure('gps', undefined, false)
  expect(values).toEqual({ SIM_GPS1_ENABLE: 1, SIM_RC_FAIL: 1 })
  expect(motor.mock.calls).toEqual([[2, true]])
  expect(changed.mock.calls).toEqual([['WPNAV_ACCEL', 0.1], ['AUTO_OPTIONS', 7]])
  expect(link.failures.map(({ label, state }) => `${label} ${state}`)).toEqual(['GPS failed', 'Radio link failed', 'Rear left motor failed', 'GPS restored'])
  await vi.waitFor(() => expect(seen.filter(({ name }) => name === 'STATUSTEXT')).toHaveLength(4))
})

it('can wait before a failure, and cancel it', async () => {
  const { link, motor } = await vehicle()
  await link.setFailure('motor', 1, true, 0.1)
  expect(link.failures).toMatchObject([{ state: 'waiting' }])
  await link.setFailure('motor', 1, false)
  expect(link.failures).toEqual([])
  await link.setFailure('motor', 1, true, 0.1)
  await vi.waitFor(() => expect(link.failures).toMatchObject([{ state: 'failed' }]))
  expect(motor.mock.calls).toEqual([[1, true]])
})

it('keeps ground station settings per project and lets Blaze win', async () => {
  const root = await mkdtemp(join(tmpdir(), 'blaze-autopilot-'))
  cleanUp.push(() => rm(root, { recursive: true, force: true }))
  const store = new AutopilotStore(root)
  await Promise.all([store.setParameters('one', { AUTO_OPTIONS: 7 }), store.setParameters('one', { SIM_RATE_HZ: 1, COMPASS_ENABLE: 0, RTL_ALT: 1500 })])
  expect(await store.parameters('two')).toEqual({})
  expect(savedParameterLines(await store.parameters('one'), 'RTL_ALT,1\r\nFRAME_CLASS,1\n')).toEqual(['AUTO_OPTIONS,7'])
  await store.resetParameters('one')
  expect(await store.parameters('one')).toEqual({})
  expect(() => store.setParameters('../x', {})).toThrow(/project/)
  await writeFile(join(root, 'one', 'ardupilot-parameters.json'), '{"AUTO')
  expect(await store.parameters('one')).toEqual({})
  expect((await readdir(join(root, 'one'))).some((file) => file.includes('damaged'))).toBe(true)
  for (const name of ['MIS_TOTAL', 'SIM_GPS1_ENABLE', 'SERIAL2_PROTOCOL', 'STAT_RUNTIME', 'bad,1\nX']) expect(keepsParameter(name, 1)).toBe(false)
})

it('keeps missions apart by project and world', async () => {
  const root = await mkdtemp(join(tmpdir(), 'blaze-missions-'))
  cleanUp.push(() => rm(root, { recursive: true, force: true }))
  const store = new AutopilotStore(root)
  await store.addMission('one', 'alamein-v9', { name: 'Square', waypoints: [point(1)], fence: [], rally: [] })
  expect(await store.missions('one', 'alamein')).toEqual([])
  const [saved] = await store.missions('one', 'alamein-v9')
  expect(saved).toMatchObject({ name: 'Square', waypoints: [{ params: [0, 0, 0, null] }] })
  await store.deleteMission('one', 'alamein-v9', saved!.id)
  expect(JSON.parse(await readFile(join(root, 'one', 'ardupilot-missions-alamein-v9.json'), 'utf8'))).toEqual([])
})

it('gives ArduCopter the campus origin, not the start point', () => {
  expect(homeArgument('alamein-v9')).toBe('30.828385,28.880146,11,90')
  expect(homeArgument('pine-valley')).toBeUndefined()
})
