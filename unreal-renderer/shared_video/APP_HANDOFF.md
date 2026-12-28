# Shared video: steps for the Electron side

The viewer half is finished and measured with the test page in this folder. **The code below has not been compiled or run inside Blaze.** It is
the test page's working code (`main.cjs`, `preload.cjs`, `page.js`) placed where it belongs in the app at `8e6576e`.
Messages and options are defined in [PROTOCOL.md](../PROTOCOL.md), "Shared video". Install the new viewer package first.

Until step 1 is done nothing changes: without `-BlazeVideo` the viewer sends none of the new messages.

## 1. Launch options: `electron/main/local-unreal.ts`

In `unrealViewerArgs`, only for a view inside the app (`previewPath` given):

```ts
if (previewPath) args.push('-BlazeVideo=shared', '-BlazeVideoSize=1920x1080')
```

Keep `-BlazePreview=`: it is the fallback. `-BlazeVideoSize` wins over `-ResX` and `-ResY`. If a world is too heavy for the laptop, add
`-BlazeVideoScale=50`. For a manual "JPEG only" choice use `-BlazeVideo=jpeg` (full size), or no `-BlazeVideo` (as today).

Steps 1 and 2 must ship together. With step 1 alone, `videoFallback` or `videoReady` can reach a schema that does not know it.

## 2. Messages: `electron/main/renderer-control.ts`

Add to the `inbound` union:

```ts
z.strictObject({
  type: z.literal('videoReady'), stream: z.int().positive(), width: z.int().positive(), height: z.int().positive(),
  pixelFormat: z.literal('bgra'), colorSpace: z.literal('srgb'), handles: z.array(z.string().regex(/^[1-9]\d{0,19}$/)).min(2).max(4),
  gpu: z.strictObject({ vendorId: z.int(), deviceId: z.int(), name: z.string(), luid: z.string() }),
}),
z.strictObject({
  type: z.literal('videoFrame'), stream: z.int().positive(), buffer: z.int().min(0).max(3), frame: z.int().positive(),
  step: z.int().nullable(), poseDelayMs: z.number().nullable(),
}),
z.strictObject({ type: z.literal('videoFallback'), code: z.enum(['gpu-mismatch', 'unavailable', 'stopped']), reason: z.string(), jpeg: z.boolean() }),
```

In `receive`, before the `heartbeat` check:

```ts
else if (connection.accepted && (message.type === 'videoReady' || message.type === 'videoFrame' || message.type === 'videoFallback')) this.options.onVideo?.(message)
```

Add `onVideo?` to `RendererControlOptions`, keep `capabilities` from `hello` on the connection, and add a sender:

```ts
sendVideo(message: { type: 'videoStart' | 'videoRelease' | 'videoStop' } & Record<string, unknown>) {
  if (this.current?.accepted) this.send(this.current, message)
}
```

Call `socket.setNoDelay(true)` in `connect`. Without it small messages can wait, and textures come back late.

At the end of `world()`, once the world is accepted, send `videoStart` if `hello` offered `shared-video-v1`. This also covers a reconnection.
In `release()`, when an accepted connection is lost, tell the video code to forget its textures.

## 3. Which GPU Blaze draws with

```ts
const gpu = (await app.getGPUInfo('complete')).gpuDevice.find((device) => device.active) ?? { vendorId: 0, deviceId: 0 }
control.sendVideo({ type: 'videoStart', gpu: { vendorId: gpu.vendorId, deviceId: gpu.deviceId } })
```

Ask after the window has loaded. `getGPUInfo('basic')` marks no device as active, and its first entry is the wrong one on a laptop with two
GPUs. Keep `force_high_performance_gpu` (`gpu-preference.ts`). Someone who chose "power saving" or "system" there may get `gpu-mismatch`.

## 4. Pass each picture to the window: new file, for example `electron/main/unreal-video.ts`

```ts
import { sharedTexture, type BrowserWindow } from 'electron'

export class UnrealVideo {
  private ready?: { stream: number; width: number; height: number; handles: Buffer[] }
  constructor(private window: BrowserWindow, private send: (message: any) => void) {}

  start(message: { stream: number; width: number; height: number; handles: string[] }) {
    // Handle numbers are only valid in this main process. Never close them: the viewer does.
    const handles = message.handles.map((text) => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(text)); return bytes })
    this.ready = { ...message, handles }
  }
  forget() { this.ready = undefined }

  frame(message: { stream: number; buffer: number; frame: number; step: number | null }) {
    const ready = this.ready
    if (!ready || message.stream !== ready.stream || !ready.handles[message.buffer]) return
    const release = () => this.send({ type: 'videoRelease', stream: message.stream, buffer: message.buffer, frame: message.frame })
    if (this.window.isDestroyed()) return release()
    let texture
    try {
      texture = sharedTexture.importSharedTexture({
        textureInfo: {
          pixelFormat: 'bgra', codedSize: { width: ready.width, height: ready.height },
          colorSpace: { primaries: 'bt709', transfer: 'srgb', matrix: 'rgb', range: 'full' },
          timestamp: Math.round(performance.now() * 1000), handle: { ntHandle: ready.handles[message.buffer]! },
        },
        allReferencesReleased: release,   // the only place that gives the texture back
      })
    } catch (error) {
      this.forget()
      this.send({ type: 'videoStop', reason: `import failed: ${(error as Error).message}` })   // the viewer answers with videoFallback
      return
    }
    sharedTexture.sendSharedTexture({ frame: this.window.webContents.mainFrame, importedSharedTexture: texture }, { step: message.step })
      .catch(() => {})                    // the page was busy or reloading; the picture is lost, the next one follows
      .finally(() => texture.release())
  }
}
```

- `videoReady` calls `start`, `videoFrame` calls `frame`, `videoFallback` and a lost connection call `forget`.
- The numbers in `handles` are not a secret and useless to other programs. Still, do not pass them to the page.

## 5. Preload

```ts
import { contextBridge, ipcRenderer, sharedTexture } from 'electron'
let show: ((frame: VideoFrame) => void) | undefined
sharedTexture.setSharedTextureReceiver(async ({ importedSharedTexture }) => {
  const frame = importedSharedTexture.getVideoFrame()
  importedSharedTexture.release()
  if (show) show(frame)
  else frame.close()
})
// in the exposed API:
onUnrealFrame: (callback?: (frame: VideoFrame) => void) => { show = callback }
```

## 6. Drawing: `src/features/flight/FlightView.tsx`

Put a `<canvas>` with the same classes as today's `<img>`, below the title, status, help and sticks. Do not put frames in React state.

```ts
useEffect(() => {
  const context = canvas.current!.getContext('2d', { alpha: false, desynchronized: true })!
  let waiting: VideoFrame | undefined
  let request = 0
  const draw = () => {
    request = requestAnimationFrame(draw)
    if (!waiting) return
    const frame = waiting
    waiting = undefined
    if (context.canvas.width !== frame.displayWidth) { context.canvas.width = frame.displayWidth; context.canvas.height = frame.displayHeight }
    context.drawImage(frame, 0, 0)
    frame.close()
  }
  request = requestAnimationFrame(draw)
  getApi().viewport.onUnrealFrame((frame) => { waiting?.close(); waiting = frame })
  return () => { cancelAnimationFrame(request); getApi().viewport.onUnrealFrame(undefined); waiting?.close() }
}, [])
```

**Close every frame, also those never shown.** A frame left open keeps its texture, and after three the picture stops.

`pollLocalUnreal` (`flight-external.ts`) may keep polling for status, but should not read or send the JPEG while shared video runs.

## 7. Fallback

On `videoFallback`, show the `<img>` again with today's polling if `jpeg` is true, and show the reason. For `gpu-mismatch`, for example:
"Blaze and Unreal use different graphics cards, so the slower picture is used. Choose high performance under graphics settings and restart Blaze."

To restart sharing, send `videoStart` again. Every start gives a new `stream` number and new handles.

## 8. Pose rate: needed for smooth motion

`publish()` in `local-unreal.ts` drops poses that come less than 33 ms after the last one, so the drone moves about 30 times a second
even when 60 pictures arrive. Change `33` to `15`, and check that the flight loop calls `publish` that often. The control channel already has a separate limit.

## 9. Check in the app

- Existing tests with `BLAZE_TEST_WINDOWS_ALAMEIN=1` look for the `<img>` and a width of 960. They need a canvas variant.
- Close and reopen the Unreal view, reload the page, end Blaze in Task Manager: no `BlazeUnreal.exe` may stay behind.
- The `Frame rate` line in the viewer's log must say `Mode shared`. Many `dropped` pictures mean that frames are not closed in time.
