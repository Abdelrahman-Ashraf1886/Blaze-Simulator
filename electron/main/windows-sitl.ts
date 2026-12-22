import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { dirname, join } from 'node:path'
import type { TwinFrame } from '../ipc/contract'
import type { TwinFrameSource } from './engine/digital-twin'
import { readUnrealPreview, unrealViewerArgs } from './local-unreal'
import { RendererControl, requiredLevel, viewerExitMessage, worldManifest, type RendererTimings, type WorldState } from './renderer-control'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)
const host = '127.0.0.1'
const telemetryPort = 5760
const simulationRateHz = 500 // Two 1 ms Blaze steps per virtual sensor update.
const flightLoopRateHz = 250 // ArduCopter requires gyro updates above 1.8× this rate.
const base = 'https://firmware.ardupilot.org/Tools/MissionPlanner/sitl/CopterStable/'
// Windows x64 Mission Planner build from ArduPilot 7881f7523ec89641bd8b12da40573f7bf38ea9d1.
const files = [
  ['ArduCopter.elf', 'arducopter.exe', 'a27fdec6bed959b942b985db0386d9fd0c8326fb9be95a994f9acd36ce07eba7'],
  ['cyggcc_s-seh-1.dll', 'cyggcc_s-seh-1.dll', 'f9a352fa9215ceb9a35b67ef8c7f178906a9dcc40b3819182b63f93fecb4faea'],
  ['cygiconv-2.dll', 'cygiconv-2.dll', '93bce514dee95a51a9a19abf5d2e65bab6a59fa6417e12697b0f5416efdfab58'],
  ['cygintl-8.dll', 'cygintl-8.dll', 'f7d78bedc3a7e5e6e43514cf9d450ff3f072c899d7143e4fda3404f5ded4fbaf'],
  ['cygstdc++-6.dll', 'cygstdc++-6.dll', '03b9e5308940ddac873c307dc0779bb2f3b1cb35126aa80e655741ef1dda3496'],
  ['cygwin1.dll', 'cygwin1.dll', 'ed9d5379061e5de79c3375cc62246c2142ea1c97d94f4d16bfbea6fb1b7fc889'],
] as const

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function firmware(directory: string, signal: AbortSignal) {
  await mkdir(directory, { recursive: true })
  await Promise.allSettled(files.map(async ([remote, local, hash]) => {
    const path = join(directory, local)
    const cached = await readFile(path).catch(() => undefined)
    if (cached && sha256(cached) === hash) return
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
}

export class WindowsSitl {
  private session?: Session

  constructor(
    private readonly root: string, private readonly engine: () => string, private readonly frames: TwinFrameSource,
    private readonly timings: Partial<RendererTimings> & { frameMs?: number } = {},
  ) {}

  async start(json: string) {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('One-click ArduCopter SITL requires Windows x64.')
    if (this.session) throw new Error('A SITL session is already running or stopping.')
    const session: Session = { abort: new AbortController(), children: [], ready: false }
    this.session = session
    const { signal } = session.abort
    let workingDir: string | undefined
    try {
      if (await tcpReady()) throw new Error('TCP port 5760 is already in use. Close the other simulator and try again.')
      const binary = await firmware(join(this.root, 'arducopter-7881f75'), signal)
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
      await writeFile(join(cwd, 'defaults.parm'), [...defaults, stdout].join('\n'), 'ascii')
      signal.throwIfAborted()

      const bridge = this.launch(session, 'Blaze bridge', engine,
        ['--autopilot', 'ardupilot-sitl', host + ':9002', model, '--sensor-profile-applied', '--unreal-view'], cwd)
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
      const copter = this.launch(session, 'ArduCopter', binary, [
        '--model', 'JSON:' + host, '--rate', String(simulationRateHz), '--defaults', 'defaults.parm',
        '--serial0', 'none', '--serial1', `tcp:${telemetryPort}`,
      ], cwd)
      let serialReady = false
      let copterOutput = ''
      copter.stderr?.on('data', (chunk: Buffer) => {
        copterOutput = (copterOutput + chunk.toString()).slice(-1024)
        serialReady ||= copterOutput.includes(`SERIAL1 on TCP port ${telemetryPort}`)
      })
      await this.waitFor(session, () => serialReady && physicsConnected, 'ArduCopter did not connect to Blaze physics and open the Mission Planner port.')
      session.ready = true
    } catch (error) {
      session.abort.abort()
      if (this.session === session) this.session = undefined
      throw new Error(session.error ?? ((error as Error).name === 'AbortError'
        ? 'SITL startup was cancelled.' : (error as Error).message), { cause: error })
    } finally {
      const cwd = workingDir
      if (cwd) {
        void Promise.all(session.children.map((child) => new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) resolve()
          else child.once('close', () => resolve())
        }))).then(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 })).catch(console.error)
      }
    }
  }

  async openUnrealViewer(executable: string, capture: boolean) {
    const session = this.session
    if (!session?.ready || session.abort.signal.aborted || !session.modelPath || !session.worldId) {
      throw new Error('Start SITL in Warehouse, Forest, City streets or AAST New Alamein first.')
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
      if (next.mode !== 'ardupilot-sitl') return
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
        throw new Error('No flight state arrived from the SITL bridge. Check that UDP port 14680 is free, then open Unreal again.')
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
      const args = unrealViewerArgs(modelPath, capture ? join(this.root, 'captures') : undefined, session.previewPath, endpoint)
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
    const viewer = session.viewer
    const closed = viewer && new Promise<void>((resolve) => viewer.once('close', () => resolve()))
    session.abort.abort()
    await closed
    if (this.session === session && session.ready) this.session = undefined
  }

  private launch(session: Session, name: string, path: string, args: string[], cwd: string) {
    const child = spawn(path, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal: session.abort.signal })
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
