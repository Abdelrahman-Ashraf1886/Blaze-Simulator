/** Timed movers (documentation/alamein/movers.md): the Alamein preset and the engine's path sampling. */

import { TWIN_WORLDS, type TwinWorldId } from './twin-worlds'

type Vec3 = [number, number, number]
export type MoverPoint = { timeMs: number; positionM: Vec3; yawRad: number }
export type SimMover = {
  id: string
  friction: number
  restitution: number
  replaces?: string[]
  loop: boolean
  path: MoverPoint[]
} & ({ type: 'box'; halfExtents: Vec3 } | { type: 'cylinder'; radius: number; height: number })

const TAU = 2 * Math.PI

/** Shortest signed turn from a to b, as engine-core `environment/movers.rs::arc`. */
function arc(a: number, b: number) {
  const d = ((b % TAU) - (a % TAU)) % TAU
  return d > Math.PI ? d - TAU : d < -Math.PI ? d + TAU : d
}

/** Pose at a simulation time, as engine-core `Mover::sample`. */
export function moverPose({ path, loop }: SimMover, timeMs: number): { positionM: Vec3; yawRad: number } {
  const end = path[path.length - 1]!.timeMs
  const ms = loop && end > 0 ? timeMs % end : timeMs
  let next = 0
  while (next < path.length && path[next]!.timeMs <= ms) next++
  const a = path[next - 1]!
  const b = path[next]
  if (!b) return { positionM: a.positionM, yawRad: a.yawRad }
  const f = (ms - a.timeMs) / (b.timeMs - a.timeMs)
  return {
    positionM: a.positionM.map((v, i) => v + (b.positionM[i]! - v) * f) as Vec3,
    yawRad: a.yawRad + arc(a.yawRad, b.yawRad) * f,
  }
}

// The nearest parked coach drives 25 m forward along its own axis, waits and reverses back.
const parked = TWIN_WORLDS.alamein.props.find(({ obstacle }) => obstacle.name === 'alm-Boarding-1237')!
const [busX, busY, busZ] = parked.center
const busYaw = parked.obstacle.yaw!
const busAt = (timeMs: number, distanceM: number): MoverPoint => ({
  timeMs, positionM: [busX + distanceM * Math.cos(busYaw), busY + distanceM * Math.sin(busYaw), busZ], yawRad: busYaw,
})
const surface = { friction: parked.obstacle.friction!, restitution: parked.obstacle.restitution! }

// Walkers circle rectangles beside the launch point, in metres out from the façade and along it.
const [spawnX, spawnY] = TWIN_WORLDS.alamein.spawnXYM!
function walker(id: string, corners: [out: number, along: number][]): SimMover {
  const height = 1.8
  const points = [...corners, corners[0]!].map(([out, along]): Vec3 => [
    spawnX + out * Math.cos(busYaw - Math.PI / 2) + along * Math.cos(busYaw),
    spawnY + out * Math.sin(busYaw - Math.PI / 2) + along * Math.sin(busYaw),
    height / 2,
  ])
  let timeMs = 0
  const path = points.map((positionM, i): MoverPoint => {
    // 1.25 m/s.
    if (i > 0) timeMs += Math.round(Math.hypot(positionM[0] - points[i - 1]![0], positionM[1] - points[i - 1]![1]) * 800)
    return { timeMs, positionM, yawRad: 0 }
  })
  return { ...surface, id, type: 'cylinder', radius: 0.25, height, loop: true, path }
}

export const ALAMEIN_MOVERS: SimMover[] = [
  {
    ...surface, id: 'moving-bus', type: 'box', halfExtents: parked.size.map((v) => v / 2) as Vec3,
    replaces: [parked.obstacle.id], loop: true,
    path: [busAt(0, 0), busAt(3000, 0), busAt(11000, 25), busAt(14000, 25), busAt(22000, 0)],
  },
  walker('walker-1', [[3, 4], [3, 10], [6, 10], [6, 4]]),
  walker('walker-2', [[4, -4], [8, -4], [8, -10], [4, -10]]),
]

/** The movers of this session's flight. Only the Alamein world has any. */
export const flightMovers = (worldId: TwinWorldId | undefined, enabled: boolean): SimMover[] | undefined =>
  worldId === 'alamein' && enabled ? ALAMEIN_MOVERS : undefined

/** Adds movers to a flight start request. Without movers the request is returned unchanged. */
export const withMovers = <T extends { environment: unknown }>(input: T, movers: SimMover[] | undefined): T =>
  movers ? { ...input, environment: { ...(input.environment as object), movers } } : input
