/** Timed movers (documentation/alamein/movers.md): the Alamein preset and the engine's path sampling. */

import traffic from './campus-traffic.json'
import trafficV9 from './campus-traffic-v9.json'
import oldTown from './old-town.json'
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

/** What moves on the campus. `basic` is the short preset the Unreal viewer knows. The rest come from scripts/alamein/scenarios/traffic.py. */
export const TRAFFIC = {
  off: { label: 'Nothing moves', movers: undefined },
  basic: { label: '1 bus and 2 people beside the launch point', movers: ALAMEIN_MOVERS },
  quiet: { label: 'Quiet · 1 bus, 10 students', movers: traffic.levels.quiet as SimMover[] },
  crossing: { label: 'Crossing · 1 bus, 14 students near the launch point', movers: traffic.levels.crossing as SimMover[] },
  town: { label: 'Cars, people, dogs and cats', movers: oldTown.movers as SimMover[] },
  busy: { label: 'Busy · 4 buses, 44 students', movers: traffic.levels.busy as SimMover[] },
} satisfies Record<string, { label: string; movers: SimMover[] | undefined }>
export type TrafficLevel = keyof typeof TRAFFIC

/** The short preset moves a coach that is parked only in the V8 world. The student levels exist for each campus map, on its own roads. Old Town has one set of its own. */
export const trafficLevels = (worldId: TwinWorldId | undefined) =>
  (Object.keys(TRAFFIC) as TrafficLevel[]).filter((level) => level === 'off'
    || (worldId === 'old-town' ? level === 'town' : level !== 'town' && (worldId !== 'alamein-v9' || level !== 'basic')))

/** The movers of this session's flight. Only the two Alamein worlds and Old Town have any. */
export const flightMovers = (worldId: TwinWorldId | undefined, level: TrafficLevel): SimMover[] | undefined =>
  !trafficLevels(worldId).includes(level) ? undefined : worldId === 'alamein' || worldId === 'old-town' ? TRAFFIC[level].movers
    : worldId === 'alamein-v9' && level !== 'off' && level !== 'basic' && level !== 'town' ? trafficV9.levels[level] as SimMover[] : undefined

/** In V8 the Unreal viewer checks for the basic preset and refuses any other set of movers. The V9 and Old Town levels have a body for every one. */
export const unrealShowsTraffic = (worldId: TwinWorldId | undefined, level: TrafficLevel) =>
  worldId !== 'alamein' || level === 'off' || level === 'basic'

/** Which way a mover without its own heading faces, and whether it is walking. A pause keeps the last direction. */
export function moverHeading({ path, loop }: SimMover, timeMs: number): { yawRad: number; moving: boolean } {
  const end = path[path.length - 1]!.timeMs
  const ms = loop && end > 0 ? timeMs % end : Math.min(timeMs, end)
  let i = 0
  while (i < path.length - 2 && path[i + 1]!.timeMs <= ms) i++
  for (let back = 0; back < path.length - 1; back++) {
    const k = (i - back + path.length - 1) % (path.length - 1)
    const [ax, ay] = path[k]!.positionM
    const [bx, by] = path[k + 1]!.positionM
    if (Math.hypot(bx - ax, by - ay) > 1e-3) return { yawRad: Math.atan2(by - ay, bx - ax), moving: back === 0 && (loop || timeMs < end) }
  }
  return { yawRad: 0, moving: false }
}

/** Metres covered since time 0, over all loops. */
export function moverDistance({ path, loop }: SimMover, timeMs: number): number {
  const end = path[path.length - 1]!.timeMs
  const ms = loop && end > 0 ? timeMs % end : Math.min(timeMs, end)
  let lap = 0
  let now = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!
    const b = path[i]!
    const leg = Math.hypot(b.positionM[0] - a.positionM[0], b.positionM[1] - a.positionM[1])
    lap += leg
    now += leg * Math.min(1, Math.max(0, (ms - a.timeMs) / (b.timeMs - a.timeMs)))
  }
  return now + (loop && end > 0 ? lap * Math.floor(timeMs / end) : 0)
}

/** Adds movers to a flight start request. Without movers the request is returned unchanged. */
export const withMovers = <T extends { environment: unknown }>(input: T, movers: SimMover[] | undefined): T =>
  movers ? { ...input, environment: { ...(input.environment as object), movers } } : input
