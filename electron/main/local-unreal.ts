import { spawn, type ChildProcess } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { UnrealVideo } from './unreal-video'
import type { FlightStepResult } from '../ipc/contract'
import { RendererControl, requiredLevel, viewerExitMessage, worldManifest, type RendererTimings, type WorldState } from './renderer-control'

let sessionSequence = BigInt(Date.now()) * 1000n

export function unrealViewerArgs(
  modelPath: string, capturePath?: string, previewPath?: string, control?: { port: number; token: string },
  pictureHeight?: unknown, sharedVideo = Boolean(previewPath),
): string[] {
  const args = [`-BlazeModel=${modelPath}`, '-windowed']
  if (control) args.push(`-BlazeControl=127.0.0.1:${control.port}`, `-BlazeControlToken=${control.token}`)
  if (capturePath) args.push('-BlazeCapture', `-BlazeOutput=${capturePath}`)
  // The authored worlds draw the picture at the size of the viewer's window. The others are always 960×540.
  const height = pictureHeight === 1080 || pictureHeight === 720 ? pictureHeight : 540
  args.push(...(previewPath ? ['-ForceRes', `-ResX=${height / 9 * 16}`, `-ResY=${height}`, '-ini:Engine:[SystemSettings]:r.Streaming.PoolSize=512'] : ['-ResX=1280', '-ResY=720']))
  if (previewPath) args.push('-RenderOffscreen', '-nosplash', `-BlazePreview=${previewPath}`)
  if (previewPath && sharedVideo) {
    const videoHeight = pictureHeight === 720 ? 720 : 1080
    args.push('-BlazeVideo=shared', `-BlazeVideoSize=${videoHeight / 9 * 16}x${videoHeight}`)
  }
  return args
}

interface LocalView {
  abort: AbortController
  projectId: string
  worldId: string
  child?: ChildProcess
  previewPath?: string
  control?: RendererControl
  world: WorldState
  video?: UnrealVideo
}

export class LocalUnrealView {
  private view?: LocalView
  private error?: string
  private lastSent = -Infinity
  private sessionId = ''
  private socket?: ReturnType<typeof createSocket>

  private worldError?: string
  private latest?: FlightStepResult['diagnostic']['state']

  private readonly directory: string
  private readonly timings?: Partial<RendererTimings>

  constructor(directory: string, timings?: Partial<RendererTimings>) {
    this.directory = directory
    this.timings = timings
  }

  async open(executable: string, model: string, capture: boolean, video?: UnrealVideo) {
    if (this.view) throw new Error('The local Unreal viewer is already opening or open.')
    const parsed = JSON.parse(model)
    const { twinProjectId, twinWorldId } = parsed
    if (typeof twinProjectId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(twinProjectId)
        || !['warehouse', 'forest', 'city-street', 'alamein', 'alamein-v9', 'pine-valley', 'old-town', 'project'].includes(twinWorldId)) {
      throw new Error('The Unreal preview needs a valid simulation world.')
    }
    const manifest = worldManifest(twinWorldId, parsed)
    this.error = undefined
    this.worldError = undefined
    const view: LocalView = { projectId: twinProjectId, worldId: twinWorldId, abort: new AbortController(), world: 'checking', video }
    this.view = view
    let workingDir: string | undefined
    try {
      await mkdir(this.directory, { recursive: true })
      workingDir = await mkdtemp(join(this.directory, 'session-'))
      const modelPath = join(workingDir, 'model.json')
      await writeFile(modelPath, model, 'utf8')
      view.abort.signal.throwIfAborted()
      const socket = createSocket('udp4')
      socket.on('error', (error) => { if (this.view === view) this.error = error.message })
      this.socket = socket
      this.reset()
      const control = new RendererControl({
        projectId: view.projectId, manifest, requiredLevel: requiredLevel(twinWorldId, parsed), sessionId: this.sessionId, timings: this.timings,
        videoGpu: video && (() => video.gpu()),
        onVideo: (message, send) => video?.receive(message, send),
        onVideoLost: () => video?.disconnected(),
        onWorld: (world, error) => {
          if (this.view !== view) return
          view.world = world
          this.worldError = error
        },
      })
      view.control = control
      // A paused flight sends no step, so a new viewer starts from the last one.
      if (this.latest) control.publish(this.latest)
      view.abort.signal.addEventListener('abort', () => void control.close())
      const endpoint = await control.start()
      view.abort.signal.throwIfAborted()
      const capturePath = capture ? join(this.directory, 'captures') : undefined
      view.previewPath = join(workingDir, 'preview.jpg')
      const args = unrealViewerArgs(modelPath, capturePath, view.previewPath, endpoint, parsed.visualization?.pictureHeight, Boolean(video))
      if (['alamein', 'alamein-v9', 'pine-valley', 'old-town'].includes(twinWorldId) && parsed.visualization?.campusView === 'onboard') args.push('-BlazeOnboard')
      const child = spawn(executable, args, {
        cwd: dirname(executable), signal: view.abort.signal, stdio: 'ignore',
      })
      view.child = child
      const directoryToRemove = workingDir
      child.once('close', (code) => {
        void control.close()
        if (this.view === view) {
          if (code && !view.abort.signal.aborted) this.error = viewerExitMessage(code, view.worldId)
          this.view = undefined
          this.socket = undefined
          socket.close()
        }
        void rm(directoryToRemove, { recursive: true, force: true }).catch(console.error)
      })
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
    } catch (error) {
      void view.control?.close()
      if (this.view === view && !view.child) {
        this.view = undefined
        this.socket?.close()
        this.socket = undefined
      }
      if (workingDir && !view.child) await rm(workingDir, { recursive: true, force: true })
      throw error
    }
  }

  async preview(sharedDrawn = false) {
    const view = this.view
    if (!view || (sharedDrawn && view.video?.active) || view.video?.fallback?.jpeg === false) return
    if (!view.control?.accepted && !view.video?.fallback?.jpeg) return
    return readUnrealPreview(view.previewPath)
  }

  videoDrawFailed() { this.view?.video?.drawFailed() }

  status() {
    return { open: Boolean(this.view?.child), error: this.error ?? this.worldError, world: this.view?.world,
      ...(this.view?.video?.fallback && { videoFallback: this.view.video.fallback }) }
  }

  async stop() {
    const view = this.view
    if (!view) return
    const closed = view.child && new Promise<void>((resolve) => view.child!.once('close', () => resolve()))
    view.abort.abort()
    await closed
  }

  reset() {
    this.sessionId = (++sessionSequence).toString().padStart(20, '0')
    this.lastSent = -Infinity
    this.view?.control?.reset(this.sessionId)
  }

  /** The flight is over: a viewer opened later must not show its last pose. */
  flightEnded() { this.latest = undefined }

  publish(diagnostic: FlightStepResult['diagnostic']) {
    this.latest = diagnostic.state
    const view = this.view
    if (!view?.control || view.abort.signal.aborted) return
    view.control.publish(diagnostic.state)
    if (!view.child || !this.socket || !view.control.accepted) return
    const now = performance.now()
    if (now - this.lastSent < (view.video?.active ? 15 : 33)) return
    this.lastSent = now
    const packet = JSON.stringify({
      version: 1, projectId: view.projectId, worldId: view.worldId,
      sessionId: this.sessionId, diagnostic: { state: diagnostic.state },
    })
    this.socket.send(packet, 14681, '127.0.0.1', (error) => {
      if (error) console.warn('[unreal] Could not forward the local pose', error.message)
    })
  }
}

export async function readUnrealPreview(path?: string, maxAgeMs = Infinity) {
  if (!path) return undefined
  try {
    if (Number.isFinite(maxAgeMs) && Date.now() - (await stat(path)).mtimeMs > maxAgeMs) return undefined
    return `data:image/jpeg;base64,${(await readFile(path)).toString('base64')}`
  }
  catch (error) {
    if (['ENOENT', 'EPERM', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined
    throw error
  }
}
