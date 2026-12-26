import { describe, expect, it } from 'vitest'
import { MAX_OBSTACLES } from '../../electron/ipc/contract'
import { simEnvironment } from '../../src/domain/environment'
import { TWIN_WORLDS, TWIN_WORLD_IDS } from '../../src/domain/twin-worlds'

describe('digital twin worlds', () => {
  it.each(TWIN_WORLD_IDS)('%s has complete collision geometry and a clear spawn', (id) => {
    const { environment, props, terrain, spawnXYM = [0, 0] } = TWIN_WORLDS[id]
    if (id === 'forest') expect(environment.obstacles.length).toBeLessThanOrEqual(MAX_OBSTACLES)
    expect(new Set(environment.obstacles.map((obstacle) => obstacle.id)).size).toBe(props.length)
    const result = simEnvironment(environment, { grids: terrain ? { [terrain.id]: terrain.grid } : undefined })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.environment.obstacles).toHaveLength(props.length)
    expect(result.environment.ground).toEqual(terrain ? null : { friction: 0.65, restitution: 0.05 })
    for (const prop of props) {
      const [x, y, z] = prop.center
      const [width, depth, height] = prop.size
      // Seen from the launch point, along the sides of the shape.
      const [dx, dy, c, s] = [spawnXYM[0] - x, spawnXYM[1] - y, Math.cos(prop.obstacle.yaw ?? 0), Math.sin(prop.obstacle.yaw ?? 0)]
      expect(Math.abs(dx * c + dy * s) - width / 2 > 2 || Math.abs(dy * c - dx * s) - depth / 2 > 2 || z - height / 2 > 2, prop.obstacle.id).toBe(true)
    }
  })
})

it('exports individual rack uprights and shelves instead of filling each rack with a solid collider', () => {
  const obstacles = TWIN_WORLDS.warehouse.environment.obstacles
  expect(obstacles.filter(obstacle => obstacle.id.startsWith('Rack 0-0 upright'))).toHaveLength(4)
  expect(obstacles.filter(obstacle => obstacle.id.startsWith('Rack 0-0 shelf'))).toHaveLength(4)
  expect(obstacles.some(obstacle => obstacle.id === 'Rack 0-0')).toBe(false)
})

it('closes all four sides and the roof of the enlarged Warehouse', () => {
  const obstacles = TWIN_WORLDS.warehouse.environment.obstacles
  const find = (id: string) => obstacles.find(obstacle => obstacle.id === id)
  expect(find('Back wall')?.center?.[0]).toBe(-60)
  expect(find('Loading bay boundary')?.center?.[0]).toBe(60)
  expect(find('North wall')?.center?.[1]).toBe(45)
  expect(find('South wall')?.center?.[1]).toBe(-45)
  expect(find('Roof')?.center?.[2]).toBe(10.25)
})

it('feeds Town10HD buildings, streetlights and vehicles into the flight physics environment', () => {
  const { environment, terrain } = TWIN_WORLDS['city-street']
  const result = simEnvironment(environment, { grids: { [terrain!.id]: terrain!.grid } })
  expect(result.ok).toBe(true)
  if (!result.ok) return
  for (const kind of ['building', 'streetlight', 'vehicle', 'parked-vehicle']) {
    expect(result.environment.obstacles.some(({ id }) => id.startsWith(`town10-${kind}-`))).toBe(true)
  }
})

it('keeps the rotated Engineering stairs and round posts in the Alamein flight environment', () => {
  const { environment } = TWIN_WORLDS.alamein
  const { obstacles } = environment
  expect(obstacles.filter(o => o.type === 'box')).toHaveLength(1075)
  expect(obstacles.filter(o => o.type === 'cylinder')).toHaveLength(165)
  expect(obstacles.find(o => o.name === 'alm-B1-319')).toMatchObject({
    type: 'box', center: [428.986694, 105.240094, 0.115], size: [10, 0.36, 0.23], yaw: 1.029744259,
  })
  expect(obstacles.some(o => o.name.startsWith('alm-B1_Interior-'))).toBe(true)
})

it('round-trips local airflow and refuses unknown fields or invalid gust seeds', async () => {
  const { EnvironmentSchema } = await import('../../electron/main/engine/protocol')
  const scene = { ground: null, obstacles: [] }
  expect(EnvironmentSchema.parse(scene)).toEqual(scene)
  for (const gustSeed of [undefined, 0, 42, 0xffffffff]) {
    const input = { ...scene, airflow: { profile: 'alamein-v1', gustSeed } }
    expect(EnvironmentSchema.parse(input)).toEqual(input)
  }
  for (const gustSeed of [-1, 0.1, 2 ** 32, '1', null]) {
    expect(EnvironmentSchema.safeParse({ ...scene, airflow: { profile: 'alamein-v1', gustSeed } }).success).toBe(false)
  }
  const campus = { ...scene, airflow: { profile: 'alamein-v2', gustSeed: 7 } }
  expect(EnvironmentSchema.parse(campus)).toEqual(campus)
  for (const airflow of [{}, { profile: 'typo' }, { profile: 'alamein-v3' }, { profile: 'alamein-v1', seed: 1 }]) {
    expect(EnvironmentSchema.safeParse({ ...scene, airflow }).success).toBe(false)
  }
})

it('binds the cooked Alamein revision to desktop collision geometry', async () => {
  const { colliderDigest } = await import('../../electron/main/renderer-control')
  const result = simEnvironment(TWIN_WORLDS.alamein.environment)
  if (!result.ok) throw new Error('Alamein export incomplete')
  const { default: wing } = await import('../../src/domain/alamein-registration.json')
  expect(colliderDigest(result.environment.obstacles)).toBe(wing.revision)
  const { contactLabel } = await import('../../src/domain/contact-label')
  for (const id of [wing.baseEntityId, wing.entityId]) {
    expect(contactLabel(`obstacle:${id}`)).toBe(`obstacle:${wing.name}`)
  }
})
