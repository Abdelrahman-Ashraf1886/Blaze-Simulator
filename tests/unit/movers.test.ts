import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, expect, it } from 'vitest'
import { EnvironmentSchema } from '../../electron/main/engine/protocol'
import { simEnvironment } from '../../src/domain/environment'
import { ALAMEIN_MOVERS, flightMovers, moverDistance, moverHeading, moverPose, trafficLevels, unrealShowsTraffic, withMovers, type SimMover, type TrafficLevel } from '../../src/domain/movers'
import { TWIN_WORLDS, type TwinWorldId } from '../../src/domain/twin-worlds'

const mover = (loop: boolean): SimMover => ({
  id: 'm', type: 'cylinder', radius: 1, height: 2, friction: 0.5, restitution: 0, loop,
  path: [
    { timeMs: 0, positionM: [0, 0, 1], yawRad: 3 },
    { timeMs: 1000, positionM: [4, 2, 1], yawRad: -3 },
    { timeMs: 2000, positionM: [0, 0, 1], yawRad: 3 },
  ],
})

describe('moverPose', () => {
  it('interpolates position and turns yaw the short way round', () => {
    const pose = moverPose(mover(true), 250)
    expect(pose.positionM).toEqual([1, 0.5, 1])
    // 3 rad to -3 rad is +(2π - 6), not -6.
    expect(pose.yawRad).toBeCloseTo(3 + (2 * Math.PI - 6) / 4, 12)
  })

  it('wraps a loop and holds the end of a path that does not loop', () => {
    expect(moverPose(mover(true), 2000)).toEqual({ positionM: [0, 0, 1], yawRad: 3 })
    expect(moverPose(mover(true), 4500).positionM).toEqual([2, 1, 1])
    expect(moverPose(mover(false), 4500)).toEqual({ positionM: [0, 0, 1], yawRad: 3 })
    expect(moverPose(mover(false), 1000)).toEqual({ positionM: [4, 2, 1], yawRad: -3 })
  })
})

describe('moverDistance', () => {
  it('counts whole loops, so nothing jumps at the end of one', () => {
    const leg = Math.hypot(4, 2)
    expect(moverDistance(mover(true), 250)).toBeCloseTo(leg / 4, 12)
    expect(moverDistance(mover(true), 2000)).toBeCloseTo(2 * leg, 12)
    expect(moverDistance(mover(true), 4500)).toBeCloseTo(4.5 * leg, 12)
    expect(moverDistance(mover(false), 9000)).toBeCloseTo(2 * leg, 12)
  })
})

describe('Alamein movers', () => {
  const exported = simEnvironment(TWIN_WORLDS.alamein.environment)
  if (!exported.ok) throw new Error('Alamein environment is incomplete')
  const input = { environment: exported.environment }

  it('leaves the request unchanged when off or outside Alamein', () => {
    for (const movers of [flightMovers('alamein', 'off'), flightMovers('forest', 'busy'), flightMovers(undefined, 'basic')]) {
      expect(withMovers(input, movers)).toBe(input)
    }
    expect(withMovers(input, flightMovers('alamein', 'basic')).environment).toEqual({ ...exported.environment, movers: ALAMEIN_MOVERS })
  })

  it('passes the protocol schema with closed loops', () => {
    expect(EnvironmentSchema.safeParse(withMovers(input, ALAMEIN_MOVERS).environment).success).toBe(true)
    for (const m of ALAMEIN_MOVERS) {
      expect(m.path.at(-1)!.positionM).toEqual(m.path[0]!.positionM)
      expect(m.path.at(-1)!.yawRad).toBe(m.path[0]!.yawRad)
    }
  })

  it('never touches the spawn point or a remaining box or cylinder', () => {
    const replaced = new Set(ALAMEIN_MOVERS.flatMap((m) => m.replaces ?? []))
    expect(replaced.size).toBe(1)
    const solids = TWIN_WORLDS.alamein.props.filter(({ obstacle }) => !replaced.has(obstacle.id))
    const [sx, sy] = TWIN_WORLDS.alamein.spawnXYM!
    // Footprints as corner points; cylinders count as their bounding squares.
    const corners = (x: number, y: number, yaw: number, a: number, b: number) => [[a, b], [-a, b], [-a, -b], [a, -b]]
      .map(([u, v]) => [x + u! * Math.cos(yaw) - v! * Math.sin(yaw), y + u! * Math.sin(yaw) + v! * Math.cos(yaw)] as const)
    const overlap = (p: ReturnType<typeof corners>, q: ReturnType<typeof corners>) => [p, q].every((shape) => shape.every(([x, y], i) => {
      const [nx, ny] = shape[(i + 1) % 4]!
      const span = (points: typeof p) => points.map(([px, py]) => px * (ny - y) - py * (nx - x))
      return Math.max(...span(p)) > Math.min(...span(q)) && Math.max(...span(q)) > Math.min(...span(p))
    }))
    for (const m of ALAMEIN_MOVERS) {
      const [a, b, half] = m.type === 'box' ? m.halfExtents : [m.radius, m.radius, m.height / 2]
      for (let t = 0; t <= m.path.at(-1)!.timeMs; t += 100) {
        const { positionM: [x, y, z], yawRad } = moverPose(m, t)
        const footprint = corners(x, y, yawRad, a, b)
        expect(overlap(footprint, corners(sx, sy, 0, 1, 1)), m.id).toBe(false)
        const hit = solids.find(({ center, size, obstacle }) => Math.abs(center[2] - z) < size[2] / 2 + half - 0.01
          && overlap(footprint, corners(center[0], center[1], obstacle.yaw ?? 0, size[0] / 2, size[1] / 2)))
        expect(hit?.obstacle.name, `${m.id} at ${t} ms`).toBeUndefined()
      }
    }
  })

  const levels: [TrafficLevel, TwinWorldId, SimMover[]][] = [
    ...(['alamein', 'alamein-v9'] as const).flatMap((worldId) =>
      (['quiet', 'crossing', 'busy'] as const).map((level): [TrafficLevel, TwinWorldId, SimMover[]] => [level, worldId, flightMovers(worldId, level)!])),
    ['town', 'old-town', flightMovers('old-town', 'town')!],
  ]

  it('gives Old Town its own cars, people, dogs and cats, and no other world', () => {
    expect(trafficLevels('old-town')).toEqual(['off', 'town'])
    expect(flightMovers('old-town', 'off')).toBeUndefined()
    expect(flightMovers('old-town', 'busy')).toBeUndefined()
    for (const id of ['alamein', 'alamein-v9', 'pine-valley'] as const) expect(flightMovers(id, 'town')).toBeUndefined()
    const ids = flightMovers('old-town', 'town')!.map(({ id }) => id)
    for (const kind of ['car', 'person', 'dog', 'cat']) expect(ids.some((id) => id.startsWith(`${kind}-`)), kind).toBe(true)
    expect(unrealShowsTraffic('old-town', 'town')).toBe(true)
  })

  it.each(levels)('%s traffic in %s is valid, closed and within real speeds', (level, worldId, movers) => {
    expect(EnvironmentSchema.safeParse(withMovers(input, movers).environment).success).toBe(true)
    expect(movers.length).toBeLessThanOrEqual(64)
    expect(unrealShowsTraffic('alamein', level)).toBe(false)
    for (const m of movers) {
      expect({ ...m.path.at(-1)!, timeMs: 0 }).toEqual(m.path[0])
      const speeds = m.path.slice(1).map((b, i) => Math.hypot(b.positionM[0] - m.path[i]!.positionM[0], b.positionM[1] - m.path[i]!.positionM[1])
        / (b.timeMs - m.path[i]!.timeMs) * 1000)
      expect(Math.max(...speeds), m.id).toBeLessThan(m.type === 'cylinder' ? 1.7 : worldId === 'old-town' ? 8.5 : 6.3)
      if (m.type === 'cylinder') expect(m.path[0]!.positionM[2]).toBeCloseTo(m.height / 2, 3)
    }
  })

  it.each(levels)('%s traffic in %s never meets a wall, the launch point or itself', (_, worldId, movers) => {
    const [sx, sy] = TWIN_WORLDS[worldId].spawnXYM ?? [0, 0]
    // Each mover as circles of its own width: one for a person, nine along a bus.
    const circles = (m: SimMover, ms: number) => {
      const { positionM: [x, y], yawRad } = moverPose(m, ms)
      if (m.type === 'cylinder') return [[x, y, m.radius] as const]
      const [a, b] = m.halfExtents
      return Array.from({ length: 9 }, (_, i) => { const u = (i - 4) / 4 * (a - b); return [x + u * Math.cos(yawRad), y + u * Math.sin(yawRad), b] as const })
    }
    const solids = TWIN_WORLDS[worldId].props.filter(({ center, size }) => center[2] - size[2] / 2 < 1.8 && center[2] + size[2] / 2 > 0.25)
    for (let ms = 0; ms < 280000; ms += 1000) {
      const now = movers.map((m) => circles(m, ms))
      now.forEach((own, i) => {
        for (const [x, y, r] of own) {
          expect(Math.hypot(x - sx, y - sy)).toBeGreaterThan(r + 1.4)
          for (const { center, size, obstacle } of solids) {
            const dx = x - center[0], dy = y - center[1]
            if (Math.abs(dx) + Math.abs(dy) > size[0] + size[1] + 3) continue
            const c = Math.cos(obstacle.yaw ?? 0), s = Math.sin(obstacle.yaw ?? 0)
            const u = Math.max(0, Math.abs(dx * c + dy * s) - size[0] / 2), v = Math.max(0, Math.abs(dy * c - dx * s) - size[1] / 2)
            if ((obstacle.type === 'cylinder' ? Math.hypot(dx, dy) - size[0] / 2 : Math.hypot(u, v)) < r) throw new Error(`${movers[i]!.id} is inside ${obstacle.name} at ${ms} ms`)
          }
          for (let j = 0; j < i; j++) for (const [p, q, w] of now[j]!) {
            if (Math.hypot(x - p, y - q) < r + w) throw new Error(`${movers[i]!.id} meets ${movers[j]!.id} at ${ms} ms`)
          }
        }
      })
    }
  })

  it('faces people where they walk and keeps that direction while they stand', () => {
    const m: SimMover = { id: 'student-1', type: 'cylinder', radius: 0.25, height: 1.8, friction: 0.5, restitution: 0, loop: true, path: [
      { timeMs: 0, positionM: [0, 0, 0.9], yawRad: 0 }, { timeMs: 1000, positionM: [0, 1, 0.9], yawRad: 0 },
      { timeMs: 3000, positionM: [0, 1, 0.9], yawRad: 0 }, { timeMs: 4000, positionM: [0, 0, 0.9], yawRad: 0 },
    ] }
    expect(moverHeading(m, 500)).toEqual({ yawRad: Math.PI / 2, moving: true })
    expect(moverHeading(m, 2000)).toEqual({ yawRad: Math.PI / 2, moving: false })
    expect(moverHeading(m, 7500)).toEqual({ yawRad: -Math.PI / 2, moving: true })
  })

  const binary = join(__dirname, '../../simulation-engine/target/app', process.platform === 'win32' ? 'drone-engine.exe' : 'drone-engine')

  it.skipIf(!existsSync(binary))('is accepted by the built engine', async () => {
    const child = spawn(binary, { stdio: ['pipe', 'pipe', 'ignore'] })
    await once(child, 'spawn')
    const closed = once(child, 'close')
    const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const request = async (command: object) => {
      child.stdin.write(JSON.stringify(command) + '\n')
      return JSON.parse((await replies.next()).value as string) as { ok: boolean; error?: { message: string } }
    }
    try {
      // One body and no motors: sim.run checks the environment only after a vehicle is loaded.
      expect(await request({
        id: 1, type: 'vehicle.load',
        vehicle: {
          version: 1,
          parts: [{ partId: 'body', massKg: 1, com: [0, 0, 0], inertia: [0.01, 0.01, 0.02, 0, 0, 0], pose: { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }, shape: { type: 'box', halfExtents: [0.05, 0.05, 0.02] } }],
          motors: [], totalMassKg: 1, com: [0, 0, 0], inertia: [0.01, 0.01, 0.02, 0, 0, 0], missingMass: [],
        },
      })).toMatchObject({ result: { valid: true } })
      let id = 2
      for (const movers of [ALAMEIN_MOVERS, ...levels.map(([, , m]) => m)]) expect((await request({
        id: id++, type: 'sim.run', airDensityKgM3: 1.2, durationS: 0.05,
        startPositionM: [...TWIN_WORLDS.alamein.spawnXYM!, 0.02], environment: withMovers(input, movers).environment,
      })).error).toBeUndefined()
      await request({ id, type: 'shutdown' })
    } finally {
      child.stdin.end()
      await closed
    }
  })
})
