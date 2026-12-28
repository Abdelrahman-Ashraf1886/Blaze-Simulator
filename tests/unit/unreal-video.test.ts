import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { UnrealVideo } from '../../electron/main/unreal-video'
import { drawUnrealVideo } from '../../src/features/flight/unreal-picture'
import type { DesktopApi } from '../../electron/ipc/contract'

const electron = vi.hoisted(() => ({
  importSharedTexture: vi.fn(), sendSharedTexture: vi.fn(),
  getGPUInfo: vi.fn(), setSharedTextureReceiver: vi.fn(),
  exposeInMainWorld: vi.fn(), executeInMainWorld: vi.fn(), on: vi.fn(),
}))
vi.mock('electron', () => ({
  app: electron, sharedTexture: electron, contextBridge: electron, ipcRenderer: electron,
}))

const ready = (stream = 1) => ({
  type: 'videoReady' as const, stream, width: 1920, height: 1080, pixelFormat: 'bgra' as const, colorSpace: 'srgb' as const,
  handles: ['123', '456'], gpu: { vendorId: 1, deviceId: 2, name: 'GPU', luid: '0:123' },
})
const picture = (stream = 1, buffer = 0, frame = 1) => ({
  type: 'videoFrame' as const, stream, buffer, frame, step: null, poseDelayMs: null,
})

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setup() {
  const window = { isDestroyed: vi.fn(() => false), webContents: { isDestroyed: () => false, send: vi.fn(), mainFrame: {} } }
  const video = new UnrealVideo(window as unknown as BrowserWindow)
  const send = vi.fn()
  const imports: { release: ReturnType<typeof vi.fn>; allReferencesReleased: () => void }[] = []
  electron.importSharedTexture.mockImplementation(({ allReferencesReleased }) => {
    const texture = { release: vi.fn(), allReferencesReleased }
    imports.push(texture)
    return texture
  })
  electron.sendSharedTexture.mockResolvedValue(undefined)
  return { video, send, window, imports }
}

describe('UnrealVideo', () => {
  it('asks for complete GPU info and picks the active device', async () => {
    const { video } = setup()
    electron.getGPUInfo.mockResolvedValue({ gpuDevice: [{ vendorId: 1, deviceId: 2 }, { active: true, vendorId: 3, deviceId: 4 }] })
    expect(await video.gpu()).toEqual({ vendorId: 3, deviceId: 4 })
    expect(electron.getGPUInfo).toHaveBeenCalledWith('complete')
  })

  it('ignores unknown streams, buffers and repeats, and accepts fresh handles', async () => {
    const { video, send, imports } = setup()
    video.receive(picture(), send)
    video.receive(ready(), send)
    video.receive(picture(2), send)
    video.receive(picture(1, 2), send)
    video.receive(picture(), send)
    video.receive(picture(), send)
    await Promise.resolve()
    expect(imports).toHaveLength(1)
    expect(imports[0]!.release).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
    imports[0]!.allReferencesReleased()
    video.receive(picture(1, 0, 2), send)
    imports[0]!.allReferencesReleased()
    expect(send.mock.calls).toEqual([[{ type: 'videoRelease', stream: 1, buffer: 0, frame: 1 }]])
    video.receive({ ...ready(2), handles: ['789', '111'] }, send)
    video.receive(ready(), send)
    video.receive(picture(1, 1, 3), send)
    video.receive(picture(2), send)
    expect(imports).toHaveLength(3)
    const options = electron.importSharedTexture.mock.calls[2]![0]
    expect(options.textureInfo.handle.ntHandle.readBigUInt64LE()).toBe(789n)
    expect(electron.sendSharedTexture.mock.calls[2]).toEqual([
      { frame: {}, importedSharedTexture: imports[2] }, expect.any(Number),
    ])
  })

  it.each(['closed window', 'import failure', 'transfer failure'] as const)('releases once on %s', async (failure) => {
    const { video, send, window, imports } = setup()
    if (failure === 'closed window') window.isDestroyed.mockReturnValue(true)
    if (failure === 'import failure') electron.importSharedTexture.mockImplementationOnce(() => { throw new Error('import') })
    if (failure === 'transfer failure') electron.sendSharedTexture.mockRejectedValueOnce(new Error('transfer'))
    video.receive(ready(), send)
    video.receive(picture(), send)
    await Promise.resolve()
    if (failure === 'transfer failure') {
      expect(imports[0]!.release).toHaveBeenCalledTimes(1)
      imports[0]!.allReferencesReleased()
      imports[0]!.allReferencesReleased()
    }
    expect(send.mock.calls.filter(([message]) => message.type === 'videoRelease')).toEqual([
      [{ type: 'videoRelease', stream: 1, buffer: 0, frame: 1 }],
    ])
    if (failure !== 'closed window') {
      expect(video.active).toBe(false)
      expect(video.fallback).toMatchObject({ jpeg: true, reason: expect.stringContaining('Blaze could not') })
      expect(send).toHaveBeenCalledWith({ type: 'videoStop', reason: video.fallback!.reason })
    }
  })

  it('releases an in-flight transfer on disconnect without returning its buffer to the replacement', async () => {
    const { video, send, imports } = setup()
    let finish!: () => void
    electron.sendSharedTexture.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    video.receive(ready(), send)
    video.receive(picture(), send)
    video.disconnected()
    const replacement = vi.fn()
    video.receive(ready(), replacement)
    finish()
    await Promise.resolve()
    expect(imports[0]!.release).toHaveBeenCalledTimes(1)
    imports[0]!.allReferencesReleased()
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'videoRelease', stream: 1, buffer: 0, frame: 1 })
    expect(replacement).not.toHaveBeenCalled()
  })

  it('invalidates the picture on fallback and connection loss and can reconnect on stream one', () => {
    const { video, send, window } = setup()
    video.receive(ready(), send)
    video.receive({ type: 'videoFallback', code: 'gpu-mismatch', reason: 'GPU details', jpeg: true }, send)
    expect(video.fallback).toEqual({ jpeg: true, reason: expect.stringContaining('different graphics cards') })
    expect(video.active).toBe(false)
    video.receive(ready(2), send)
    expect(video.fallback).toBeUndefined()
    video.disconnected()
    expect(video.fallback?.reason).toContain('connection')
    video.receive(ready(), send)
    expect(video.active).toBe(true)
    const generations = window.webContents.send.mock.calls.map(([, generation]) => generation)
    expect(new Set(generations).size).toBe(5)
  })
})

const frame = () => ({ displayWidth: 1920, displayHeight: 1080, close: vi.fn() })

function page() {
  const doc = Object.assign(new EventTarget(), { hidden: false })
  const window = new EventTarget()
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', window)
  let next: (() => void) | undefined
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { next = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { next = undefined })
  const refresh = () => { const callback = next; next = undefined; callback?.() }
  return { doc, window, refresh }
}

describe('drawing Unreal pictures', () => {
  function drawing() {
    const { doc, window, refresh } = page()
    let show: ((frame?: VideoFrame) => void) | undefined
    const drawImage = vi.fn()
    const canvas = { width: 300, height: 150, getContext: () => ({ drawImage }), toDataURL: () => 'data:image/jpeg;base64,AA==' }
    const mode = vi.fn()
    const keep = vi.fn()
    const stop = drawUnrealVideo(canvas as unknown as HTMLCanvasElement, (callback) => { show = callback }, mode, keep)
    return { doc, window, stop, mode, keep, refresh, drawImage, reset: () => show?.(), receive: (value: ReturnType<typeof frame>) => show?.(value as unknown as VideoFrame) }
  }

  it('draws only the newest frame, releases both, and returns to JPEG on reset', () => {
    const { receive, refresh, mode, drawImage, reset, keep, stop } = drawing()
    const first = frame(), latest = frame()
    receive(first)
    receive(latest)
    expect(first.close).toHaveBeenCalledTimes(1)
    expect(mode).not.toHaveBeenCalled()
    refresh()
    expect(drawImage).toHaveBeenCalledExactlyOnceWith(latest, 0, 0)
    expect(latest.close).toHaveBeenCalledTimes(1)
    expect(mode).toHaveBeenLastCalledWith('shared')
    reset()
    expect(mode).toHaveBeenLastCalledWith()
    expect(keep).toHaveBeenCalledExactlyOnceWith('data:image/jpeg;base64,AA==')
    stop()
    expect(latest.close).toHaveBeenCalledTimes(1)
  })

  it.each(['hidden', 'reload', 'unmount', 'stream reset', 'draw error'])('releases a waiting frame once on %s', (event) => {
    const { receive, refresh, mode, drawImage, reset, stop, doc, window } = drawing()
    const waiting = frame()
    receive(waiting)
    switch (event) {
      case 'hidden': doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange')); break
      case 'reload': window.dispatchEvent(new Event('pagehide')); break
      case 'unmount': stop(); break
      case 'stream reset': reset(); break
      case 'draw error':
        drawImage.mockImplementationOnce(() => { throw new Error('draw') })
        refresh()
        expect(mode).toHaveBeenLastCalledWith('failed')
        break
    }
    refresh()
    stop()
    expect(waiting.close).toHaveBeenCalledTimes(1)
  })
})

it('releases preload imports when hidden, unsubscribed, stale, delivered or rejected', async () => {
  const { doc } = page()
  vi.stubGlobal('process', Object.assign(Object.create(process), { isMainFrame: true }))
  await import('../../electron/preload/index')
  const receive = electron.setSharedTextureReceiver.mock.calls[0]![0]
  const api = electron.exposeInMainWorld.mock.calls[0]![1] as DesktopApi
  const show = vi.fn()
  const deliver = async (generation: number, expected: boolean, reject = false) => {
    const value = frame()
    const texture = { release: vi.fn(), getVideoFrame: vi.fn(() => value) }
    const result = receive({ importedSharedTexture: texture }, generation)
    if (reject) await expect(result).rejects.toThrow('bridge')
    else await result
    expect(texture.release).toHaveBeenCalledTimes(1)
    expect(texture.getVideoFrame).toHaveBeenCalledTimes(expected ? 1 : 0)
    expect(value.close).toHaveBeenCalledTimes(reject ? 1 : 0)
  }
  await deliver(1, false)
  api.viewport.onUnrealFrame(show)
  await deliver(2, true)
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ displayWidth: 1920 }))
  await deliver(1, false)
  doc.hidden = true
  await deliver(2, false)
  doc.hidden = false
  show.mockImplementationOnce(() => { throw new Error('bridge') })
  await deliver(2, true, true)
})
