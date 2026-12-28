// The flight that shows the Follow camera: turns, backward, sideways, hard tilt, and close to a wall. Metres, X forward, Y left, Z up.
const rotate = ([x, y, z, w], [a, b, c]) => {
  const t = [2 * (y * c - z * b), 2 * (z * a - x * c), 2 * (x * b - y * a)]
  return [a + w * t[0] + y * t[2] - z * t[1], b + w * t[1] + z * t[0] - x * t[2], c + w * t[2] + x * t[1] - y * t[0]]
}
const multiply = ([a, b, c, d], [e, f, g, h]) => [d * e + a * h + b * g - c * f, d * f - a * g + b * h + c * e, d * g + a * f - b * e + c * h, d * h - a * e - b * f - c * g]
const about = (axis, degrees) => { const q = [0, 0, 0, Math.cos(degrees * Math.PI / 360)]; q[axis] = Math.sin(degrees * Math.PI / 360); return q }
const half = (o) => o.type === 'cylinder' ? [o.radius, o.radius, o.height / 2] : o.halfExtents

function distance(o, point) {
  const [x, y, z, w] = o.quaternion
  const local = rotate([-x, -y, -z, w], point.map((v, i) => v - o.center[i]))
  const h = half(o)
  const out = o.type === 'cylinder' ? [Math.max(0, Math.hypot(local[0], local[1]) - h[0]), 0, Math.max(0, Math.abs(local[2]) - h[2])] : local.map((v, i) => Math.max(0, Math.abs(v) - h[i]))
  return Math.hypot(...out)
}

function makeTour(model) {
  const { environment, startPositionM: start = [0, 0, 0] } = model.flightStart
  const { obstacles, terrain } = environment
  const ground = (x, y) => {
    if (!terrain) return 0
    const column = Math.round((x - terrain.cornerM[0]) / terrain.cellSizeM - 0.5)
    const row = terrain.rows - 1 - Math.round((y - terrain.cornerM[1]) / terrain.cellSizeM - 0.5)
    return terrain.heightsM[row * terrain.columns + column] ?? 0
  }
  const clear = (point, except) => obstacles.reduce((least, o) => o === except ? least : Math.min(least, distance(o, point)), 99)
  // The nearest place with 6 m of free air around it.
  let open
  for (let radius = 0; radius < 80 && !open; radius += 2)
    for (let step = 0; step < 16 && !open; step++) {
      const x = start[0] + radius * Math.cos(step * Math.PI / 8), y = start[1] + radius * Math.sin(step * Math.PI / 8)
      if (clear([x, y, ground(x, y) + 6.5]) > 6) open = [x, y, ground(x, y) + 6.5]
    }
  // The nearest upright wall, or else the nearest tree, with room to fly 1 m in front of it.
  let wall
  const near = obstacles.filter((o) => o.type !== 'cylinder' && Math.hypot(o.quaternion[0], o.quaternion[1]) < 0.01 && half(o)[2] > 1.2)
    .sort((a, b) => Math.hypot(a.center[0] - start[0], a.center[1] - start[1]) - Math.hypot(b.center[0] - start[0], b.center[1] - start[1]))
  for (const o of near) {
    for (const [axis, side] of [[0, 1], [0, -1], [1, 1], [1, -1]]) {
      const h = half(o)
      if (wall || h[1 - axis] < 3) continue
      const normal = rotate(o.quaternion, axis ? [0, side, 0] : [side, 0, 0]), along = rotate(o.quaternion, axis ? [1, 0, 0] : [0, 1, 0])
      const from = o.center.map((v, i) => v + normal[i] * (h[axis] + 1))
      from[2] = Math.max(ground(from[0], from[1]) + 1.8, o.center[2] - h[2] + 0.5)
      if (from[2] > o.center[2] + h[2] - 0.5) continue
      if ([-2, -1, 0, 1, 2].every((s) => clear(from.map((v, i) => v + along[i] * s), o) > 0.9)) wall = { from, along, yaw: Math.atan2(normal[1], normal[0]) * 180 / Math.PI, id: o.id }
    }
    if (wall) break
  }
  const trees = wall ? [] : obstacles.filter((o) => o.type === 'cylinder' && o.height > 6)
    .sort((a, b) => Math.hypot(a.center[0] - start[0], a.center[1] - start[1]) - Math.hypot(b.center[0] - start[0], b.center[1] - start[1]))
  for (const o of trees) {
    const from = [o.center[0] + o.radius + 1, o.center[1], 0]
    from[2] = ground(from[0], from[1]) + 2.5
    if ([-2, 0, 2].every((s) => clear([from[0], from[1] + s, from[2]], o) > 0.9)) { wall = { from, along: [0, 1, 0], yaw: 0, id: o.id, tree: true }; break }
  }
  const move = (from, heading, metres) => [from[0] + Math.cos(heading * Math.PI / 180) * metres, from[1] + Math.sin(heading * Math.PI / 180) * metres, from[2]]
  const parts = [
    [2, 'Hover', () => [open, 0]],
    [6, 'Yaw left, full turn', (s) => [open, 360 * s]],
    [6, 'Yaw right, full turn', (s) => [open, -360 * s]],
    [1.5, 'Hover', () => [open, 0]],
    [4, 'Fly backward', (s) => [move(open, 0, -5 * s), 0, -12]],
    [4, 'Fly sideways, to the right', (s) => [move(move(open, 0, -5), -90, 5 * s), 0, 0, 12]],
    [5, 'Tilt hard, 50 degrees all round', (s) => [move(move(open, 0, -5), -90, 5), 0, 50 * Math.sin(s * 4 * Math.PI), 50 * Math.sin(s * 6 * Math.PI)]],
  ]
  if (wall) {
    const at = (s) => wall.from.map((v, i) => v + wall.along[i] * s)
    const what = wall.tree ? 'tree' : 'wall', first = wall.tree ? 0 : -2
    parts.push([3, `Back to a ${what}, 1 m away`, () => [at(first), wall.yaw]],
      [6, `Full turn 1 m from the ${what}`, (s) => [at(first), wall.yaw + 360 * s]],
      [5, `Past the ${what}, back to it`, (s) => [at(4 * s - 2), wall.yaw]])
  }
  const length = parts.reduce((sum, [time]) => sum + time, 0)
  return {
    length, open, wall,
    pose(t) {
      let left = Math.max(0, t) % length
      for (const [time, caption, fly] of parts) {
        if (left < time) {
          const [positionM, yaw, pitch = 0, roll = 0] = fly(left / time)
          return { positionM, quaternion: multiply(multiply(about(2, yaw), about(1, pitch)), about(0, roll)), caption }
        }
        left -= time
      }
    },
  }
}
module.exports = { makeTour }
