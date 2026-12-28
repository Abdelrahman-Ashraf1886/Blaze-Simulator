const canvas = document.getElementById('picture')
const image = document.getElementById('jpeg')
const context = canvas.getContext('2d', { alpha: false, desynchronized: true })
// The two processes have their own clock start, so the page measures the difference once.
let offset = 0
const now = () => performance.timeOrigin + performance.now() + offset
const settled = (async () => {
  let best = Infinity
  for (let i = 0; i < 40; i++) {
    const before = performance.timeOrigin + performance.now()
    const there = await window.video.clock()
    const after = performance.timeOrigin + performance.now()
    if (after - before < best) { best = after - before; offset = there - (before + after) / 2 }
  }
})()
let waiting, recorder
let drawn = []

// One picture per screen refresh: the newest one. An older one that was never shown is given back at once.
function draw() {
  requestAnimationFrame(draw)
  if (!waiting) return
  const { frame, info } = waiting
  waiting = undefined
  if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
    canvas.width = frame.displayWidth
    canvas.height = frame.displayHeight
  }
  context.drawImage(frame, 0, 0)
  frame.close()
  if (recorder && info.caption) {
    context.font = '600 40px "Segoe UI", sans-serif'
    const wide = context.measureText(info.caption).width
    context.fillStyle = 'rgba(0, 0, 0, 0.6)'
    context.fillRect(40, 40, wide + 48, 72)
    context.fillStyle = '#fff'
    context.fillText(info.caption, 64, 90)
  }
  drawn.push({ step: info.step, at: now() })
}
requestAnimationFrame(draw)
let refreshes = 0
const count = () => { refreshes++; requestAnimationFrame(count) }
requestAnimationFrame(count)

window.video.onFrame((frame, info) => {
  if (waiting) waiting.frame.close()
  waiting = { frame, info }
})
window.video.onRecord((on) => {
  if (!on) return recorder.stop()
  const type = ['video/mp4;codecs=avc1.640028', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8'].find((name) => MediaRecorder.isTypeSupported(name))
  const parts = []
  recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 8_000_000 })
  recorder.ondataavailable = (event) => parts.push(event.data)
  recorder.onstop = async () => window.video.film(type, new Uint8Array(await new Blob(parts).arrayBuffer()))
  recorder.start(1000)
})
window.video.onReset(() => { waiting?.frame.close(); waiting = undefined })
setInterval(() => { window.video.shown({ drawn, refreshes }); drawn = []; refreshes = 0 }, 500)

// What Blaze does today (src/features/flight/flight-external.ts): ask, show, wait 70 ms, ask again.
settled.then(() => window.video.mode()).then((mode) => {
  if (mode === 'shared') return
  image.hidden = false
  canvas.hidden = true
  let last
  const poll = async () => {
    const { source, written } = await window.video.jpeg() ?? {}
    if (source && source !== last) {
      last = source
      image.src = source
      await image.decode().catch(() => {})
      await new Promise(requestAnimationFrame)
      drawn.push({ step: null, at: now(), written })
    }
    setTimeout(poll, 70)
  }
  void poll()
})
