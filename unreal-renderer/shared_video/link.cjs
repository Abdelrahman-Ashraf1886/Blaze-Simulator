// The desktop side of ../PROTOCOL.md, reduced to what the test page needs. The app has its own in electron/main/renderer-control.ts.
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto')
const { createServer } = require('node:net')

const quantize = (value, scale) => Math.floor(value * scale + 0.5) || 0
function colliderLine(o) {
  const type = o.type ?? 'box'
  const rotation = o.quaternion.map((v) => quantize(v, 1_000_000))
  const [x, y, z, w] = rotation
  const sign = [w, z, y, x].find((v) => v !== 0) < 0 ? -1 : 1
  const lengths = (values) => values.map((v) => quantize(v, 10_000))
  const size = type === 'box' ? lengths(o.halfExtents) : type === 'cylinder' ? lengths([o.radius, o.height]) : [o.points.length, ...o.points.flatMap(lengths)]
  return [type, ...lengths(o.center), ...rotation.map((v) => v * sign || 0), ...size].join('|')
}
const digest = (obstacles) => createHash('sha1').update(obstacles.map(colliderLine).sort().join('\n')).digest('hex')

/** Listens for one viewer. `events` gets hello, accepted, closed and every video message. */
async function openLink(model, sessionId, events) {
  const token = randomBytes(16).toString('hex')
  const obstacles = model.flightStart.environment.obstacles
  let current
  const send = (message) => current?.write(`${JSON.stringify(message)}\n`)
  const server = createServer((socket) => {
    socket.setNoDelay(true)
    let pending = ''
    let known = false
    socket.on('error', () => {})
    socket.on('close', () => { if (current === socket) { current = undefined; events.closed?.() } })
    socket.on('data', (chunk) => {
      pending += chunk
      for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
        const message = JSON.parse(pending.slice(0, end))
        pending = pending.slice(end + 1)
        if (!known) {
          const given = Buffer.from(message.token ?? '')
          if (message.type !== 'hello' || given.length !== token.length || !timingSafeEqual(given, Buffer.from(token))) return socket.destroy()
          known = true
          current = socket
          events.hello?.(message)
          send({ type: 'ready', protocolVersion: 2, sessionId, projectId: model.twinProjectId })
          send({ type: 'worldManifest', worldId: model.twinWorldId, frame: 'map_enu', units: 'm', obstacleCount: obstacles.length, collidersDigest: digest(obstacles) })
        } else if (message.type === 'worldStatus') {
          if (message.accepted) events.accepted?.(message)
          else events.failed?.(`world refused: ${message.reason}`)
        } else if (message.type === 'error') events.failed?.(`${message.code}: ${message.reason}`)
        else if (message.type.startsWith('video')) events[message.type]?.(message)
      }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const heartbeat = setInterval(() => send({ type: 'heartbeat' }), 1000)
  return {
    port: server.address().port, token, send,
    drop: () => current?.destroy(),
    close: () => { clearInterval(heartbeat); current?.destroy(); server.close() },
  }
}

module.exports = { openLink }
