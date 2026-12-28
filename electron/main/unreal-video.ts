import { app, sharedTexture, type BrowserWindow } from 'electron'
import type { SendVideo, VideoGpu, VideoMessage } from './renderer-control'

let generation = 0

interface VideoStream {
  number: number
  generation: number
  width: number
  height: number
  handles: Buffer[]
  lastFrames: number[]
  busy: Set<number>
  send: SendVideo
}

export class UnrealVideo {
  private readonly window: BrowserWindow
  private stream?: VideoStream
  private lastStream = 0
  fallback?: { reason: string; jpeg: boolean }

  constructor(window: BrowserWindow) { this.window = window }

  get active() { return this.stream !== undefined }

  async gpu(): Promise<VideoGpu> {
    const info = await app.getGPUInfo('complete') as { gpuDevice?: (VideoGpu & { active?: boolean })[] }
    const gpu = info.gpuDevice?.find((device) => device.active)
    return { vendorId: gpu?.vendorId ?? 0, deviceId: gpu?.deviceId ?? 0 }
  }

  receive(message: VideoMessage, send: SendVideo) {
    switch (message.type) {
      case 'videoReady':
        if (message.stream <= this.lastStream) return
        this.lastStream = message.stream
        this.fallback = undefined
        this.stream = {
          number: message.stream, generation: this.resetPicture(), width: message.width, height: message.height,
          handles: message.handles.map((handle) => {
            const bytes = Buffer.alloc(8)
            bytes.writeBigUInt64LE(BigInt(handle))
            return bytes
          }),
          lastFrames: [], busy: new Set(), send,
        }
        break
      case 'videoFrame':
        void this.frame(message)
        break
      case 'videoFallback': {
        const reason = message.code === 'gpu-mismatch'
          ? 'Vinci and Unreal use different graphics cards. Choose High performance in Graphics settings and restart Vinci.'
          : this.fallback?.reason ?? (message.reason || 'Unreal could not share its picture.')
        this.useFallback(reason, message.jpeg)
        break
      }
    }
  }

  disconnected() {
    this.lastStream = 0
    this.useFallback('The connection to the Unreal viewer was lost.', this.fallback?.jpeg ?? true)
  }

  drawFailed() {
    this.stopSharing('Vinci could not draw the shared picture.')
  }

  private stopSharing(reason: string) {
    const stream = this.stream
    if (!stream) return
    this.useFallback(reason, true)
    stream.send({ type: 'videoStop', reason })
  }

  private useFallback(reason: string, jpeg: boolean) {
    this.stream = undefined
    this.fallback = { reason, jpeg }
    this.resetPicture()
  }

  private resetPicture() {
    const next = ++generation
    if (!this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send('viewport:unrealVideoReset', next)
    }
    return next
  }

  private async frame(message: Extract<VideoMessage, { type: 'videoFrame' }>) {
    const stream = this.stream
    const { buffer, frame } = message
    const handle = stream?.handles[buffer]
    if (!stream || message.stream !== stream.number || !handle
        || frame <= (stream.lastFrames[buffer] ?? 0) || stream.busy.has(buffer)) return
    stream.lastFrames[buffer] = frame
    stream.busy.add(buffer)
    const release = () => {
      if (stream.lastFrames[buffer] !== frame || !stream.busy.delete(buffer)) return
      stream.send({ type: 'videoRelease', stream: stream.number, buffer, frame })
    }
    if (this.window.isDestroyed() || this.window.webContents.isDestroyed()) return release()

    let texture: Electron.SharedTextureImported
    try {
      texture = sharedTexture.importSharedTexture({
        textureInfo: {
          pixelFormat: 'bgra', codedSize: { width: stream.width, height: stream.height },
          colorSpace: { primaries: 'bt709', transfer: 'srgb', matrix: 'rgb', range: 'full' },
          timestamp: Math.round(performance.now() * 1000), handle: { ntHandle: handle },
        },
        allReferencesReleased: release,
      })
    } catch {
      release()
      if (this.stream === stream) this.stopSharing('Vinci could not open the shared graphics texture.')
      return
    }
    try {
      await sharedTexture.sendSharedTexture({
        frame: this.window.webContents.mainFrame, importedSharedTexture: texture,
      }, stream.generation)
    } catch {
      if (this.stream === stream) this.stopSharing('Vinci could not receive the shared picture.')
    } finally {
      texture.release()
    }
  }
}
