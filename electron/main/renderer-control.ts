// Desktop side of the control channel in unreal-renderer/PROTOCOL.md.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { z } from 'zod'

export const MAX_LINE_BYTES = 65_536
export const MAX_QUEUED = 64
const MAX_PLACEMENT_ERROR_CM = 2

export type WorldState = 'checking' | 'verified' | 'unverified' | 'refused'

export interface RendererTimings {
  helloMs: number
  worldMs: number
  heartbeatMs: number
  idleMs: number
  connectMs: number
}

const TIMINGS: RendererTimings = { helloMs: 5_000, worldMs: 5_000, heartbeatMs: 1_000, idleMs: 5_000, connectMs: 30_000 }

export interface WorldManifest {
  worldId: string
  frame: 'map_enu'
  units: 'm'
  obstacleCount: number
  collidersDigest: string
}

export interface ColliderObstacle {
  type?: string
  center: readonly number[]
  quaternion: readonly number[]
  halfExtents?: readonly number[]
  radius?: number
  height?: number
  points?: readonly (readonly number[])[]
}

const quantize = (value: number, scale: number) => Math.floor(value * scale + 0.5) || 0

function colliderLine(obstacle: ColliderObstacle) {
  const type = obstacle.type ?? 'box'
  const rotation = obstacle.quaternion.map((value) => quantize(value, 1_000_000))
  const [x, y, z, w] = rotation
  const sign = [w, z, y, x].find((value) => value !== 0)! < 0 ? -1 : 1
  const lengths = (values: readonly number[]) => values.map((value) => quantize(value, 10_000))
  const size = type === 'box' ? lengths(obstacle.halfExtents!)
    : type === 'cylinder' ? lengths([obstacle.radius!, obstacle.height!])
      : [obstacle.points!.length, ...obstacle.points!.flatMap(lengths)]
  return [type, ...lengths(obstacle.center), ...rotation.map((value) => value * sign || 0), ...size].join('|')
}

export function colliderDigest(obstacles: readonly ColliderObstacle[]) {
  return createHash('sha1').update(obstacles.map(colliderLine).sort().join('\n')).digest('hex')
}

const videoReady = z.strictObject({
  type: z.literal('videoReady'), stream: z.int().positive(), width: z.int().positive(), height: z.int().positive(),
  pixelFormat: z.literal('bgra'), colorSpace: z.literal('srgb'),
  handles: z.array(z.string().regex(/^[1-9]\d{0,19}$/).refine((handle) =>
    handle.length < 20 || handle <= '18446744073709551615')).min(2).max(4),
  gpu: z.strictObject({ vendorId: z.int(), deviceId: z.int(), name: z.string(), luid: z.string() }),
})
const videoFrame = z.strictObject({
  type: z.literal('videoFrame'), stream: z.int().positive(), buffer: z.int().min(0).max(3), frame: z.int().positive(),
  step: z.int().nullable(), poseDelayMs: z.number().nullable(),
})
const videoFallback = z.strictObject({
  type: z.literal('videoFallback'), code: z.enum(['gpu-mismatch', 'unavailable', 'stopped']), reason: z.string(), jpeg: z.boolean(),
})
export type VideoMessage = z.infer<typeof videoReady | typeof videoFrame | typeof videoFallback>
export type VideoGpu = { vendorId: number; deviceId: number }
export type SendVideo = (message:
  | { type: 'videoStart'; gpu: VideoGpu }
  | { type: 'videoRelease'; stream: number; buffer: number; frame: number }
  | { type: 'videoStop'; reason: string }) => void

const inbound = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('hello'), protocolVersions: z.array(z.int()), token: z.string(), capabilities: z.array(z.string()) }),
  z.strictObject({
    type: z.literal('worldStatus'), accepted: z.boolean(), worldId: z.string(), geometry: z.enum(['collision', 'authored']),
    level: z.string().nullable(), obstacleCount: z.int().nonnegative(), collidersDigest: z.string(),
    maxPlacementErrorCm: z.number().nonnegative().nullable(), reason: z.string().nullable(),
  }),
  videoReady, videoFrame, videoFallback,
  z.strictObject({ type: z.literal('heartbeat') }),
  z.strictObject({ type: z.literal('error'), code: z.string(), reason: z.string() }),
])

type Inbound = z.infer<typeof inbound>

/** Splits a byte stream on newlines. Returns false once a line breaks the limit or `onLine` rejects one. */
export function lineReader(onLine: (line: Buffer) => boolean) {
  let pending: Buffer = Buffer.alloc(0)
  return (chunk: Buffer) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk
    for (let end = pending.indexOf(10); end >= 0; end = pending.indexOf(10)) {
      if (end + 1 > MAX_LINE_BYTES) return false
      const line = pending.subarray(0, end)
      pending = pending.subarray(end + 1)
      if (!onLine(line)) return false
    }
    return pending.length < MAX_LINE_BYTES
  }
}

/** Outbound queue used while the socket is backed up. An unsent snapshot is replaced by a newer one. */
export class Outbox {
  private queue: { line: string; snapshot: boolean }[] = []
  private blocked = false

  private readonly write: (line: string) => boolean
  private readonly overflow: () => void

  constructor(write: (line: string) => boolean, overflow: () => void) {
    this.write = write
    this.overflow = overflow
  }

  get size() { return this.queue.length }

  send(line: string, snapshot = false) {
    if (!this.blocked) {
      this.blocked = !this.write(line)
      return
    }
    if (snapshot) this.dropSnapshot()
    this.queue.push({ line, snapshot })
    if (this.queue.length > MAX_QUEUED) this.overflow()
  }

  dropSnapshot() {
    this.queue = this.queue.filter((entry) => !entry.snapshot)
  }

  drain() {
    this.blocked = false
    while (!this.blocked && this.queue.length) this.blocked = !this.write(this.queue.shift()!.line)
  }
}

interface Connection {
  socket: Socket
  outbox: Outbox
  authenticated: boolean
  accepted: boolean
  closed: boolean
  readySessionId: string
  snapshotDue: boolean
  capabilities: string[]
  videoStarted?: boolean
  deadline?: NodeJS.Timeout
  idle?: NodeJS.Timeout
  heartbeat?: NodeJS.Timeout
}

export interface RendererControlOptions {
  projectId: string
  manifest: WorldManifest
  requiredLevel?: string
  sessionId: string
  onWorld: (world: WorldState, error?: string) => void
  timings?: Partial<RendererTimings>
  videoGpu?: () => Promise<VideoGpu>
  onVideo?: (message: VideoMessage, send: SendVideo) => void
  onVideoLost?: () => void
}

// Kept off the wire so existing protocol 2 peers can use the same manifest.
// An older viewer may silently substitute a collision-only scene for this map.
const CAMPUS_LEVELS = {
  alamein: { level: '/Game/Blaze/Worlds/Alamein', capability: 'alamein-v8' },
  'alamein-v9': { level: '/Game/Blaze/Worlds/AlameinV9', capability: 'alamein-v9' },
  'alamein-v9-night': { level: '/Game/Blaze/Worlds/AlameinV9Night', capability: 'alamein-v9' },
  'pine-valley': { level: '/Game/Blaze/Worlds/PineValley', capability: 'pine-valley' },
  'old-town': { level: '/Game/Blaze/Worlds/OldTown', capability: 'old-town' },
}
export function requiredLevel(worldId: string, model: { visualization?: { authoredWorld?: boolean; campusNight?: boolean; pictureHeight?: number } }) {
  if (worldId === 'alamein-v9' && model.visualization?.campusNight === true) worldId = 'alamein-v9-night'
  return model.visualization?.authoredWorld === true && worldId in CAMPUS_LEVELS
    ? CAMPUS_LEVELS[worldId as keyof typeof CAMPUS_LEVELS].level : undefined
}

export function viewerExitMessage(code: number, worldId?: string) {
  if (worldId === 'alamein-v9' && code === 42) {
    return 'Unreal has no matching V9 campus level. Build it with build_flight.py, cook the viewer, or choose the campus model under Local view.'
  }
  if (worldId === 'pine-valley' && code === 42) {
    return 'Unreal has no matching Pine Valley level. Build it with build_valley.py, cook the viewer, or choose the simple model under Local view.'
  }
  if (worldId === 'old-town' && code === 42) {
    return 'Unreal has no matching Old Town level. Build it with build_city.py, cook the viewer, or choose the simple model under Local view.'
  }
  if (worldId === 'alamein' && code === 42) {
    return 'Unreal could not load the matching Alamein campus. Rebuild the level and cook it with the viewer.'
  }
  return `The Unreal viewer stopped (exit ${code}).`
}

/** The `worldManifest` of a flight model, as written to the viewer's model file. */
export function worldManifest(
  worldId: string, model: { flightStart?: { environment?: { obstacles?: ColliderObstacle[] } } },
): WorldManifest {
  const obstacles = model.flightStart?.environment?.obstacles ?? []
  return { worldId, frame: 'map_enu', units: 'm', obstacleCount: obstacles.length, collidersDigest: colliderDigest(obstacles) }
}

export class RendererControl {
  private readonly options: RendererControlOptions
  private readonly timings: RendererTimings
  private readonly token = randomBytes(16).toString('hex')
  private readonly sockets = new Set<Connection>()
  private server?: Server
  private current?: Connection
  private connectDeadline?: NodeJS.Timeout
  private sessionId: string
  private state?: unknown

  constructor(options: RendererControlOptions) {
    this.options = options
    this.timings = { ...TIMINGS, ...options.timings }
    this.sessionId = options.sessionId
  }

  /** True only while the current connection has an accepted world. */
  get accepted() { return this.current?.accepted === true }

  async start() {
    const server = createServer((socket) => this.connect(socket))
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        server.on('error', (error) => console.warn('[unreal] Control server error', error.message))
        resolve()
      })
    })
    if (this.server !== server) throw new Error('The renderer control server was closed.')
    this.connectDeadline = setTimeout(() => {
      this.options.onWorld('checking', 'The bundled renderer does not support world verification, so no poses are sent to it.')
    }, this.timings.connectMs)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('The renderer control server has no port.')
    return { port: address.port, token: this.token }
  }

  /** A new flight: the state of the old one is dropped and a snapshot follows the next publish. */
  reset(sessionId: string) {
    this.sessionId = sessionId
    this.state = undefined
    const connection = this.current
    if (!connection?.accepted) return
    connection.outbox.dropSnapshot()
    this.sendReset(connection)
  }

  /** Keeps the latest state. It goes out here only when a reset still owes the viewer a snapshot. */
  publish(state: unknown) {
    this.state = state
    if (this.current?.accepted && this.current.snapshotDue) this.sendSnapshot(this.current)
  }

  async close() {
    clearTimeout(this.connectDeadline)
    for (const connection of this.sockets) this.drop(connection)
    const server = this.server
    this.server = undefined
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
    else server?.close()
  }

  private connect(socket: Socket) {
    socket.setNoDelay(true)
    const connection: Connection = {
      socket, authenticated: false, accepted: false, closed: false, readySessionId: '', snapshotDue: false, capabilities: [],
      outbox: new Outbox((line) => socket.write(line), () => this.drop(connection)),
    }
    this.sockets.add(connection)
    connection.deadline = setTimeout(() => this.fail(connection, 'timeout', 'No hello arrived in time.'), this.timings.helloMs)
    const read = lineReader((line) => this.receive(connection, line))
    socket.on('data', (chunk: Buffer) => {
      if (!connection.closed && !read(chunk)) this.fail(connection, 'bad-message', 'A line is longer than 65536 bytes.')
    })
    socket.on('drain', () => { if (!connection.closed) connection.outbox.drain() })
    socket.on('error', () => this.drop(connection))
    socket.on('close', () => {
      this.drop(connection)
      this.sockets.delete(connection)
    })
  }

  private receive(connection: Connection, line: Buffer): boolean {
    if (connection.closed) return true
    let message: Inbound
    try {
      message = inbound.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line)))
    } catch {
      this.fail(connection, 'bad-message', 'The message is not a known protocol message.')
      return true
    }
    if (!connection.authenticated) {
      if (message.type === 'hello') this.hello(connection, message)
      else this.fail(connection, 'bad-message', 'The first message must be hello.')
      return true
    }
    connection.idle?.refresh()
    if (message.type === 'worldStatus' && !connection.accepted) this.world(connection, message)
    else if (message.type === 'error') this.viewerError(connection, message)
    else if (connection.accepted && connection.videoStarted
        && (message.type === 'videoReady' || message.type === 'videoFrame' || message.type === 'videoFallback')) {
      this.options.onVideo?.(message, this.videoSender(connection))
    } else if (message.type !== 'heartbeat') this.fail(connection, 'bad-message', `Unexpected ${message.type}.`)
    return true
  }

  private hello(connection: Connection, message: Extract<Inbound, { type: 'hello' }>) {
    const expected = Buffer.from(this.token)
    const received = Buffer.from(message.token)
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      this.fail(connection, 'bad-token', 'The token does not match.')
      return
    }
    if (!message.protocolVersions.includes(2)) {
      const reason = 'The Unreal viewer does not support control protocol 2.'
      this.fail(connection, 'unsupported-version', reason)
      if (!this.current) this.options.onWorld('refused', reason)
      return
    }
    const campus = Object.values(CAMPUS_LEVELS).find(({ level }) => level === this.options.requiredLevel)
    if (campus && !message.capabilities.includes(campus.capability)) {
      const reason = `The viewer lacks the ${campus.capability === 'pine-valley' ? 'Pine Valley' : campus.capability === 'old-town' ? 'Old Town' : 'Alamein campus'} check. Cook and install the updated viewer.`
      this.fail(connection, 'unsupported-version', reason)
      if (!this.current) {
        clearTimeout(this.connectDeadline)
        this.options.onWorld('refused', reason)
      }
      return
    }
    clearTimeout(connection.deadline)
    if (this.current) this.drop(this.current)
    this.current = connection
    connection.authenticated = true
    connection.capabilities = message.capabilities
    connection.readySessionId = this.sessionId
    this.options.onWorld('checking')
    this.send(connection, { type: 'ready', protocolVersion: 2, sessionId: this.sessionId, projectId: this.options.projectId })
    this.send(connection, { type: 'worldManifest', ...this.options.manifest })
    connection.deadline = setTimeout(() => this.fail(connection, 'timeout', 'No worldStatus arrived in time.'), this.timings.worldMs)
    connection.idle = setTimeout(() => this.fail(connection, 'timeout', 'The viewer stopped sending.'), this.timings.idleMs)
    connection.heartbeat = setInterval(() => {
      if (!connection.outbox.size) this.send(connection, { type: 'heartbeat' })
    }, this.timings.heartbeatMs)
  }

  private world(connection: Connection, status: Extract<Inbound, { type: 'worldStatus' }>) {
    clearTimeout(connection.deadline)
    const { manifest } = this.options
    const differences = (['worldId', 'obstacleCount', 'collidersDigest'] as const)
      .filter((field) => status[field] !== manifest[field])
      .map((field) => `${field} is ${status[field]}, expected ${manifest[field]}`)
    const error = status.maxPlacementErrorCm
    const level = this.options.requiredLevel
    if (level && (status.geometry !== 'authored' || status.level !== level)) {
      differences.push(`expected authored level ${level}, received ${status.level ?? status.geometry}. Rebuild and cook the campus.`)
    }
    if (error !== null && error > MAX_PLACEMENT_ERROR_CM) {
      differences.push(`maxPlacementErrorCm is ${error}, limit ${MAX_PLACEMENT_ERROR_CM}`)
    }
    if (!status.accepted) differences.unshift(status.reason ?? 'no reason given')
    clearTimeout(this.connectDeadline)
    if (differences.length) {
      this.refuse(connection, differences.join('; '))
      this.fail(connection, 'world-mismatch', differences.join('; '))
      return
    }
    connection.accepted = true
    this.options.onWorld(status.geometry === 'collision' ? 'verified' : 'unverified')
    if (this.sessionId !== connection.readySessionId) this.sendReset(connection)
    if (this.state !== undefined) this.sendSnapshot(connection)
    if (this.options.videoGpu && connection.capabilities.includes('shared-video-v1')) void this.startVideo(connection)
  }

  private async startVideo(connection: Connection) {
    const gpu = await this.options.videoGpu!().catch(() => ({ vendorId: 0, deviceId: 0 }))
    if (connection.closed || !connection.accepted) return
    connection.videoStarted = true
    this.videoSender(connection)({ type: 'videoStart', gpu })
  }

  private videoSender(connection: Connection): SendVideo {
    return (message) => {
      if (connection.accepted && connection.videoStarted) this.send(connection, message)
    }
  }

  private viewerError(connection: Connection, message: Extract<Inbound, { type: 'error' }>) {
    const lost = connection.accepted
    connection.accepted = false
    if (message.code === 'world-mismatch') this.refuse(connection, message.reason)
    else if (message.code === 'unsupported-version' || message.code === 'bad-token') {
      this.options.onWorld('refused', `The Unreal viewer closed the connection (${message.code}): ${message.reason}`)
    } else {
      console.warn(`[unreal] Viewer error ${message.code}: ${message.reason}`)
      if (lost) this.options.onWorld('checking')
    }
    this.drop(connection)
  }

  private refuse(connection: Connection, reason: string) {
    connection.accepted = false
    this.options.onWorld('refused', `The Unreal viewer's world does not match the simulation: ${reason}`)
  }

  private sendReset(connection: Connection) {
    connection.snapshotDue = true
    this.send(connection, { type: 'reset', sessionId: this.sessionId, reason: 'flight-start' })
  }

  private sendSnapshot(connection: Connection) {
    connection.snapshotDue = false
    const line = `${JSON.stringify({ type: 'snapshot', sessionId: this.sessionId, state: this.state })}\n`
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) console.warn('[unreal] The flight state is too large for a snapshot.')
    else connection.outbox.send(line, true)
  }

  private send(connection: Connection, message: object) {
    if (!connection.closed) connection.outbox.send(`${JSON.stringify(message)}\n`)
  }

  private fail(connection: Connection, code: string, reason: string) {
    if (connection.closed) return
    this.release(connection)
    connection.socket.end(`${JSON.stringify({ type: 'error', code, reason: reason.slice(0, 1_000) })}\n`)
    setTimeout(() => connection.socket.destroy(), 1_000).unref()
  }

  private drop(connection: Connection) {
    if (!connection.closed) this.release(connection)
    connection.socket.destroy()
  }

  private release(connection: Connection) {
    connection.closed = true
    if (connection.videoStarted) this.options.onVideoLost?.()
    // A lost viewer has to pass the world check again. A refusal clears `accepted` first and stays visible.
    if (connection.accepted) this.options.onWorld('checking')
    connection.accepted = false
    clearTimeout(connection.deadline)
    clearTimeout(connection.idle)
    clearInterval(connection.heartbeat)
    if (this.current === connection) this.current = undefined
  }
}
