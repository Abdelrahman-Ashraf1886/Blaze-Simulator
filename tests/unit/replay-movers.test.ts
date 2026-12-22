import { describe, expect, it } from 'vitest'
import type { RecordingHeader } from '../../electron/ipc/contract'
import { EnvironmentSchema } from '../../electron/main/engine/protocol'
import { simEnvironment } from '../../src/domain/environment'
import type { SimMover } from '../../src/domain/movers'
import { TWIN_WORLDS } from '../../src/domain/twin-worlds'
import { recordedAlamein, recordedBuild, replayObstacles } from '../../src/features/flight/replay-frame'

const box = (id: string) => ({ id, center: [0, 0, 1], quaternion: [0, 0, 0, 1], friction: 0.5, restitution: 0, halfExtents: [1, 1, 1] })
// Not the Alamein preset: replay must take what the recording stored.
const mover: SimMover = {
  id: 'recorded-bus', type: 'box', halfExtents: [1, 1, 1], friction: 0.5, restitution: 0, replaces: ['parked'], loop: false,
  path: [{ timeMs: 0, positionM: [0, 0, 1], yawRad: 0 }],
}
const environment = { ground: { friction: 0.5, restitution: 0 }, obstacles: [box('parked'), box('wall')] }

const replayed = (recorded: object) => recordedBuild({
  kind: 'flight',
  vehicleLoad: JSON.stringify({ type: 'vehicle.load', vehicle: {
    version: 1,
    parts: [{ partId: 'body', massKg: 1, com: [0, 0, 0], inertia: [0.01, 0.01, 0.02, 0, 0, 0], pose: { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }, shape: { type: 'box', halfExtents: [0.05, 0.05, 0.02] } }],
    motors: [], totalMassKg: 1, com: [0, 0, 0], inertia: [0.01, 0.01, 0.02, 0, 0, 0], missingMass: [],
  } }),
  startRequest: JSON.stringify({ type: 'flight.session.start', environment: recorded }),
} as RecordingHeader).environment!

const drawn = (recorded: ReturnType<typeof replayed>) => replayObstacles(recorded).map(({ id }) => id)

describe('recording replay movers', () => {
  it('takes movers from the recording and hides what they replace', () => {
    const recorded = replayed({ ...environment, movers: [mover] })
    expect(recorded.movers).toEqual([mover])
    expect(drawn(recorded)).toEqual(['wall'])
  })

  it('leaves a recording without movers unchanged', () => {
    const recorded = replayed(environment)
    expect(recorded).toEqual(EnvironmentSchema.parse(environment))
    expect(recorded).not.toHaveProperty('movers')
    expect(drawn(recorded)).toEqual(['parked', 'wall'])
  })
})

describe('recorded Alamein world', () => {
  const campus = () => {
    const result = simEnvironment(TWIN_WORLDS.alamein.environment)
    if (!result.ok) throw new Error('Alamein environment is incomplete')
    return EnvironmentSchema.parse(structuredClone(result.environment))
  }

  it('recognises the full campus and leaves other obstacles to the plain renderer', () => {
    const recorded = campus()
    expect(recordedAlamein(recorded)?.size).toBe(1240)
    recorded.obstacles.push(...EnvironmentSchema.parse(environment).obstacles)
    expect(recordedAlamein(recorded)?.has('wall')).toBe(false)
  })

  it('draws the recorded shapes when any of them differs', () => {
    const missing = campus()
    missing.obstacles.pop()
    const moved = campus()
    moved.obstacles[400]!.center[2] += 0.03
    const turned = campus()
    turned.obstacles[0]!.quaternion = [0, 0, 0, 1]
    for (const recorded of [missing, moved, turned, replayed(environment)]) expect(recordedAlamein(recorded)).toBeUndefined()
  })
})
