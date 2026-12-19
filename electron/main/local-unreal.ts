import { spawn, type ChildProcess } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { FlightStepResult } from '../ipc/contract'

let sessionSequence = BigInt(Date.now()) * 1000n

export function unrealViewerArgs(modelPath: string, capturePath?: string, previewPath?: string): string[] {
  const args = [`-BlazeModel=${modelPath}`, '-windowed']
  if (capturePath) args.push('-BlazeCapture', `-BlazeOutput=${capturePath}`)
  args.push(...(previewPath ? ['-ForceRes', '-ResX=960', '-ResY=540', '-ini:Engine:[SystemSettings]:r.Streaming.PoolSize=512'] : ['-ResX=1280', '-ResY=720']))
  if (previewPath) args.push('-RenderOffscreen', '-nosplash', `-BlazePreview=${previewPath}`)
  return args
}

interface LocalView {
  abort: AbortController
  projectId: string
  worldId: string
  child?: ChildProcess
  previewPath?: string
}

export class LocalUnrealView {
  private view?: LocalView
  private error?: string
  private lastSent = -Infinity
  private sessionId = ''
  private socket?: ReturnType<typeof createSocket>

  private readonly directory: string

  constructor(directory: string) {
    this.directory = directory
  }

  async open(executable: string, model: string, capture: boolean) {
    if (this.view) throw new Error('The local Unreal viewer is already opening or open.')
    const { twinProjectId, twinWorldId } = JSON.parse(model)
    if (typeof twinProjectId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(twinProjectId)
        || !['warehouse', 'forest', 'city-street', 'alamein', 'project'].includes(twinWorldId)) {
      throw new Error('The Unreal preview needs a valid simulation world.')
    }
    this.error = undefined
    const view: LocalView = { projectId: twinProjectId, worldId: twinWorldId, abort: new AbortController() }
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
      const capturePath = capture ? join(this.directory, 'captures') : undefined
      view.previewPath = join(workingDir, 'preview.jpg')
      const child = spawn(executable, unrealViewerArgs(modelPath, capturePath, view.previewPath), {
        cwd: dirname(executable), signal: view.abort.signal, stdio: 'ignore',
      })
      view.child = child
      const directoryToRemove = workingDir
      child.once('close', (code) => {
        if (this.view === view) {
          if (code && !view.abort.signal.aborted) this.error = `The Unreal viewer stopped (exit ${code}).`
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
      if (this.view === view && !view.child) this.view = undefined
      if (workingDir && !view.child) await rm(workingDir, { recursive: true, force: true })
      throw error
    }
  }

  preview() { return readUnrealPreview(this.view?.previewPath) }

  status() { return { open: Boolean(this.view?.child), error: this.error } }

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
  }

  publish(diagnostic: FlightStepResult['diagnostic']) {
    if (!this.view?.child || !this.socket || this.view.abort.signal.aborted) return
    const now = performance.now()
    if (now - this.lastSent < 33) return
    this.lastSent = now
    const packet = JSON.stringify({
      version: 1, projectId: this.view.projectId, worldId: this.view.worldId,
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
