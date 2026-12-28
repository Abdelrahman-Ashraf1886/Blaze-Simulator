// Shows the packaged viewer's picture in its own Electron window, flies a fixed path and measures it. See README.md.
const { app, BrowserWindow, ipcMain, sharedTexture } = require('electron')
const { execFile, spawn } = require('node:child_process')
const { createSocket } = require('node:dgram')
const { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { openLink } = require('./link.cjs')
const { makeTour } = require('./tour.cjs')

const option = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const mode = option('mode', 'shared') // shared, jpeg (new option, main view) or legacy (exactly what Blaze starts today)
const viewer = resolve(option('viewer', join(__dirname, '../../release/blaze-unreal/Windows/BlazeUnreal/Binaries/Win64/BlazeUnreal.exe')))
const settle = Number(option('settle', 10))
const poseHz = Number(option('pose-hz', 60))
const size = option('size', '1920x1080')
const [width, height] = size.split('x').map(Number)
const still = process.argv.includes('--still')
const record = option('record') // Films the flight of tour.cjs to this .webm or .mp4 file
const test = option('test') // reconnect, stop, viewer-restart or desktop-crash, half way through
const out = option('out')
const shot = option('shot')
const extra = option('viewer-args', '').split(' ').filter(Boolean)
if (!option('gpu')) app.commandLine.appendSwitch('force_high_performance_gpu') // Blaze's default, electron/main/gpu-preference.ts
if (option('gpu') === 'low') app.commandLine.appendSwitch('force_low_power_gpu')
const now = () => performance.timeOrigin + performance.now()
const log = (...text) => console.log('[video]', ...text)

const modelPath = resolve(option('model'))
const model = JSON.parse(readFileSync(modelPath, 'utf8'))
const start = model.flightStart.startPositionM ?? [0, 0, 0]
const tour = record || process.argv.includes('--tour') ? makeTour(model) : undefined
const seconds = Number(option('seconds', tour ? tour.length : 60))
let tourFrom = Infinity
const folder = mkdtempSync(join(tmpdir(), 'blaze-video-'))
app.setPath('userData', join(folder, 'electron'))
const previewPath = join(folder, 'preview.jpg')
const sessionId = String(Date.now()).padStart(20, '0')

const sent = new Map(), captions = new Map()
const stats = { announced: 0, failed: 0, drawnAt: [], delay: [], poseDelay: [], fileAge: [], refreshes: 0, memory: [] }
let startViewer, restarting = false, testedAt
let window, link, child, socket, buffers, measuring = false, fallback, ending = false
let lastStep = 0, lastShownStep = -1

/** A circle of 14 m radius, 8 m up, at 5 m/s, or one place for picture comparisons. */
function pose(t) {
  if (tour) return tour.pose((now() - tourFrom) / 1000 || 0)
  const angle = still ? 0.6 : t * 5 / 14
  const yaw = angle + Math.PI / 2
  return { positionM: [start[0] + 14 * Math.cos(angle) - 14, start[1] + 14 * Math.sin(angle), start[2] + 8], quaternion: [0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)] }
}

function fly() {
  socket = createSocket('udp4')
  const began = now()
  const timer = setInterval(() => {
    const t = (now() - began) / 1000
    const due = Math.floor(t * poseHz)
    if (due <= lastStep) return
    lastStep = due
    const { caption, ...place } = pose(t)
    const state = { steps: due, timeS: still ? 1 : t, ...place }
    captions.set(due, caption)
    captions.delete(due - 1000)
    sent.set(due, now())
    sent.delete(due - 1000)
    socket.send(JSON.stringify({ version: 1, projectId: model.twinProjectId, worldId: model.twinWorldId, sessionId, diagnostic: { state, motors: [] } }), 14681, '127.0.0.1')
  }, 2)
  timer.unref()
}

/** Import, hand to the page, and give the texture back only when Electron says that nobody uses it. */
function picture(message) {
  if (!buffers || message.stream !== buffers.stream) return
  if (measuring) {
    stats.announced++
    if (message.poseDelayMs !== null) stats.poseDelay.push(message.poseDelayMs)
  }
  const release = () => link.send({ type: 'videoRelease', stream: message.stream, buffer: message.buffer, frame: message.frame })
  let texture
  try {
    texture = sharedTexture.importSharedTexture({
      textureInfo: {
        pixelFormat: 'bgra', codedSize: { width: buffers.width, height: buffers.height },
        colorSpace: { primaries: 'bt709', transfer: 'srgb', matrix: 'rgb', range: 'full' },
        timestamp: Math.round(performance.now() * 1000), handle: { ntHandle: buffers.handles[message.buffer] },
      },
      allReferencesReleased: release,
    })
  } catch (error) {
    log('import failed', error.message)
    link.send({ type: 'videoStop', reason: `import failed: ${error.message}` })
    buffers = undefined
    return
  }
  sharedTexture.sendSharedTexture({ frame: window.webContents.mainFrame, importedSharedTexture: texture }, { step: message.step, frame: message.frame, caption: captions.get(message.step) })
    .catch((error) => { stats.failed++; if (stats.failed < 4) log('send failed', error.message) })
    .finally(() => texture.release())
}

async function run() {
  window = new BrowserWindow({
    width, height, useContentSize: true, frame: false, show: false, backgroundColor: '#000',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  })
  ipcMain.handle('clock', () => now())
  ipcMain.handle('mode', () => fallback ? 'jpeg' : mode === 'shared' ? 'shared' : 'jpeg')
  ipcMain.handle('jpeg', () => {
    try {
      const written = statSync(previewPath).mtimeMs
      return { written, source: `data:image/jpeg;base64,${readFileSync(previewPath).toString('base64')}` }
    } catch { return undefined }
  })
  ipcMain.on('shown', (_event, list) => {
    if (!measuring) return
    stats.refreshes += list.refreshes
    for (const { step, at, written } of list.drawn) {
      stats.drawnAt.push(at)
      if (step !== null && step !== lastShownStep && sent.has(step)) stats.delay.push(at - sent.get(step))
      if (step !== null) lastShownStep = step
      if (written) stats.fileAge.push(at - written)
    }
  })
  await window.loadFile(join(__dirname, 'page.html'))
  window.showInactive()
  // 'basic' marks no device as active. Only 'complete' tells which GPU draws this window.
  const gpu = (await app.getGPUInfo('complete')).gpuDevice.find((device) => device.active) ?? { vendorId: 0, deviceId: 0 }
  log('desktop GPU', JSON.stringify(gpu))

  await new Promise((accepted, failed) => {
    openLink(model, sessionId, {
      hello: (message) => log('viewer offers', message.capabilities.join(', ')),
      accepted: () => {
        if (mode === 'shared') link.send({ type: 'videoStart', gpu: { vendorId: gpu.vendorId, deviceId: gpu.deviceId } })
        accepted()
      },
      failed: (reason) => { log(reason); failed(new Error(reason)) },
      closed: () => { buffers = undefined; log('viewer connection closed'); if (!ending) window.webContents.send('reset') },
      videoReady: (message) => {
        log('videoReady', JSON.stringify(message))
        buffers = { ...message, handles: message.handles.map((text) => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(text)); return bytes }) }
      },
      videoFrame: picture,
      videoFallback: (message) => { log('videoFallback', JSON.stringify(message)); fallback = message; buffers = undefined; window.reload() },
    }).then((opened) => {
      link = opened
      const args = [`-BlazeModel=${modelPath}`, '-windowed', `-BlazeControl=127.0.0.1:${link.port}`, `-BlazeControlToken=${link.token}`,
        '-ForceRes', `-ResX=${mode === 'legacy' ? 960 : width}`, `-ResY=${mode === 'legacy' ? 540 : height}`,
        '-ini:Engine:[SystemSettings]:r.Streaming.PoolSize=512', '-RenderOffscreen', '-nosplash', `-BlazePreview=${previewPath}`,
        `-abslog=${join(folder, 'viewer.log')}`, ...extra]
      if (mode !== 'legacy') args.push(`-BlazeVideo=${mode}`, `-BlazeVideoSize=${size}`)
      startViewer = () => {
        // Node ends its children with itself, so the crash test needs a viewer that must notice by itself.
        child = spawn(viewer, args, { cwd: dirname(viewer), stdio: 'ignore', detached: test === 'desktop-crash' })
        log('viewer process', child.pid, 'desktop process', process.pid)
        child.once('close', (code) => {
          log('viewer ended', code)
          if (restarting) { restarting = false; startViewer() } else if (!ending) void finish(1)
        })
      }
      startViewer()
      setTimeout(() => failed(new Error('the viewer did not connect')), 120_000).unref()
    }, failed)
  })
  fly()
  await new Promise((r) => setTimeout(r, settle * 1000))
  tourFrom = now()
  if (tour) log('tour', JSON.stringify({ open: tour.open, wall: tour.wall }))
  if (record) window.webContents.send('record', true)
  measuring = true
  const from = now()
  const sample = setInterval(() => execFile('nvidia-smi', ['--query-gpu=memory.used,utilization.gpu,clocks.gr', '--format=csv,noheader,nounits'], (_error, text) => {
    const [used, load, clock] = String(text).split(',').map(Number)
    stats.memory.push({ t: Math.round((now() - from) / 1000), cardMiB: used, load, clock, desktopMiB: Math.round(app.getAppMetrics().reduce((sum, p) => sum + p.memory.workingSetSize, 0) / 1024) })
  }), 5000)
  if (test) {
    await new Promise((r) => setTimeout(r, seconds * 500))
    testedAt = now()
    log('test', test)
    if (test === 'reconnect') link.drop()
    if (test === 'stop') link.send({ type: 'videoStop', reason: 'test' })
    if (test === 'viewer-restart') { restarting = true; spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }) }
    if (test === 'desktop-crash') process.kill(process.pid, 'SIGKILL')
    await new Promise((r) => setTimeout(r, seconds * 500))
  } else await new Promise((r) => setTimeout(r, seconds * 1000))
  clearInterval(sample)
  await new Promise((r) => setTimeout(r, 600))
  measuring = false
  if (record) {
    const film = new Promise((r) => ipcMain.once('film', (_event, type, bytes) => { writeFileSync(record, Buffer.from(bytes)); log('film', type, bytes.byteLength); r() }))
    window.webContents.send('record', false)
    await film
  }
  report((now() - from) / 1000)
  if (shot) writeFileSync(shot, (await window.webContents.capturePage()).toPNG())
  await finish(0)
}

const mean = (list) => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null
const part = (list, share) => list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))] : null
const round = (value) => value === null ? null : Math.round(value * 10) / 10

function report(length) {
  const gaps = stats.drawnAt.slice(1).map((at, i) => at - stats.drawnAt[i])
  const lines = readFileSync(join(folder, 'viewer.log'), 'utf8').split(/\r?\n/).filter((line) => line.includes('Frame rate')).map((line) => line.split('Display: ').at(-1))
  const result = {
    world: model.twinWorldId, night: model.visualization?.campusNight === true, mode, active: fallback ? `jpeg (${fallback.code})` : mode, size, poseHz, seconds: round(length),
    shownPerSecond: round(stats.drawnAt.length / length), slowest5PercentFps: round(gaps.length ? 1000 / part(gaps, 0.95) : null), longestGapMs: round(part(gaps, 1)),
    announcedPerSecond: round(stats.announced / length), screenHz: round(stats.refreshes / length), failed: stats.failed,
    sendToScreenMs: { mean: round(mean(stats.delay)), p95: round(part(stats.delay, 0.95)) },
    poseToPictureMs: { mean: round(mean(stats.poseDelay)), p95: round(part(stats.poseDelay, 0.95)) },
    fileToScreenMs: { mean: round(mean(stats.fileAge)), p95: round(part(stats.fileAge, 0.95)) },
    cardMiB: { first: stats.memory[0]?.cardMiB, max: Math.max(...stats.memory.map((m) => m.cardMiB)), last: stats.memory.at(-1)?.cardMiB },
    ...(test && { test, picturesBefore: stats.drawnAt.filter((at) => at < testedAt).length, picturesInLast5S: stats.drawnAt.filter((at) => at > now() - 5000).length }),
    gpuLoad: round(mean(stats.memory.map((m) => m.load))),
    viewer: lines.slice(-Math.max(2, Math.floor(length / 5))), memory: stats.memory,
  }
  if (out) writeFileSync(out, JSON.stringify(result, null, 2))
  log(JSON.stringify({ ...result, viewer: lines.slice(-2), memory: undefined }, null, 1))
}

async function finish(code) {
  if (ending) return
  ending = true
  const gone = child && child.exitCode === null ? new Promise((r) => child.once('close', r)) : undefined
  // The launcher in the package root starts the game as a second process, so end the whole tree that this page started.
  if (gone) { spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }); await gone }
  link?.close()
  if (out) try { copyFileSync(join(folder, 'viewer.log'), out.replace(/\.json$/, '') + '.viewer.log') } catch { /* the viewer never started */ }
  try { rmSync(folder, { recursive: true, force: true, maxRetries: 5 }) } catch { /* Electron still holds its profile */ }
  app.exit(code)
}

app.whenReady().then(run).catch((error) => { log('failed', error.stack); void finish(1) })
app.on('window-all-closed', () => void finish(0))
