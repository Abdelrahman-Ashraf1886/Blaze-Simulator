import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { simEnvironment } from '../../src/domain/environment'
import { flightMovers, moverPose, trafficLevels } from '../../src/domain/movers'
import { colliderDigest, requiredLevel, viewerExitMessage, worldManifest } from '../../electron/main/renderer-control'
import { TWIN_WORLDS } from '../../src/domain/twin-worlds'
import { EnvironmentSchema } from '../../electron/main/engine/protocol'
import { groundOrder, placementMatrix } from '../../src/features/flight/campus-v9-layout'
import { recordedAlamein } from '../../src/features/flight/replay-frame'

const world = TWIN_WORLDS['alamein-v9']
const layout = JSON.parse(readFileSync('unreal-renderer/campus_v9/layout.json', 'utf8')) as {
  meshes: Record<string, { label: string; min: number[]; max: number[] }>; placements: Record<string, number[][]>
}
/** Is there something solid at this point? */
const solid = (x: number, y: number, z: number) => world.props.some(({ obstacle, center, size }) => {
  if (Math.abs(z - center[2]) > size[2] / 2) return false
  const [dx, dy] = [x - center[0], y - center[1]]
  if (obstacle.type === 'cylinder') return Math.hypot(dx, dy) < size[0] / 2
  const [c, s] = [Math.cos(obstacle.yaw ?? 0), Math.sin(obstacle.yaw ?? 0)]
  return Math.abs(dx * c + dy * s) < size[0] / 2 && Math.abs(-dx * s + dy * c) < size[1] / 2
})

describe('V9 campus world', () => {
  it('has a mesh for every part and a layer for every piece of ground', () => {
    for (const name of Object.keys(layout.placements)) expect(existsSync(`unreal-renderer/campus_v9/meshes/${name}.glb`), name).toBe(true)
    const ground = Object.keys(layout.placements).filter((name) => layout.meshes[name]!.label === 'ground' && name !== 'kerb')
    expect(new Set(groundOrder(ground).values()).size).toBe(ground.length)
  })

  it('turns glTF axes into east, north, up at the place of the part', () => {
    const at = new Vector3(1, 2, -3).applyMatrix4(placementMatrix([10, 20, 5, 90, 1, 1, 1]))
    expect(at.toArray().map((v) => Math.round(v * 1e6) / 1e6)).toEqual([7, 21, 7])
    expect(new Vector3(0, 0, 0).applyMatrix4(placementMatrix([1, 2, 0.12, 0, 1, 1, 1])).z).toBe(0)
  })

  it('is solid where the V9 buildings stand and open where they are not', () => {
    // V9 only: the middle of E3, E5's west wing. Medicine, Engineering and the mosque stand in both.
    for (const [x, y, z] of [[318, -143, 3], [168, 32, 6], [410, 117, 10], [252, 224, 10]] as const) expect(solid(x, y, z), `${x}, ${y}`).toBe(true)
    // Launch point, high above it, under the west gate roof, and between two slabs of the unfinished W2.
    const slab = [217, -5] as const
    expect(solid(...slab, 3.9)).toBe(true)
    const [x, y] = world.spawnXYM!
    for (const [px, py, pz] of [[x, y, 1], [x, y, 30], [-2, -1, 3], [205, 0, 2]] as [number, number, number][]) expect(solid(px, py, pz), `${px}, ${py}`).toBe(false)
    for (const { size } of world.props) expect(Math.min(...size)).toBeGreaterThan(0.005)
  })

  it('keeps every placed car, wall, lamp and kerb where its mesh is', () => {
    for (const [x, y] of layout.placements.kerb!) expect(solid(x!, y!, 0.1), `kerb at ${x}, ${y}`).toBe(true)
    for (const part of ['car', 'minibus', 'campus_wall', 'street_light']) {
      for (const [x, y] of layout.placements[part]!) expect(solid(x!, y!, 1), `${part} at ${x}, ${y}`).toBe(true)
    }
  })

  it('goes to the engine whole and is recognised in a recording, apart from V8', () => {
    const result = simEnvironment(world.environment)
    if (!result.ok) throw new Error('V9 export incomplete')
    const environment = EnvironmentSchema.parse(result.environment)
    expect(recordedAlamein(environment, 'alamein-v9')?.size).toBe(world.props.length)
    expect(recordedAlamein(environment)).toBeUndefined()
  })

  it('offers its own traffic, which stays out of everything solid', () => {
    expect(trafficLevels('alamein-v9')).toEqual(['off', 'quiet', 'crossing', 'busy'])
    expect(trafficLevels('alamein')).toContain('basic')
    expect(flightMovers('alamein-v9', 'basic')).toBeUndefined()
    const busy = flightMovers('alamein-v9', 'busy')!
    expect(busy).toHaveLength(48)
    expect(busy).not.toBe(flightMovers('alamein', 'busy'))
    for (const mover of busy) {
      for (let ms = 0; ms < 280_000; ms += 7_001) {
        const { positionM: [x, y] } = moverPose(mover, ms)
        expect(solid(x, y, 1), `${mover.id} at ${ms} ms`).toBe(false)
      }
    }
  })

  it('asks Unreal for the V9 flight level, which carries the digest of these shapes', () => {
    const result = simEnvironment(world.environment)
    if (!result.ok) throw new Error('V9 export incomplete')
    expect(requiredLevel('alamein-v9', { visualization: { authoredWorld: true } })).toBe('/Game/Blaze/Worlds/AlameinV9')
    expect(requiredLevel('alamein-v9', { visualization: { authoredWorld: true, campusNight: true } })).toBe('/Game/Blaze/Worlds/AlameinV9Night')
    expect(requiredLevel('alamein-v9', {})).toBeUndefined()
    expect(viewerExitMessage(42, 'alamein-v9')).toContain('build_flight.py')
    const digest = colliderDigest(result.environment.obstacles)
    expect(worldManifest('alamein-v9', { flightStart: { environment: result.environment } })).toMatchObject({ obstacleCount: 6018, collidersDigest: digest })
    // The level script runs inside Unreal and has its own copy of the digest.
    const python = process.platform === 'win32' ? 'py' : 'python3'
    const script = "import sys; sys.dont_write_bytecode = True; sys.path.insert(0, 'unreal-renderer/campus_v9'); import build_flight; print(*build_flight.digest())"
    expect(execFileSync(python, ['-c', script], { encoding: 'utf8' }).trim()).toBe(`${digest} 6018`)
  })
})
