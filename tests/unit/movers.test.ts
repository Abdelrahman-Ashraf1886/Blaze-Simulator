import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, expect, it } from 'vitest'
import { EnvironmentSchema } from '../../electron/main/engine/protocol'
import { simEnvironment } from '../../src/domain/environment'
import { ALAMEIN_MOVERS, flightMovers, moverPose, withMovers, type SimMover } from '../../src/domain/movers'
import { TWIN_WORLDS } from '../../src/domain/twin-worlds'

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

describe('Alamein movers', () => {
  const exported = simEnvironment(TWIN_WORLDS.alamein.environment)
  if (!exported.ok) throw new Error('Alamein environment is incomplete')
  const input = { environment: exported.environment }

  it('leaves the request unchanged when off or outside Alamein', () => {
    for (const movers of [flightMovers('alamein', false), flightMovers('forest', true), flightMovers(undefined, true)]) {
      expect(withMovers(input, movers)).toBe(input)
    }
    expect(withMovers(input, flightMovers('alamein', true)).environment).toEqual({ ...exported.environment, movers: ALAMEIN_MOVERS })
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
      expect((await request({
        id: 2, type: 'sim.run', airDensityKgM3: 1.2, durationS: 0.05,
        startPositionM: [...TWIN_WORLDS.alamein.spawnXYM!, 0.02], environment: withMovers(input, ALAMEIN_MOVERS).environment,
      })).error).toBeUndefined()
      await request({ id: 3, type: 'shutdown' })
    } finally {
      child.stdin.end()
      await closed
    }
  })
})
