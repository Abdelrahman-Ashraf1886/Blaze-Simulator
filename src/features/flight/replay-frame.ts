import { Quaternion, Vector3 } from 'three'
import type { RecordingHeader, RecordingSeries } from '../../../electron/ipc/contract'
import { EnvironmentSchema, VehicleDefinitionSchema, type Environment, type VehicleDefinition } from '../../../electron/main/engine/protocol'
import { TWIN_WORLDS } from '../../domain/twin-worlds'
import { idleFrame } from './EngineFlightSource'
import type { FlightFrame, Quat, Vec3 } from './frame'

const POSITION = ['state.position.x', 'state.position.y', 'state.position.z']
const ROTATION = ['state.quaternion.x', 'state.quaternion.y', 'state.quaternion.z', 'state.quaternion.w']
export const REPLAY_POSE_CHANNELS = [...POSITION, ...ROTATION]

export function recordedBuild(header: RecordingHeader) {
  const load = JSON.parse(header.vehicleLoad)
  if (load?.type !== 'vehicle.load') throw new Error('Recorded vehicle.load is unavailable')
  const vehicle = VehicleDefinitionSchema.parse(load.vehicle)
  const start = JSON.parse(header.startRequest)
  const environment = EnvironmentSchema.safeParse(header.kind === 'flight' ? start?.environment : start?.config?.environment)
  return { vehicle, environment: environment.success ? environment.data : undefined }
}

/** Recorded obstacles minus those a mover takes the place of; FlightViewport draws the movers. */
export const replayObstacles = ({ obstacles, movers }: Environment) =>
  obstacles.filter(({ id }) => !movers?.some((mover) => mover.replaces?.includes(id)))

const near = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-6)

/** IDs of a campus world's obstacles, or undefined unless the recording holds every one of them unchanged. */
export function recordedAlamein({ obstacles, ground }: Environment, worldId: 'alamein' | 'alamein-v9' = 'alamein'): ReadonlySet<string> | undefined {
  const { props } = TWIN_WORLDS[worldId]
  if (!ground || obstacles.length < props.length) return
  const recorded = new Map(obstacles.map((obstacle) => [obstacle.id, obstacle]))
  const same = props.every(({ obstacle, center, size }) => {
    const found = recorded.get(obstacle.id)
    const yaw = obstacle.yaw ?? 0
    if (!found || found.type === 'hull' || !near(found.center, center)) return false
    if (found.type === 'cylinder') return near([2 * found.radius, found.height], [size[0], size[2]])
    // A quaternion and its negative are the same turn.
    const [x, y, z, w] = found.quaternion
    const turn = Math.abs(z * Math.sin(yaw / 2) + w * Math.cos(yaw / 2))
    return near(found.halfExtents.map((v) => 2 * v), size) && near([x, y, turn], [0, 0, 1])
  })
  return same ? new Set(props.map(({ obstacle }) => obstacle.id)) : undefined
}

/** Which campus world a recording was flown in, if any. */
export function recordedCampus(environment: Environment) {
  for (const worldId of ['alamein', 'alamein-v9'] as const) {
    const ids = recordedAlamein(environment, worldId)
    if (ids) return { worldId, ids }
  }
}

// Same integer-step clock used by electron/main/telemetry/reader.ts.
export function replayTimeAt(header: RecordingHeader, index: number): number {
  return (header.firstSampleStep + index * header.samplePeriodSteps) * header.stepLengthS
}

/** Latest recorded row at or before the playhead, clamped to the recorded range. */
export function replayIndexAt(header: RecordingHeader, count: number, timeS: number): number {
  let first = 0
  let stop = count
  while (first < stop) {
    const mid = first + Math.floor((stop - first) / 2)
    if (replayTimeAt(header, mid) <= timeS) first = mid + 1
    else stop = mid
  }
  return Math.max(0, first - 1)
}

export function replayWindowAt(header: RecordingHeader, count: number, index: number) {
  // Read one simulated second at a time (250 rows at the D11 sample rate).
  const rows = Math.max(1, Math.ceil(1 / (header.samplePeriodSteps * header.stepLengthS)))
  const first = index - index % rows
  return { first, fromS: replayTimeAt(header, first), toS: replayTimeAt(header, Math.min(count, first + rows) - 1) }
}

export function replayFrame(series: readonly RecordingSeries[], row: number, vehicle: VehicleDefinition): FlightFrame | undefined {
  const points = new Map(series.map(({ channel, points }) => [channel, points[row]]))
  const timeS = points.get(POSITION[0]!)?.timeS
  if (timeS === undefined) return
  const pose = REPLAY_POSE_CHANNELS.map((name) => {
    const point = points.get(name)
    return point?.timeS === timeS ? point.value : null
  })
  if (!pose.every((value) => value !== null && Number.isFinite(value))) return
  const positionM = pose.slice(0, POSITION.length) as Vec3
  const quaternion = pose.slice(POSITION.length) as Quat
  const comM = new Vector3(...vehicle.com).applyQuaternion(new Quaternion(...quaternion)).add(new Vector3(...positionM)).toArray()
  // The read-only viewport consumes the clock and pose. Diagnostic fields retain the idle representation.
  return { ...idleFrame(0, positionM, vehicle.com), timeS, positionM, quaternion, comM }
}
