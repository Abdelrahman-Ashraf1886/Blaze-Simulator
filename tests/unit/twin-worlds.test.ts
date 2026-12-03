import { describe, expect, it } from 'vitest'
import { MAX_OBSTACLES } from '../../electron/ipc/contract'
import { simEnvironment } from '../../src/domain/environment'
import { TWIN_WORLDS, TWIN_WORLD_IDS } from '../../src/domain/twin-worlds'

describe('digital twin worlds', () => {
  it.each(TWIN_WORLD_IDS)('%s has complete collision geometry and a clear spawn', (id) => {
    const { environment, props } = TWIN_WORLDS[id]
    expect(environment.obstacles.length).toBeLessThanOrEqual(MAX_OBSTACLES)
    expect(new Set(environment.obstacles.map((obstacle) => obstacle.id)).size).toBe(props.length)
    const result = simEnvironment(environment)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.environment.obstacles).toHaveLength(props.length)
    expect(result.environment.ground).toEqual({ friction: 0.65, restitution: 0.05 })
    for (const prop of props) {
      const [x, y] = prop.center
      const [width, depth] = prop.size
      expect(Math.abs(x) - width / 2 > 2 || Math.abs(y) - depth / 2 > 2).toBe(true)
    }
  })
})
