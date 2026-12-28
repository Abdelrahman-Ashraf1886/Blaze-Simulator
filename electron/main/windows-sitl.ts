import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createConnection, createServer, type AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import type { TwinFrame } from '../ipc/contract'
import type { TwinFrameSource } from './engine/digital-twin'
import { readUnrealPreview, unrealViewerArgs } from './local-unreal'
import { RendererControl, requiredLevel, viewerExitMessage, worldManifest, type RendererTimings, type WorldState } from './renderer-control'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { z } from 'zod'
import { ALAMEIN_HOME, benchRecord, homeArgument, planAutopilot, type AutopilotPlan, type AutopilotRequest, type AutopilotState, type Profile } from '../ipc/firmware'
import { TWIN_WORLD_IDS, type TwinWorldId } from '../../src/domain/twin-worlds'
import { AutopilotLink } from './autopilot-link'
import { savedParameterLines, type AutopilotStore } from './autopilot-store'

const run = promisify(execFile)
const host = '127.0.0.1'
const telemetryPort = 5760
const simulationRateHz = 500 // Two 1 ms Blaze steps per virtual sensor update.
const flightLoopRateHz = 250 // ArduCopter requires gyro updates above 1.8× this rate.
const base = 'https://firmware.ardupilot.org/Tools/MissionPlanner/sitl/CopterStable/'
type FirmwareFile = readonly [remote: string, local: string, sha256: string]
// Windows x64 Mission Planner builds. ArduPilot keeps only the newest one, so 4.7.3 is used where it is already on the computer.
/** ArduCopter 4.7.3, ArduPilot 7881f7523ec89641bd8b12da40573f7bf38ea9d1. */
const stable: readonly FirmwareFile[] = [
  ['ArduCopter.elf', 'arducopter.exe', 'a27fdec6bed959b942b985db0386d9fd0c8326fb9be95a994f9acd36ce07eba7'],
  ['cyggcc_s-seh-1.dll', 'cyggcc_s-seh-1.dll', 'f9a352fa9215ceb9a35b67ef8c7f178906a9dcc40b3819182b63f93fecb4faea'],
  ['cygiconv-2.dll', 'cygiconv-2.dll', '93bce514dee95a51a9a19abf5d2e65bab6a59fa6417e12697b0f5416efdfab58'],
  ['cygintl-8.dll', 'cygintl-8.dll', 'f7d78bedc3a7e5e6e43514cf9d450ff3f072c899d7143e4fda3404f5ded4fbaf'],
  ['cygstdc++-6.dll', 'cygstdc++-6.dll', '03b9e5308940ddac873c307dc0779bb2f3b1cb35126aa80e655741ef1dda3496'],
  ['cygwin1.dll', 'cygwin1.dll', 'ed9d5379061e5de79c3375cc62246c2142ea1c97d94f4d16bfbea6fb1b7fc889'],
]
/** ArduCopter 4.7.4-beta1, ArduPilot 87818d913b8d65f954a31dccbca64999e1b83dcb, served since 9 December 2026. */
const current: readonly FirmwareFile[] = [
  ['ArduCopter.elf', 'arducopter.exe', 'ce13268183ba588eeb3719478f3556b1d4353f09b1859082bd33ac8a795ac637'],
  ['cyggcc_s-seh-1.dll', 'cyggcc_s-seh-1.dll', 'f9a352fa9215ceb9a35b67ef8c7f178906a9dcc40b3819182b63f93fecb4faea'],
  ['cygiconv-2.dll', 'cygiconv-2.dll', '49469d20bffbed5b97dd024bcd11671bd5fe8116e87e0aa728cb94de663b23e1'],
  ['cygintl-8.dll', 'cygintl-8.dll', '2ab93925543498d047ff0d5ce907e0a359251f23e91ab4945ca8f15250d54bf3'],
  ['cygstdc++-6.dll', 'cygstdc++-6.dll', 'a100193fb2463ab08888dac897eb836411a3312b3e827fa5e5329827b5c261ac'],
  ['cygwin1.dll', 'cygwin1.dll', 'ed9d5379061e5de79c3375cc62246c2142ea1c97d94f4d16bfbea6fb1b7fc889'],
]

export const autopilotProfileSchema = z.strictObject({
  stack: z.enum(['px4', 'ardupilot', 'betaflight', 'inav', 'esp32', 'custom']), mode: z.enum(['SITL', 'HITL']),
  auxiliary: z.boolean().optional(), rtk: z.boolean().optional(), propellersOff: z.boolean().optional(),
  build: z.string().max(80).optional(), port: z.string().max(80), board: z.string().max(80),
})

export const autopilotRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('state') }),
  z.strictObject({ type: z.literal('saveMission'), name: z.string().trim().min(1).max(60) }),
  z.strictObject({ type: z.enum(['loadMission', 'deleteMission']), id: z.uuid() }),
  z.strictObject({ type: z.literal('failure'), kind: z.enum(['gps', 'motor', 'radio']), motor: z.int().min(1).max(4).optional(),
    failed: z.boolean(), delayS: z.number().min(0).max(600).optional() })
    .refine(({ kind, motor }) => (kind === 'motor') === (motor !== undefined), 'Choose a motor for a motor failure only.'),
])

/** A port nothing else uses, for Blaze's own telemetry link. */
async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, host, resolve) })
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

const verified = async (path: string, hash: string) => {
  const bytes = await readFile(path).catch(() => undefined)
  return bytes !== undefined && sha256(bytes) === hash
}

async function firmware(root: string, signal: AbortSignal) {
  const kept = join(root, 'arducopter-7881f75')
  if ((await Promise.all(stable.map(([, local, hash]) => verified(join(kept, local), hash)))).every(Boolean)) return join(kept, 'arducopter.exe')
  const directory = join(root, 'arducopter-87818d9')
  await mkdir(directory, { recursive: true })
  await Promise.allSettled(current.map(async ([remote, local, hash]) => {
    const path = join(directory, local)
    if (await verified(path, hash)) return
    const response = await fetch(base + encodeURIComponent(remote), {
      signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
      redirect: 'error',
    })
    if (!response.ok) throw new Error(`Download failed (${response.status}) for ${remote}.`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (sha256(bytes) !== hash) throw new Error(`ArduPilot changed ${remote}. Update Blaze to get a verified SITL build.`)
    const temporary = path + '.download'
    await writeFile(temporary, bytes)
    await rename(temporary, path)
  })).then((results) => {
    const failed = results.find((result) => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  })
  return join(directory, 'arducopter.exe')
}

function tcpReady() {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host, port: telemetryPort })
    const finish = (ready: boolean) => { socket.destroy(); resolve(ready) }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.setTimeout(300, () => finish(false))
  })
}

interface Session {
  abort: AbortController
  children: ChildProcess[]
  mode: TwinFrame['mode']
  ready: boolean
  modelPath?: string
  worldId?: string
  model?: Parameters<typeof worldManifest>[1] & Parameters<typeof requiredLevel>[1] & { twinProjectId?: unknown }
  viewer?: ChildProcess
  opening?: Promise<void>
  world?: WorldState
  worldError?: string
  previewPath?: string
  viewerError?: string
  error?: string
  copter?: { link: AutopilotLink; projectId: string; world: TwinWorldId | 'project'; hasGps: boolean; saveParameters: () => Promise<void> }
}

export class WindowsSitl {
  private session?: Session

  constructor(
    private readonly root: string, private readonly engine: () => string, private readonly frames: TwinFrameSource,
    private readonly store: AutopilotStore,
    private readonly timings: Partial<RendererTimings> & { frameMs?: number } = {},
  ) {}

  /** ArduCopter SITL runs here from start to finish. Every other choice opens a link that the user's firmware or board joins. */
  async start(profile: Profile, json: string) {
    const { vehicleLoad, flightStart, twinWorldId, twinProjectId, sensorProfile } = JSON.parse(json)
    const model = { vehicleLoad, flightStart, twinWorldId, twinProjectId, sensorProfile }
    const plan = planAutopilot(profile, model, process.platform === 'win32')
    if (typeof plan === 'string') throw new Error(plan)
    if (plan.adapter === 'ardupilot-sitl') return this.startArduCopter(json)
    return this.startLink(profile, plan, model, json)
  }

  private async startLink(
    profile: Profile, plan: AutopilotPlan, model: Parameters<typeof benchRecord>[1] & { twinProjectId?: unknown }, json: string,
  ) {
    if (this.session) throw new Error('A SITL session is already running or stopping.')
    const session: Session = { abort: new AbortController(), children: [], ready: false, mode: plan.adapter }
    this.session = session
    const { signal } = session.abort
    let workingDir: string | undefined
    try {
      await mkdir(this.root, { recursive: true })
      const cwd = workingDir = await mkdtemp(join(this.root, 'session-'))
      // The viewer reads the full model. The engine also needs the channels and, on the campus, the sensors and home.
      session.modelPath = join(cwd, 'model.json')
      session.worldId = model.twinWorldId
      session.model = JSON.parse(json)
      await writeFile(session.modelPath, json, 'utf8')
      const linkPath = join(cwd, 'link.json')
      await writeFile(linkPath, JSON.stringify({
        ...model, motorChannels: plan.motorChannels, ...(plan.sensorSuite && { sensorSuite: plan.sensorSuite, home: ALAMEIN_HOME }),
      }), 'utf8')
      const record = benchRecord(profile, model, plan)
      const records = join(this.root, 'records')
      const recordPath = join(records, randomUUID() + '.json')
      await mkdir(records, { recursive: true })
      await writeFile(recordPath, JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 })
      signal.throwIfAborted()
      const link = this.launch(session, 'The autopilot link', this.engine(),
        ['--autopilot', plan.adapter, plan.endpoint, linkPath, ...plan.args, ...(session.worldId ? ['--unreal-view'] : [])], cwd)
      link.once('close', (code, reason) => {
        void writeFile(recordPath, JSON.stringify({ ...record, state: 'closed', code, signal: reason, ended: new Date().toISOString() }, null, 2))
          .catch((error) => console.error('[autopilot] record update failed', error))
      })
      let output = ''
      link.stderr?.on('data', (chunk: Buffer) => { output = (output + chunk.toString()).slice(-1024) })
      // A serial adapter prints nothing once its port is open. It exits at once when it cannot open the port.
      const opened = Date.now() + 1_000
      await this.waitFor(session, () => output.includes('Waiting for') || (profile.mode === 'HITL' && Date.now() >= opened),
        'The autopilot link did not open.')
      session.ready = true
    } catch (error) {
      session.abort.abort()
      if (this.session === session) this.session = undefined
      throw new Error(session.error ?? ((error as Error).name === 'AbortError'
        ? 'The autopilot start was cancelled.' : (error as Error).message), { cause: error })
    } finally {
      this.cleanUp(session, workingDir)
    }
  }

  private async startArduCopter(json: string) {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('One-click ArduCopter SITL requires Windows x64.')
    if (this.session) throw new Error('A SITL session is already running or stopping.')
    const session: Session = { abort: new AbortController(), children: [], ready: false, mode: 'ardupilot-sitl' }
    this.session = session
    const { signal } = session.abort
    let workingDir: string | undefined
    try {
      if (await tcpReady()) throw new Error('TCP port 5760 is already in use. Close the other simulator and try again.')
      const binary = await firmware(this.root, signal)
      signal.throwIfAborted()
      workingDir = await mkdtemp(join(this.root, 'session-'))
      const cwd = workingDir
      const model = join(cwd, 'model.json')
      await writeFile(model, json, 'utf8')
      const engine = this.engine()
      const { stdout } = await run(engine, ['--autopilot', 'ardupilot-params', model], { windowsHide: true, timeout: 15_000, signal })
      const modelData = JSON.parse(json)
      session.modelPath = model
      session.worldId = modelData.twinWorldId
      session.model = modelData
      const capacityC: unknown = modelData.vehicleLoad?.propulsion?.battery?.capacityC
      // Match ArduPilot's Copter SITL calibration defaults for the sensors
      // present in this profile. Secondary IMUs are deliberately absent.
      const defaults = [
        'FRAME_CLASS,1', 'FRAME_TYPE,1', 'BATT_MONITOR,4', 'SERIAL1_PROTOCOL,2',
        `SIM_RATE_HZ,${simulationRateHz}`, `SCHED_LOOP_RATE,${flightLoopRateHz}`,
        'COMPASS_OFS_X,5', 'COMPASS_OFS_Y,13', 'COMPASS_OFS_Z,-18',
        ...['X', 'Y', 'Z'].flatMap((axis) => [
          `INS_ACCOFFS_${axis},0.001`, `INS_ACCSCAL_${axis},1.001`,
          `INS_ACC2OFFS_${axis},0`, `INS_ACC2SCAL_${axis},1`,
          `INS_ACC3OFFS_${axis},0`, `INS_ACC3SCAL_${axis},1`,
        ]),
        ...[1, 2, 3, 4].flatMap((channel) => [
          `RC${channel}_MIN,1000`, `RC${channel}_MAX,2000`, `RC${channel}_TRIM,1500`,
        ]),
      ]
      if (typeof capacityC === 'number' && Number.isFinite(capacityC) && capacityC > 0) {
        defaults.push(`BATT_CAPACITY,${Math.round(capacityC / 3.6)}`)
      }
      const own = [...defaults, stdout].join('\n')
      const projectId = typeof modelData.twinProjectId === 'string' ? modelData.twinProjectId as string : undefined
      // The user's own changes from earlier flights. Losing them must not stop this one.
      const saved = projectId ? await this.store.parameters(projectId).catch((error) => { console.error('[autopilot] saved settings', error); return {} }) : {}
      await writeFile(join(cwd, 'defaults.parm'), [own.trimEnd(), ...savedParameterLines(saved, own), ''].join('\n'), 'ascii')
      signal.throwIfAborted()

      const bridge = this.launch(session, 'Blaze bridge', engine,
        ['--autopilot', 'ardupilot-sitl', host + ':9002', model, '--sensor-profile-applied', '--unreal-view', '--practice-failures'], cwd, 'pipe')
      let bridgeReady = false
      let physicsConnected = false
      let bridgeOutput = ''
      bridge.stderr?.on('data', (chunk: Buffer) => {
        bridgeOutput = (bridgeOutput + chunk.toString()).slice(-1024)
        bridgeReady ||= bridgeOutput.includes('Waiting for ArduPilot JSON at')
        physicsConnected ||= bridgeOutput.includes('ArduPilot JSON connected from')
      })
      await this.waitFor(session, () => bridgeReady, 'The Blaze physics bridge did not start.')
      // The upstream Windows build exits when a client disconnects from SERIAL0.
      // Use its secondary MAVLink UART at the same Mission Planner TCP port.
      const linkPort = await freePort()
      const home = homeArgument(modelData.twinWorldId)
      const copter = this.launch(session, 'ArduCopter', binary, [
        '--model', 'JSON:' + host, '--rate', String(simulationRateHz), '--defaults', 'defaults.parm',
        '--serial0', 'none', '--serial1', `tcp:${telemetryPort}`, '--serial2', `tcp:${linkPort}`,
        ...(home ? ['--home', home] : []),
      ], cwd)
      let serialReady = false
      let copterOutput = ''
      copter.stderr?.on('data', (chunk: Buffer) => {
        copterOutput = (copterOutput + chunk.toString()).slice(-1024)
        serialReady ||= copterOutput.includes(`SERIAL1 on TCP port ${telemetryPort}`)
      })
      await this.waitFor(session, () => serialReady && physicsConnected, 'ArduCopter did not connect to Blaze physics and open the Mission Planner port.')
      if (projectId) this.linkCopter(session, bridge, linkPort, projectId, modelData)
      session.ready = true
    } catch (error) {
      session.abort.abort()
      if (this.session === session) this.session = undefined
      throw new Error(session.error ?? ((error as Error).name === 'AbortError'
        ? 'SITL startup was cancelled.' : (error as Error).message), { cause: error })
    } finally {
      this.cleanUp(session, workingDir)
    }
  }

  private linkCopter(session: Session, bridge: ChildProcess, port: number, projectId: string, model: { twinWorldId?: unknown; sensorProfile?: { gps?: unknown } }) {
    let changed: Record<string, number> = {}
    let timer: NodeJS.Timeout | undefined
    const saveParameters = async () => {
      clearTimeout(timer)
      timer = undefined
      const values = changed
      changed = {}
      if (Object.keys(values).length) await this.store.setParameters(projectId, values)
    }
    const link = new AutopilotLink(port, (name, value) => {
      changed[name] = value
      timer ??= setTimeout(() => void saveParameters().catch((error) => console.error('[autopilot] settings not saved', error)), 300)
    }, (motor, failed) => { bridge.stdin?.write(`motor ${motor} ${failed ? 'off' : 'on'}\n`) })
    bridge.stdin?.on('error', () => {})
    session.copter = { link, projectId, saveParameters, hasGps: model.sensorProfile?.gps !== false,
      world: TWIN_WORLD_IDS.find((id) => id === model.twinWorldId) ?? 'project' }
    session.abort.signal.addEventListener('abort', () => {
      link.close()
      void saveParameters().catch((error) => console.error('[autopilot] settings not saved', error))
    })
  }

  /** Missions and practice failures of the running ArduCopter. Null for a flight stack that Blaze does not run itself. */
  async autopilot(request: AutopilotRequest): Promise<AutopilotState | null> {
    const session = this.session
    const copter = session?.copter
    if (!session || !copter || session.abort.signal.aborted) {
      if (request.type === 'state') return null
      throw new Error('Start a flight with ArduCopter SITL first.')
    }
    const { link, projectId, world, hasGps } = copter
    if (request.type === 'saveMission') {
      const lists = await link.readMissions()
      // ArduPilot always keeps its home point first in the list.
      if (lists.waypoints.length < 2 && !lists.fence.length && !lists.rally.length) {
        throw new Error('ArduCopter has no mission yet. Write one from your ground station first.')
      }
      await this.store.addMission(projectId, world, { name: request.name, ...lists })
    } else if (request.type === 'loadMission') {
      const mission = (await this.store.missions(projectId, world)).find(({ id }) => id === request.id)
      if (!mission) throw new Error('This mission is no longer saved.')
      await link.writeMissions(mission)
    } else if (request.type === 'deleteMission') await this.store.deleteMission(projectId, world, request.id)
    else if (request.type === 'failure') {
      if (request.kind === 'gps' && !hasGps) throw new Error('This drone has no GPS.')
      await link.setFailure(request.kind, request.motor, request.failed, request.delayS)
    }
    const missions = await this.store.missions(projectId, world)
    return { ready: link.ready, hasGps, failures: [...link.failures],
      missions: missions.map(({ id, name, savedAt, waypoints, fence, rally }) =>
        ({ id, name, savedAt, waypoints: Math.max(0, waypoints.length - 1), fence: fence.length, rally: rally.length })) }
  }

  private closed(session: Session) {
    return Promise.all(session.children.map((child) => new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) resolve()
      else child.once('close', () => resolve())
    })))
  }

  /** Deletes the session's files once every program that uses them has closed. */
  private cleanUp(session: Session, cwd?: string) {
    if (!cwd) return
    void this.closed(session).then(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 })).catch(console.error)
  }

  async openUnrealViewer(executable: string, capture: boolean) {
    const session = this.session
    if (!session?.ready || session.abort.signal.aborted || !session.modelPath || !session.worldId) {
      throw new Error('Start the autopilot in one of the simulator worlds first.')
    }
    if (session.opening) return session.opening
    if (session.viewer) return
    session.opening = this.launchViewer(session, executable, capture).finally(() => { session.opening = undefined })
    return session.opening
  }

  private async launchViewer(session: Session, executable: string, capture: boolean) {
    const modelPath = session.modelPath!
    const model = session.model!
    const projectId = model.twinProjectId
    if (typeof projectId !== 'string') throw new Error('The SITL model has no project, so Unreal cannot follow it.')
    const manifest = worldManifest(session.worldId!, model)
    const { signal } = session.abort
    session.viewerError = undefined
    session.world = undefined
    session.worldError = undefined

    // The bridge sends the poses itself. The desktop only needs its session ID and latest state.
    let frame: TwinFrame | undefined
    let control: RendererControl | undefined
    let closed = false
    const arrived = new AbortController()
    const startedAt = (sessionId: string) => BigInt(sessionId.split('-')[0]!)
    const unwatch = this.frames(projectId, (next) => {
      if (next.mode !== session.mode) return
      if (frame && next.sessionId !== frame.sessionId) {
        if (startedAt(next.sessionId) <= startedAt(frame.sessionId)) return
        control?.reset(next.sessionId)
      }
      frame = next
      control?.publish(next.diagnostic.state)
      arrived.abort()
    })
    const close = () => {
      closed = true
      unwatch()
      signal.removeEventListener('abort', close)
      void control?.close()
    }
    signal.addEventListener('abort', close)
    try {
      if (!frame) {
        await delay(this.timings.frameMs ?? 5_000, undefined, { signal: AbortSignal.any([signal, arrived.signal]) })
          .catch(() => {})
      }
      signal.throwIfAborted()
      if (!frame) {
        throw new Error('No flight state arrived from the autopilot link. Check that UDP port 14680 is free, then start again.')
      }
      control = new RendererControl({
        projectId, manifest, requiredLevel: requiredLevel(session.worldId!, model), sessionId: frame.sessionId, timings: this.timings,
        onWorld: (world, error) => {
          if (closed) return
          session.world = world
          session.worldError = error
        },
      })
      control.publish(frame.diagnostic.state)
      const endpoint = await control.start()
      signal.throwIfAborted()
      session.world ??= 'checking'
      session.previewPath = join(dirname(modelPath), 'preview.jpg')
      const args = unrealViewerArgs(modelPath, capture ? join(this.root, 'captures') : undefined, session.previewPath, endpoint, model.visualization?.pictureHeight, false)
      await new Promise<void>((resolve, reject) => {
        const viewer = spawn(executable, args, { cwd: dirname(executable), stdio: 'ignore', signal })
        session.viewer = viewer
        session.children.push(viewer)
        viewer.once('spawn', resolve)
        viewer.once('error', reject)
        viewer.once('exit', (code) => {
          if (code && !signal.aborted) session.viewerError = viewerExitMessage(code, session.worldId)
        })
        viewer.once('close', () => {
          close()
          session.viewer = undefined
          session.world = undefined
        })
      })
    } catch (error) {
      close()
      throw error
    }
  }

  preview() {
    const session = this.session
    return readUnrealPreview(session?.world === 'verified' || session?.world === 'unverified' ? session.previewPath : undefined, 3_000)
  }

  status() {
    return {
      running: this.session?.ready === true && !this.session.abort.signal.aborted,
      error: this.session?.error,
      unrealOpen: this.session?.viewer !== undefined,
      viewerError: this.session?.viewerError ?? this.session?.worldError,
      world: this.session?.world,
    }
  }

  async stop() {
    const session = this.session
    if (!session) return
    session.abort.abort()
    // The next flight needs the same ports, so this one has to be gone first.
    await this.closed(session)
    if (this.session === session && session.ready) this.session = undefined
  }

  private launch(session: Session, name: string, path: string, args: string[], cwd: string, input: 'ignore' | 'pipe' = 'ignore') {
    const child = spawn(path, args, { cwd, windowsHide: true, stdio: [input, 'pipe', 'pipe'], signal: session.abort.signal })
    let tail = ''
    const capture = (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-1200) }
    child.stdout?.on('data', capture)
    child.stderr?.on('data', capture)
    const fail = (message: string) => {
      if (session.abort.signal.aborted) return
      session.error = message + (tail.trim() ? '\n' + tail.trim() : '')
      session.abort.abort()
    }
    child.on('error', (error) => fail(`${name} could not start. ${error.message}`))
    child.once('exit', (code) => fail(`${name} stopped (exit ${code}).`))
    session.children.push(child)
    return child
  }

  private async waitFor(session: Session, ready: () => boolean | Promise<boolean>, message: string) {
    const { signal } = session.abort
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      signal.throwIfAborted()
      if (await ready()) return
      await delay(150, undefined, { signal })
    }
    throw new Error(message)
  }
}
