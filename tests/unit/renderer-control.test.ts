import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startTwinReceiver } from '../../electron/main/engine/digital-twin'
import { performance } from 'node:perf_hooks'
import type { BrowserWindow } from 'electron'
import { UnrealVideo } from '../../electron/main/unreal-video'
import { LocalUnrealView } from '../../electron/main/local-unreal'
import { AutopilotStore } from '../../electron/main/autopilot-store'
import { WindowsSitl } from '../../electron/main/windows-sitl'
import {
  colliderDigest, lineReader, MAX_LINE_BYTES, MAX_QUEUED, Outbox, RendererControl,
  type ColliderObstacle, type RendererTimings, type WorldState,
} from '../../electron/main/renderer-control'
import type { FlightStepResult, TwinFrame } from '../../electron/ipc/contract'
import alameinColliders from '../../src/domain/alamein-colliders.json'

const fake = vi.hoisted(() => ({
  args: [] as string[], packets: [] as string[], spawnFails: false, closedSockets: 0, spawns: 0,
  child: undefined as undefined | { emit: (event: string, code: number | null) => void },
  receive: undefined as undefined | ((bytes: Buffer, sender: { address: string }) => void),
}))

vi.mock('electron', () => ({
  app: { getGPUInfo: async () => ({ gpuDevice: [{ active: true, vendorId: 1, deviceId: 2 }] }) },
  sharedTexture: {},
}))

vi.mock('node:child_process', () => ({
  execFile: () => {},
  spawn: (_executable: string, args: string[], options: { signal: AbortSignal }) => {
    const child = new EventEmitter()
    fake.args = args
    fake.spawns += 1
    fake.child = child
    options.signal.addEventListener('abort', () => setImmediate(() => child.emit('close', null)))
    setImmediate(() => {
      if (!fake.spawnFails) return child.emit('spawn')
      child.emit('error', new Error('spawn failed'))
      child.emit('close', -1)
    })
    return child
  },
}))

vi.mock('node:dgram', () => ({
  createSocket: () => ({
    on: (event: string, listener: (bytes: Buffer, sender: { address: string }) => void) => {
      if (event === 'message') fake.receive = listener
    },
    bind: () => {},
    send: (packet: string) => { fake.packets.push(packet) },
    close: () => { fake.closedSockets += 1 },
  }),
}))

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  fake.packets = []
  fake.spawnFails = false
  fake.spawns = 0
  vi.restoreAllMocks()
})

const manifest = { worldId: 'alamein', frame: 'map_enu' as const, units: 'm' as const, obstacleCount: 2, collidersDigest: 'a'.repeat(40) }
const session = '00000000000000000001'
const nextSession = '00000000000000000002'

type Message = Record<string, unknown> & { type: string }

async function viewer(port: number) {
  const socket: Socket = connect(port, '127.0.0.1')
  const messages: Message[] = []
  let closed = false
  const read = lineReader((line) => {
    const message = JSON.parse(line.toString()) as Message
    if (message.type !== 'heartbeat') messages.push(message)
    return true
  })
  socket.on('data', (chunk) => read(chunk))
  socket.on('error', () => {})
  socket.on('close', () => { closed = true })
  await new Promise((resolve) => socket.once('connect', resolve))
  cleanups.push(() => socket.destroy())
  return {
    messages,
    send: (message: object) => socket.write(`${JSON.stringify(message)}\n`),
    write: (data: string | Buffer) => socket.write(data),
    until: (count: number) => vi.waitFor(() => expect(messages.length).toBeGreaterThanOrEqual(count)),
    closed: () => vi.waitFor(() => expect(closed).toBe(true)),
    isClosed: () => closed,
    destroy: () => socket.destroy(),
  }
}

const hello = (token: string, protocolVersions = [2]) =>
  ({ type: 'hello', protocolVersions, token, capabilities: ['pose-udp-v1', 'collision-check'] })
const campusHello = (token: string) => ({
  ...hello(token), capabilities: [...hello(token).capabilities, 'alamein-v8'],
})
const campusStatus = {
  geometry: 'authored', level: '/Game/Blaze/Worlds/Alamein', obstacleCount: 1, maxPlacementErrorCm: null,
}
const status = (over: object = {}) => ({
  type: 'worldStatus', accepted: true, worldId: 'alamein', geometry: 'collision', level: null, obstacleCount: 2,
  collidersDigest: manifest.collidersDigest, maxPlacementErrorCm: 0.01, reason: null, ...over,
})

async function server(timings?: Partial<RendererTimings>) {
  const worlds: { world: WorldState; error?: string }[] = []
  const control = new RendererControl({
    projectId: 'p1', manifest, sessionId: session, timings,
    onWorld: (world, error) => worlds.push({ world, error }),
  })
  const endpoint = await control.start()
  cleanups.push(() => control.close())
  return { control, worlds, ...endpoint }
}

async function joined(port: number, token: string, over: object = {}) {
  const client = await viewer(port)
  client.send(hello(token))
  await client.until(2)
  client.send(status(over))
  return client
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 40))
const types = (messages: Message[]) => messages.map((message) => message.type)

describe('shared video messages', () => {
  const ready = { type: 'videoReady', stream: 1, width: 1920, height: 1080, pixelFormat: 'bgra', colorSpace: 'srgb',
    handles: ['123', '456'], gpu: { vendorId: 1, deviceId: 2, name: 'GPU', luid: '1:2' } }
  const frame = { type: 'videoFrame', stream: 1, buffer: 0, frame: 1, step: null, poseDelayMs: null }
  const fallback = { type: 'videoFallback', code: 'stopped', reason: 'Sharing stopped.', jpeg: true }
  const invalid = [
    { ...ready, extra: true }, { ...ready, handles: ['1'] }, { ...ready, handles: ['1', '01'] },
    { ...ready, handles: ['1', '18446744073709551616'] }, { ...ready, width: 0 }, { ...ready, stream: 0 },
    { ...ready, gpu: { ...ready.gpu, extra: true } }, { ...ready, pixelFormat: 'rgba' },
    { ...frame, buffer: 4 }, { ...frame, frame: 0 }, { ...frame, step: 1.5 }, { ...frame, poseDelayMs: '0' },
    { ...fallback, jpeg: 1 }, { ...fallback, code: 'other' },
  ]

  async function videoPeer(accept: boolean) {
    const onVideo = vi.fn()
    const control = new RendererControl({
      projectId: 'p1', manifest, sessionId: session, onWorld: vi.fn(),
      videoGpu: async () => ({ vendorId: 1, deviceId: 2 }), onVideo,
    })
    const { port, token } = await control.start()
    cleanups.push(() => control.close())
    const client = await viewer(port)
    client.send({ ...hello(token), capabilities: ['shared-video-v1'] })
    await client.until(2)
    if (accept) {
      client.send(status())
      await client.until(3)
    }
    return { client, onVideo }
  }

  it('relays the three valid messages after negotiation', async () => {
    const { client, onVideo } = await videoPeer(true)
    for (const message of [ready, frame, fallback]) client.send(message)
    await vi.waitFor(() => expect(onVideo.mock.calls.map(([message]) => message)).toEqual([ready, frame, fallback]))
  })

  it('rejects a valid video message before the world is accepted', async () => {
    const { client, onVideo } = await videoPeer(false)
    client.send(ready)
    await client.closed()
    expect(client.messages.at(-1)).toMatchObject({ type: 'error', code: 'bad-message' })
    expect(onVideo).not.toHaveBeenCalled()
  })

  it.each(invalid)('rejects malformed $type %#', async (message) => {
    const { client, onVideo } = await videoPeer(true)
    client.send(message)
    await client.closed()
    expect(client.messages.at(-1)).toMatchObject({ type: 'error', code: 'bad-message' })
    expect(onVideo).not.toHaveBeenCalled()
  })
})

describe('colliderDigest', () => {
  const box: ColliderObstacle = { center: [1, 2, 3], quaternion: [0, 0, 0, 1], halfExtents: [1, 1, 1] }

  it('matches the shared test vector', async () => {
    const vector = JSON.parse(await readFile(join(__dirname, '../fixtures/renderer-digest.json'), 'utf8'))
    expect(colliderDigest(vector.obstacles)).toBe(vector.digest)
  })

  it('ignores IDs, names, surfaces, order and quaternion sign', () => {
    const other = { ...box, center: [4, 5, 6] }
    const renamed = [
      { ...other, id: 'z', name: 'n', surface: 's' },
      { ...box, id: 'y', type: 'box', quaternion: [0, 0, 0, -1] },
    ]
    expect(colliderDigest(renamed)).toBe(colliderDigest([box, other]))
    expect(colliderDigest([])).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709')
  })

  it('changes when one Alamein collider moves 3 cm', () => {
    const obstacles: ColliderObstacle[] = alameinColliders.map(({ center }) => ({ ...box, center }))
    const [first, ...rest] = obstacles
    const [x = 0, y = 0, z = 0] = first!.center
    const moved = { ...first!, center: [x + 0.03, y, z] }
    expect(colliderDigest([moved, ...rest])).not.toBe(colliderDigest(obstacles))
  })
})

describe('framing and queue', () => {
  it('joins lines split inside a UTF-8 character and enforces the limit including the newline', () => {
    const lines: string[] = []
    const read = lineReader((line) => { lines.push(line.toString()); return true })
    const bytes = Buffer.from('é\nb\n')
    expect(read(bytes.subarray(0, 1))).toBe(true)
    expect(read(bytes.subarray(1))).toBe(true)
    expect(lines).toEqual(['é', 'b'])
    expect(read(Buffer.from(`${'x'.repeat(MAX_LINE_BYTES - 1)}\n`))).toBe(true)
    expect(read(Buffer.from(`${'x'.repeat(MAX_LINE_BYTES)}\n`))).toBe(false)
    expect(lineReader(() => true)(Buffer.alloc(MAX_LINE_BYTES, 'x'))).toBe(false)
  })

  it('replaces an unsent snapshot and overflows past the bound', () => {
    const written: string[] = []
    let free = false
    let overflows = 0
    const outbox = new Outbox((line) => { written.push(line); return free }, () => { overflows += 1 })
    outbox.send('first')
    outbox.send('s1', true)
    outbox.send('reset')
    outbox.send('s2', true)
    free = true
    outbox.drain()
    expect(written).toEqual(['first', 'reset', 's2'])
    free = false
    for (let i = 0; i <= MAX_QUEUED; i += 1) outbox.send(`m${i}`)
    expect(overflows).toBe(0)
    outbox.send('over')
    expect(overflows).toBe(1)
  })
})

describe('RendererControl', () => {
  it('runs the handshake, then reset and snapshot in order without duplicates', async () => {
    const { control, worlds, port, token } = await server()
    expect(token).toMatch(/^[0-9a-f]{32}$/)
    control.publish({ step: 1 })
    const client = await joined(port, token)
    await client.until(3)
    control.publish({ step: 2 })
    await settle()
    control.reset(nextSession)
    control.publish({ step: 0 })
    control.publish({ step: 3 })
    await client.until(5)
    await settle()
    expect(client.messages).toEqual([
      { type: 'ready', protocolVersion: 2, sessionId: session, projectId: 'p1' },
      { type: 'worldManifest', ...manifest },
      { type: 'snapshot', sessionId: session, state: { step: 1 } },
      { type: 'reset', sessionId: nextSession, reason: 'flight-start' },
      { type: 'snapshot', sessionId: nextSession, state: { step: 0 } },
    ])
    expect(worlds.at(-1)).toEqual({ world: 'verified', error: undefined })
  })

  it('delivers only the latest state to a reconnection, under the current session', async () => {
    const { control, port, token } = await server()
    const first = await joined(port, token)
    await vi.waitFor(() => expect(control.accepted).toBe(true))
    first.destroy()
    await vi.waitFor(() => expect(control.accepted).toBe(false))
    control.reset(nextSession)
    control.publish({ step: 1 })
    control.publish({ step: 2 })
    const second = await joined(port, token)
    await second.until(3)
    await settle()
    expect(second.messages[0]).toMatchObject({ sessionId: nextSession })
    expect(second.messages.slice(2)).toEqual([{ type: 'snapshot', sessionId: nextSession, state: { step: 2 } }])
  })

  it('announces a session that changed during the world check before its snapshot', async () => {
    const { control, port, token } = await server()
    control.publish({ step: 9 })
    const client = await viewer(port)
    client.send(hello(token))
    await client.until(2)
    control.reset(nextSession)
    control.publish({ step: 0 })
    client.send(status())
    await client.until(4)
    await settle()
    expect(types(client.messages)).toEqual(['ready', 'worldManifest', 'reset', 'snapshot'])
    expect(client.messages[3]!).toMatchObject({ sessionId: nextSession, state: { step: 0 } })
  })

  it('lets only an authenticated connection replace the viewer', async () => {
    const { control, port, token } = await server()
    const first = await joined(port, token)
    await vi.waitFor(() => expect(control.accepted).toBe(true))
    const stranger = await viewer(port)
    stranger.send(hello('0'.repeat(32)))
    await stranger.closed()
    expect(stranger.messages).toMatchObject([{ type: 'error', code: 'bad-token' }])
    const old = await viewer(port)
    old.send(hello(token, [1]))
    await old.closed()
    expect(old.messages).toMatchObject([{ type: 'error', code: 'unsupported-version' }])
    expect(control.accepted).toBe(true)
    expect(first.isClosed()).toBe(false)
    await joined(port, token)
    await first.closed()
    await vi.waitFor(() => expect(control.accepted).toBe(true))
  })

  it.each([
    ['digest', { collidersDigest: 'b'.repeat(40) }, 'collidersDigest'],
    ['count', { obstacleCount: 3 }, 'obstacleCount'],
    ['placement', { maxPlacementErrorCm: 2.01 }, 'maxPlacementErrorCm'],
    ['refusal', { accepted: false, reason: 'frame differs' }, 'frame differs'],
  ])('refuses a mismatched %s', async (_name, over, field) => {
    const { control, worlds, port, token } = await server()
    const client = await joined(port, token, over)
    await client.closed()
    expect(client.messages.at(-1)).toMatchObject({ type: 'error', code: 'world-mismatch' })
    expect(control.accepted).toBe(false)
    expect(worlds.at(-1)?.world).toBe('refused')
    expect(worlds.at(-1)?.error).toContain(field)
  })

  it('accepts 2 cm, and reports authored geometry as unverified', async () => {
    const { control, worlds, port, token } = await server()
    await joined(port, token, { maxPlacementErrorCm: 2 })
    await vi.waitFor(() => expect(control.accepted).toBe(true))
    await joined(port, token, { geometry: 'authored', level: '/Game/Map', maxPlacementErrorCm: null })
    await vi.waitFor(() => expect(worlds.at(-1)?.world).toBe('unverified'))
  })

  it.each([
    ['invalid JSON', '{\n'],
    ['a non-object', '[1]\n'],
    ['an unknown type', '{"type":"image"}\n'],
    ['an extra field', '{"type":"heartbeat","x":1}\n'],
    ['an oversize line', 'x'.repeat(MAX_LINE_BYTES + 1)],
    ['invalid UTF-8', Buffer.from([0x22, 0xff, 0x22, 0x0a])],
  ])('closes on %s', async (_name, data) => {
    const { port, token } = await server()
    const client = await viewer(port)
    client.send(hello(token))
    await client.until(2)
    client.write(data)
    await client.closed()
    expect(client.messages.at(-1)).toMatchObject({ type: 'error', code: 'bad-message' })
  })

  it.each([
    ['hello', { helloMs: 30 }, []],
    ['worldStatus', { worldMs: 30 }, ['hello']],
    ['heartbeats', { idleMs: 60 }, ['hello', 'status']],
  ])('times out without %s', async (_name, timings, steps: string[]) => {
    const { control, port, token } = await server(timings)
    const client = await viewer(port)
    if (steps.includes('hello')) client.send(hello(token))
    if (steps.includes('status')) client.send(status())
    await client.closed()
    expect(client.messages.at(-1)).toMatchObject({ type: 'error', code: 'timeout' })
    expect(control.accepted).toBe(false)
  })

  it('sends heartbeats and reports a viewer that never connects', async () => {
    const { worlds, port, token } = await server({ connectMs: 20, heartbeatMs: 10 })
    await vi.waitFor(() => expect(worlds.at(-1)?.error).toContain('does not support world verification'))
    const socket = connect(port, '127.0.0.1')
    let received = ''
    socket.on('data', (chunk) => { received += chunk })
    cleanups.push(() => socket.destroy())
    socket.write(`${JSON.stringify(hello(token))}\n`)
    await vi.waitFor(() => expect(received).toContain('{"type":"heartbeat"}\n'))
  })

  it('closes connections and the port', async () => {
    const { control, port, token } = await server()
    const client = await joined(port, token)
    await control.close()
    await client.closed()
    await expect(viewerRefused(port)).resolves.toBe('ECONNREFUSED')
  })
})

const viewerRefused = (port: number) => new Promise<string | undefined>((resolve) => {
  const socket = connect(port, '127.0.0.1')
  socket.once('connect', () => { socket.destroy(); resolve('connected') })
  socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code))
})

describe('LocalUnrealView', () => {
  const model = JSON.stringify({
    twinProjectId: 'p1', twinWorldId: 'alamein',
    flightStart: { environment: { obstacles: [{ center: [0, 0, 0], quaternion: [0, 0, 0, 1], halfExtents: [1, 1, 1] }] } },
  })
  const diagnostic = (step: number) => ({ state: { step } }) as unknown as FlightStepResult['diagnostic']
  const option = (name: string) => fake.args.find((arg) => arg.startsWith(`-${name}=`))!.split('=')[1]!

  async function local(timings?: Partial<RendererTimings>) {
    const directory = await mkdtemp(join(tmpdir(), 'blaze-control-'))
    const view = new LocalUnrealView(directory, timings)
    cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }))
    cleanups.push(() => view.stop())
    return view
  }

  const campusModel = JSON.stringify({ ...JSON.parse(model), visualization: { authoredWorld: true } })
  it('selects the mounted camera only for an explicit onboard campus request', async () => {
    const view = await local()
    await view.open('viewer.exe', campusModel, false)
    expect(fake.args).not.toContain('-BlazeOnboard')
    await view.stop()
    const onboard = JSON.parse(campusModel)
    onboard.visualization.campusView = 'onboard'
    await view.open('viewer.exe', JSON.stringify(onboard), false)
    expect(fake.args).toContain('-BlazeOnboard')
  })

  it.each([
    { geometry: 'collision', level: null },
    { geometry: 'authored', level: '/Game/Blaze/Worlds/PineForest' },
    { geometry: 'authored', level: null },
  ])('withholds poses when the Alamein request gets $geometry / $level', async (over) => {
    const view = await local()
    await view.open('viewer.exe', campusModel, false)
    view.publish(diagnostic(1))
    const client = await viewer(Number(option('BlazeControl').split(':')[1]))
    client.send(campusHello(option('BlazeControlToken')))
    await client.until(2)
    client.send(status({ ...campusStatus, collidersDigest: client.messages[1]!.collidersDigest, ...over }))
    await client.closed()
    expect(view.status().error).toContain('expected authored level')
    expect(types(client.messages)).not.toContain('snapshot')
    view.publish(diagnostic(2))
    expect(fake.packets).toEqual([])
  })

  it('requires a campus-capable viewer and reports a missing cook', async () => {
    const view = await local()
    await view.open('viewer.exe', campusModel, false)
    const client = await viewer(Number(option('BlazeControl').split(':')[1]))
    client.send(hello(option('BlazeControlToken')))
    await client.closed()
    expect(view.status().error).toContain('Alamein campus check')
    expect(types(client.messages)).not.toContain('ready')
    fake.child!.emit('close', 42)
    expect(view.status().error).toContain('Rebuild the level')
  })

  it('streams the matching authored campus while keeping the surface warning', async () => {
    const view = await local()
    await view.open('viewer.exe', campusModel, false)
    view.publish(diagnostic(5))
    const client = await viewer(Number(option('BlazeControl').split(':')[1]))
    client.send(campusHello(option('BlazeControlToken')))
    await client.until(2)
    client.send(status({ ...campusStatus, collidersDigest: client.messages[1]!.collidersDigest }))
    await client.until(3)
    expect(client.messages[2]).toMatchObject({ type: 'snapshot', state: { step: 5 } })
    expect(view.status()).toMatchObject({ world: 'unverified', error: undefined })
  })

  it('preserves the old viewer JPEG and pose path, then starts shared video on reconnect', async () => {
    const view = await local()
    const window = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn() } }
    const video = new UnrealVideo(window as unknown as BrowserWindow)
    await view.open('viewer.exe', model, false, video)
    expect(fake.args).toEqual(expect.arrayContaining(['-BlazeVideo=shared', '-BlazeVideoSize=1920x1080', '-ResY=540']))
    const port = Number(option('BlazeControl').split(':')[1])
    const token = option('BlazeControlToken')
    const previewPath = fake.args.find((arg) => arg.startsWith('-BlazePreview='))!.slice('-BlazePreview='.length)
    await writeFile(previewPath, 'jpeg')
    const join = async (shared: boolean) => {
      const client = await viewer(port)
      const greeting = hello(token)
      if (shared) greeting.capabilities.push('shared-video-v1')
      client.send(greeting)
      await client.until(2)
      expect(types(client.messages)).toEqual(['ready', 'worldManifest'])
      client.send(status({ obstacleCount: 1, collidersDigest: client.messages[1]!.collidersDigest }))
      await vi.waitFor(() => expect(view.status().world).toBe('verified'))
      return client
    }
    const old = await join(false)
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100)
    view.publish(diagnostic(1))
    clock.mockReturnValue(116)
    view.publish(diagnostic(2))
    expect(fake.packets).toHaveLength(1)
    expect(types(old.messages)).not.toContain('videoStart')
    expect(await view.preview()).toBe('data:image/jpeg;base64,anBlZw==')
    expect(view.status().videoFallback).toBeUndefined()
    old.destroy()

    const shared = await join(true)
    await vi.waitFor(() => expect(shared.messages).toContainEqual({ type: 'videoStart', gpu: { vendorId: 1, deviceId: 2 } }))
    shared.send({ type: 'videoReady', stream: 1, width: 1920, height: 1080, pixelFormat: 'bgra', colorSpace: 'srgb',
      handles: ['1', '2'], gpu: { vendorId: 1, deviceId: 2, name: 'GPU', luid: '1:2' } })
    await vi.waitFor(() => expect(video.active).toBe(true))
    expect(await view.preview()).toBeDefined()
    expect(await view.preview(true)).toBeUndefined()
    view.publish(diagnostic(3))
    clock.mockReturnValue(130)
    view.publish(diagnostic(4))
    expect(fake.packets).toHaveLength(2)
    clock.mockReturnValue(131)
    view.publish(diagnostic(5))
    expect(fake.packets).toHaveLength(3)

    shared.send({ type: 'videoFallback', code: 'unavailable', reason: 'Direct3D 12 is unavailable.', jpeg: true })
    await vi.waitFor(() => expect(view.status().videoFallback?.reason).toContain('Direct3D'))
    expect(await view.preview(true)).toBeDefined()
    shared.destroy()
    await vi.waitFor(() => expect(view.status().videoFallback?.reason).toContain('connection'))
    const reconnected = await join(true)
    await vi.waitFor(() => expect(types(reconnected.messages)).toContain('videoStart'))
  })

  it('sends poses only after an accepted world, with the TCP session ID', async () => {
    const view = await local()
    await view.open('viewer.exe', model, false)
    view.reset()
    view.publish(diagnostic(1))
    const port = Number(option('BlazeControl').split(':')[1])
    const client = await viewer(port)
    client.send(hello(option('BlazeControlToken')))
    await client.until(2)
    view.publish(diagnostic(2))
    expect(fake.packets).toEqual([])
    expect(view.status().world).toBe('checking')
    const sent = client.messages[1]!
    client.send(status({ obstacleCount: 1, collidersDigest: sent.collidersDigest }))
    await client.until(3)
    expect(client.messages[2]!).toMatchObject({ type: 'snapshot', state: { step: 2 } })
    view.publish(diagnostic(3))
    view.publish(diagnostic(4))
    expect(fake.packets).toHaveLength(1)
    expect(JSON.parse(fake.packets[0]!).sessionId).toBe(client.messages[2]!.sessionId)
    expect(view.status()).toEqual({ open: true, error: undefined, world: 'verified' })
    view.reset()
    view.publish(diagnostic(0))
    await client.until(5)
    expect(client.messages[3]!.sessionId).toBe(JSON.parse(fake.packets[1]!).sessionId)
    expect(String(client.messages[3]!.sessionId) > String(client.messages[2]!.sessionId)).toBe(true)
    await view.stop()
    await client.closed()
    expect(await viewerRefused(port)).toBe('ECONNREFUSED')
  })

  it('names the differing field in the status error and keeps poses back', async () => {
    const view = await local()
    await view.open('viewer.exe', model, false)
    const client = await viewer(Number(option('BlazeControl').split(':')[1]))
    client.send(hello(option('BlazeControlToken')))
    await client.until(2)
    client.send(status({ obstacleCount: 1 }))
    await client.closed()
    view.publish(diagnostic(1))
    expect(view.status()).toMatchObject({ open: true, world: 'refused' })
    expect(view.status().error).toContain('collidersDigest')
    expect(fake.packets).toEqual([])
  })

  it('reports an old viewer and leaves it running', async () => {
    const view = await local({ connectMs: 20 })
    await view.open('viewer.exe', model, false)
    await vi.waitFor(() => expect(view.status().error).toContain('does not support world verification'))
    expect(view.status().open).toBe(true)
  })

  it('closes the server after a spawn failure or an abort during open', async () => {
    fake.spawnFails = true
    const view = await local()
    await expect(view.open('viewer.exe', model, false)).rejects.toThrow('spawn failed')
    expect(await viewerRefused(Number(option('BlazeControl').split(':')[1]))).toBe('ECONNREFUSED')
    fake.spawnFails = false
    fake.args = []
    const opening = view.open('viewer.exe', model, false)
    void view.stop()
    await expect(opening).rejects.toThrow()
    expect(fake.args).toEqual([])
    expect(view.status().open).toBe(false)
  })
})

it('returns to checking when an accepted viewer is lost, but keeps a refusal', async () => {
  const { port, token, worlds } = await server()
  const first = await joined(port, token)
  await vi.waitFor(() => expect(worlds.at(-1)?.world).toBe('verified'))
  first.destroy()
  await vi.waitFor(() => expect(worlds.at(-1)?.world).toBe('checking'))
  const second = await joined(port, token, { maxPlacementErrorCm: 2.01 })
  await second.closed()
  expect(worlds.at(-1)?.world).toBe('refused')
})

it('starts a viewer opened during a pause from the last state, and not from an ended flight', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'blaze-paused-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 5 })) // Windows frees the files a moment late
  const model = JSON.stringify({ twinProjectId: 'p1', twinWorldId: 'alamein', flightStart: { environment: { obstacles: [] } } })
  const diagnostic = { state: { steps: 7 } } as unknown as FlightStepResult['diagnostic']
  for (const ended of [false, true]) {
    const view = new LocalUnrealView(directory)
    view.publish(diagnostic)
    if (ended) view.flightEnded()
    await view.open('viewer.exe', model, false)
    const argument = (name: string) => fake.args.find((arg) => arg.startsWith(`-${name}=`))!.split('=')[1]!
    const client = await joined(Number(argument('BlazeControl').split(':')[1]), argument('BlazeControlToken'),
      { obstacleCount: 0, collidersDigest: colliderDigest([]) })
    if (ended) {
      await vi.waitFor(() => expect(view.status().world).toBe('verified'))
      await settle()
      expect(types(client.messages)).toEqual(['ready', 'worldManifest'])
    } else {
      await client.until(3)
      expect(client.messages[2]).toMatchObject({ type: 'snapshot', state: { steps: 7 } })
    }
    await view.stop()
  }
})

describe('SITL viewer', () => {
  const sitlModel = {
    twinProjectId: 'p1', twinWorldId: 'alamein',
    flightStart: { environment: { obstacles: [{ center: [0, 0, 0], quaternion: [0, 0, 0, 1], halfExtents: [1, 1, 1] }] } },
  }
  const digest = colliderDigest(sitlModel.flightStart.environment.obstacles)
  const first = '1700000000000000-42'
  const frame = (sessionId: string, steps: number) =>
    ({ mode: 'ardupilot-sitl', sessionId, diagnostic: { state: { steps } } }) as unknown as TwinFrame
  const option = (name: string) => fake.args.find((arg) => arg.startsWith(`-${name}=`))!.split('=')[1]!
  const port = () => Number(option('BlazeControl').split(':')[1])
  const accept = () => joined(port(), option('BlazeControlToken'), { obstacleCount: 1, collidersDigest: digest })

  function sitl(initial?: TwinFrame, timings: Partial<RendererTimings> & { frameMs?: number } = {}, authored = false) {
    let latest = initial
    const listeners = new Set<(next: TwinFrame) => void>()
    const simulator = new WindowsSitl(tmpdir(), () => 'engine', (projectId, listener) => {
      expect(projectId).toBe('p1')
      listeners.add(listener)
      if (latest) listener(latest)
      return () => { listeners.delete(listener) }
    }, new AutopilotStore(tmpdir()), timings)
    // A running session without the firmware download and the two real processes.
    const session = {
      abort: new AbortController(), children: [], ready: true, mode: 'ardupilot-sitl',
      modelPath: join(tmpdir(), 'model.json'), worldId: 'alamein',
      model: authored ? { ...sitlModel, visualization: { authoredWorld: true } } : sitlModel,
    }
    Object.assign(simulator, { session })
    cleanups.push(() => simulator.stop())
    const send = (next: TwinFrame) => {
      latest = next
      for (const listener of listeners) listener(next)
    }
    return { simulator, listeners, send }
  }

  it('also enforces the authored level with the managed SITL bridge', async () => {
    const { simulator } = sitl(frame(first, 1), {}, true)
    await simulator.openUnrealViewer('viewer.exe', false)
    const client = await viewer(port())
    client.send(campusHello(option('BlazeControlToken')))
    await client.until(2)
    client.send(status({ obstacleCount: 1, collidersDigest: digest }))
    await client.closed()
    expect(simulator.status().viewerError).toContain('expected authored level')
    expect(types(client.messages)).not.toContain('snapshot')
  })

  it('passes the check with the bridge session and reconnects with the latest state', async () => {
    const { simulator, send } = sitl(frame(first, 1))
    await simulator.openUnrealViewer('viewer.exe', false)
    expect(simulator.status()).toMatchObject({ unrealOpen: true, world: 'checking' })
    const client = await accept()
    await client.until(3)
    expect(client.messages[0]).toMatchObject({ type: 'ready', sessionId: first, projectId: 'p1' })
    expect(client.messages[2]).toMatchObject({ type: 'snapshot', sessionId: first, state: { steps: 1 } })
    await vi.waitFor(() => expect(simulator.status().world).toBe('verified'))
    send(frame(first, 9))
    send(frame('1600000000000000-7', 50))
    client.destroy()
    await vi.waitFor(() => expect(simulator.status().world).toBe('checking'))
    const again = await accept()
    await again.until(3)
    expect(again.messages[2]).toMatchObject({ sessionId: first, state: { steps: 9 } })
    send(frame('1800000000000000-8', 2))
    await again.until(5)
    expect(again.messages[3]).toMatchObject({ type: 'reset', sessionId: '1800000000000000-8' })
    expect(again.messages[4]).toMatchObject({ type: 'snapshot', state: { steps: 2 } })
  })

  it('reports a mismatched world and a missing handshake', async () => {
    const mismatch = sitl(frame(first, 1))
    await mismatch.simulator.openUnrealViewer('viewer.exe', false)
    const client = await joined(port(), option('BlazeControlToken'), { obstacleCount: 0, collidersDigest: digest })
    await client.closed()
    expect(mismatch.simulator.status()).toMatchObject({ world: 'refused', viewerError: expect.stringContaining('obstacleCount') })

    const old = sitl(frame(first, 1), { connectMs: 20 })
    await old.simulator.openUnrealViewer('viewer.exe', false)
    await vi.waitFor(() => expect(old.simulator.status().viewerError).toContain('does not support world verification'))
  })

  it('waits for the first frame, and fails without one or when stopped', async () => {
    const late = sitl()
    const opening = late.simulator.openUnrealViewer('viewer.exe', false)
    const twice = late.simulator.openUnrealViewer('viewer.exe', false)
    late.send(frame(first, 3))
    await Promise.all([opening, twice])
    expect(fake.spawns).toBe(1)

    const silent = sitl(undefined, { frameMs: 20 })
    await expect(silent.simulator.openUnrealViewer('viewer.exe', false)).rejects.toThrow('No flight state arrived')
    expect(silent.listeners.size).toBe(0)

    const stopped = sitl()
    const pending = stopped.simulator.openUnrealViewer('viewer.exe', false)
    await stopped.simulator.stop()
    await expect(pending).rejects.toThrow()
    expect(stopped.listeners.size).toBe(0)
    expect(fake.spawns).toBe(1)
  })

  it('closes the control channel on viewer close, stop and spawn failure', async () => {
    const closing = sitl(frame(first, 1))
    await closing.simulator.openUnrealViewer('viewer.exe', false)
    const closedPort = port()
    fake.child!.emit('close', 0)
    await vi.waitFor(async () => expect(await viewerRefused(closedPort)).toBe('ECONNREFUSED'))
    expect(closing.listeners.size).toBe(0)
    expect(closing.simulator.status().unrealOpen).toBe(false)

    await closing.simulator.openUnrealViewer('viewer.exe', false)
    const stoppedPort = port()
    await closing.simulator.stop()
    expect(await viewerRefused(stoppedPort)).toBe('ECONNREFUSED')
    expect(closing.listeners.size).toBe(0)

    fake.spawnFails = true
    const failing = sitl(frame(first, 1))
    await expect(failing.simulator.openUnrealViewer('viewer.exe', false)).rejects.toThrow('spawn failed')
    expect(await viewerRefused(port())).toBe('ECONNREFUSED')
    expect(failing.listeners.size).toBe(0)
  })
})

const v3 = (x: number, y: number, z: number): [number, number, number] => [x, y, z]
const diagnosticFixture = (steps: number) => ({
  state: { steps, timeS: 0.016, positionM: [0.1, 0.2, 0.3], quaternion: [0, 0, 0.1, 0.995], comM: [0.11, 0.21, 0.31], linearVelocityMps: [1, 2, 3], angularVelocityRadps: [0, 0, 1], angularVelocityBodyRadps: [0.1, 0.2, 0.3] },
  motors: [
    { partId: 'm1', throttle: 0.5, rpm: 3820, thrustN: 3, dragTorqueNm: 0.03 },
    { partId: 'm2', throttle: 0.6, rpm: 3915, thrustN: 3.1, dragTorqueNm: 0.031 },
  ],
  battery: { voltageV: 15.2, currentA: 9, chargeUsedC: 0.144, stateOfCharge: 0.99 },
  loads: {
    thrustBodyN: v3(0, 0, 6.1), dragBodyN: v3(-0.1, 0, 0), armTorqueNm: v3(0.01, 0.02, 0), dragReactionTorqueNm: v3(0, 0, 0.03),
    spinUpReactionTorqueNm: v3(0, 0, -0.004), rotorGyroTorqueNm: v3(0.001, 0, 0), totalTorqueNm: v3(0.011, 0.02, 0.026),
    windComWorldMps: v3(0, 0, 0), groundEffectAddedThrustN: 0, groundEffectStatus: [], windAboveRange: false, windInvalid: false,
  },
  airDensityKgM3: 1.2,
  control: { torqueDemand: [0.1, 0.2, 0.3], rateIntegral: [0, 0.1, 0], collectiveThrust: 0.5, saturation: { positive: [true, false, false, false], negative: [false, false, false, true] } },
})

it('gives a twin watcher the fresh frame and each newer one until it leaves', () => {
  const receiver = startTwinReceiver()
  const seen: number[] = []
  const state = (steps: number) => ({ version: 1, projectId: 'p1', mode: 'ardupilot-sitl', sessionId: '5-1', diagnostic: diagnosticFixture(steps) })
  const send = (steps: number) => fake.receive!(Buffer.from(JSON.stringify(state(steps))), { address: '127.0.0.1' })
  send(1)
  const unwatch = receiver.watch('p1', (next) => seen.push(next.diagnostic.state.steps))
  send(2)
  send(2)
  unwatch()
  send(3)
  expect(seen).toEqual([1, 2])
})
