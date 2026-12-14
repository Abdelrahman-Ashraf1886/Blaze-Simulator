/**
 * Harness centrelines in assembled, world Z-up metres.
 * - Seat each end at the shared model connector. Use the facing face for unlisted ports.
 * - Run axially along plates and along arms, with one conductor radius of surface clearance.
 *   Use circular bends sized for the inside of the cable and check them against the assembly.
 * - Carry three phase leads down from the motor base and along the arm underside. Secure
 *   the flat ribbon every 60 mm and turn beside the arm when entering the centre stack.
 * - Route paired red/black power wires on the plate faces and keep signal runs in adjacent lanes.
 * - Change levels outside plate and arm outlines or along a mast. Seat JST and XT60 plugs,
 *   and finish exposed ESC pads with solder fillets.
 * - Keep route choice deterministic. Add an estimated 10 mm of service length at each end.
 */
import { Matrix4, Vector3 } from 'three'
import type { AssemblyDocument, WireEnd } from '../../../electron/ipc/contract'
import { awgDiameterM } from '../../domain/units'
import { portsOf, type PortKind } from '../../domain/wiring'
import type { FrameGeometry } from '../../three/frame-geometry'
import { armShape, clampRoot, plateCorners, plateReach, spacers } from '../../three/frame-shapes'
import type { Bounds, Vec3 } from '../../three/views'
import { partConnectors, type WireConnector } from '../../three/wire-connectors'
import { shapeExtent, type AssetBounds } from './assembly-ops'
import { boxBounds, worldMatrices } from './inspection'
import { effectiveShape, type ComponentIndex } from './links'
import { wiringParts } from './wiring-input'

type XY = readonly [number, number]
type Arm = FrameGeometry['armMounts'][number]

export interface WireRoute {
  points: Vec3[]
  lengthMm: number
}

export interface HarnessEnd extends WireConnector {
  partId: string
  port: string
  fallback?: boolean
  arm?: Arm
}

export interface HarnessRoute extends WireRoute {
  ends: [HarnessEnd, HarnessEnd]
  kind: PortKind | undefined
  radius: number
  conductors: number
  bends: { first: number; last: number; radius: number }[]
  ties: { point: Vec3; direction: Vec3; width: number; thickness: number }[]
}

interface Solid {
  minZ: number
  maxZ: number
  planes: [nx: number, ny: number, offset: number][]
  corners: XY[]
  owner?: string
  support?: boolean
  inverse?: Matrix4
  bounds?: Bounds
}

interface PartBox {
  bounds: Bounds
  centre: Vec3
  arm?: Arm
  motor: boolean
  matrix: Matrix4
  connectors: Map<string, WireConnector>
  ports: ReturnType<typeof portsOf>
}

const EPS = 1e-8
const SERVICE_MM = 20
const atZ = (p: XY | Vec3, z: number): Vec3 => [p[0], p[1], z]
const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const add = (a: Vec3, b: Vec3, scale = 1): Vec3 => [a[0] + b[0] * scale, a[1] + b[1] * scale, a[2] + b[2] * scale]
const direction = (a: Vec3, b: Vec3): Vec3 => add([0, 0, 0], add(b, a, -1), 1 / distance(a, b))
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const transform = ([x, y, z]: Vec3, { elements: e }: Matrix4): Vec3 => [
  e[0]! * x + e[4]! * y + e[8]! * z + e[12]!,
  e[1]! * x + e[5]! * y + e[9]! * z + e[13]!,
  e[2]! * x + e[6]! * y + e[10]! * z + e[14]!,
]

function prism(outline: XY[], minZ: number, maxZ: number): Solid {
  return {
    minZ,
    maxZ,
    planes: outline.map(([x, y], i) => {
      const [nextX, nextY] = outline[(i + 1) % outline.length]!
      const length = Math.hypot(nextX - x, nextY - y)
      const nx = (y - nextY) / length
      const ny = (nextX - x) / length
      return [nx, ny, nx * x + ny * y]
    }),
    corners: outline,
    bounds: { min: [Math.min(...outline.map((p) => p[0])), Math.min(...outline.map((p) => p[1])), minZ], max: [Math.max(...outline.map((p) => p[0])), Math.max(...outline.map((p) => p[1])), maxZ] },
  }
}

function frameSolids(doc: AssemblyDocument, geo: FrameGeometry): Solid[] {
  const { plateSize, plateThickness: tp, armWidth, armThickness: t, motorDiagonal } = doc.frame
  const outline = plateCorners(plateSize)
  const plates = tp ? [prism(outline, -tp, 0), prism(outline, t, t + tp)] : [prism(outline, 0, t)]
  const radius = motorDiagonal / 2
  const steps = 16
  return plates.concat(geo.motors.flatMap((motor) => {
    const [dx, dy] = motor.armDirection
    const clamp = tp ? { root: clampRoot(plateSize, armWidth, geo.motors.length), angle: motor.angle } : undefined
    const { root, padRadius, rootWidth } = armShape(radius, armWidth, plateSize, clamp)
    const neck = radius - Math.sqrt(padRadius ** 2 - (armWidth / 2) ** 2)
    const halfRoot = rootWidth / 2
    const halfTip = armWidth / 2
    const world = ([x, y]: XY): XY => [x * dx - y * dy, x * dy + y * dx]
    // Treat cutouts as solid. The circumscribed pad also covers the round mesh between samples.
    const pad = padRadius / Math.cos(Math.PI / steps)
    return [
      prism(([[root, -halfRoot], [Math.max(root + EPS, neck), -halfTip], [Math.max(root + EPS, neck), halfTip], [root, halfRoot]] as XY[]).map(world), 0, t),
      prism(Array.from({ length: steps }, (_, i) => {
        const angle = (i + 0.5) * 2 * Math.PI / steps
        return world([radius + pad * Math.cos(angle), pad * Math.sin(angle)])
      }), 0, t),
    ]
  }))
}

/** Clip a segment to an open prism, so contact with an endpoint's face is allowed. */
function intersects(a: Vec3, b: Vec3, solid: Solid): boolean {
  let lo = 0
  let hi = 1
  const clip = (start: number, end: number) => {
    if (start <= EPS && end <= EPS) return false
    if (start <= EPS) lo = Math.max(lo, (EPS - start) / (end - start))
    if (end <= EPS) hi = Math.min(hi, (EPS - start) / (end - start))
    return lo < hi
  }
  if (!clip(a[2] - solid.minZ, b[2] - solid.minZ) || !clip(solid.maxZ - a[2], solid.maxZ - b[2])) return false
  return solid.planes.every(([nx, ny, offset]) => clip(nx * a[0] + ny * a[1] - offset, nx * b[0] + ny * b[1] - offset))
}



function partBoxes(doc: AssemblyDocument, geo: FrameGeometry, components: ComponentIndex, assets: AssetBounds, solids: Solid[]): Map<string, PartBox> {
  const matrices = worldMatrices(doc, geo)
  const wiring = wiringParts(doc, geo, components)
  const parts = new Map(doc.parts.map((p) => [p.id, p]))
  const boxes = new Map<string, PartBox>()
  doc.parts.forEach((part, index) => {
    const shape = effectiveShape(part, components)
    const extent = shapeExtent(shape, assets)
    if (!extent) return
    const matrix = matrices.get(part.id)!
    let root = part
    for (let i = 0; root.parentId && i < parts.size; i++) root = parts.get(root.parentId) ?? root
    const motor = part.kind === 'motor'
    const arm = geo.armMounts.find((a) => root.mountId === a.id || root.mountId === 'motor-' + a.number)
    const bounds = boxBounds(matrix, extent)
    const connectors = partConnectors(wiring[index]!, shape, matrix, geo, arm?.number)
    const [x, y, z] = extent
    const half = [x / 2, y / 2, z / 2] as const
    const [hx, hy, hz] = half
    const { min, max } = bounds
    const centre = add(min, add(max, min, -1), 0.5)
    const outline: XY[] = shape.type === 'cylinder'
      ? Array.from({ length: 16 }, (_, i) => [hx * Math.cos(i * Math.PI / 8), hy * Math.sin(i * Math.PI / 8)])
      : [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]]
    solids.push({ ...prism(outline, -hz, hz), owner: part.id, support: part.kind !== 'propeller', inverse: matrix.clone().invert(), bounds })
    boxes.set(part.id, { bounds, centre, arm, motor, matrix, connectors, ports: portsOf(wiring[index]!) })
  })
  return boxes
}

function connector(end: WireEnd, part: PartBox, peer: PartBox): HarnessEnd {
  const port = part.connectors.get(end.port)
  if (port) return {
    ...port, ...end, arm: part.arm,
    anchor: new Vector3(...port.anchor).applyMatrix4(part.matrix).toArray(),
    plugAnchor: port.plugAnchor && new Vector3(...port.plugAnchor).applyMatrix4(part.matrix).toArray(),
    direction: new Vector3(...port.direction).transformDirection(part.matrix).toArray(),
  }
  const delta = add(peer.centre, part.centre, -1)
  const axis = ([0, 1, 2] as const).reduce((best, i) => Math.abs(delta[i]) > Math.abs(delta[best]) ? i : best, 0)
  const sign = Math.sign(delta[axis]) || 1
  const anchor: [number, number, number] = [...part.centre]
  const normal: [number, number, number] = [0, 0, 0]
  anchor[axis] = (sign > 0 ? part.bounds.max : part.bounds.min)[axis]
  normal[axis] = sign
  return { ...end, anchor, direction: normal, kind: 'jst', width: 0.004, height: 0.0025, fallback: true, arm: part.arm }
}

/**
 * Search effort is counted in routing steps (segment clearance and support checks), so a wire that no
 * path can serve stops after a bounded amount of work instead of trying every candidate. The count is
 * deterministic: the same document always gives the same routes.
 */
const OUT_OF_EFFORT = Symbol('out of effort')
const WIRE_EFFORT = 60000
const SPENT_WIRE_EFFORT = 100
const WIRE_SUPPORT_CHECKS = 16
let effort = 0
let effortLimit = Infinity
let supportChecks = 0
let supportLimit = Infinity
const spend = (units: number) => {
  effort += units
  if (effort > effortLimit) throw OUT_OF_EFFORT
}

function clearSegment(a: Vec3, b: Vec3, solids: Solid[], owner?: string): boolean {
  spend(1)
  const loX = Math.min(a[0], b[0]) + EPS
  const hiX = Math.max(a[0], b[0]) - EPS
  const loY = Math.min(a[1], b[1]) + EPS
  const hiY = Math.max(a[1], b[1]) - EPS
  const loZ = Math.min(a[2], b[2]) + EPS
  const hiZ = Math.max(a[2], b[2]) - EPS
  for (const solid of solids) {
    if (owner && solid.owner === owner) continue
    const box = solid.bounds
    if (box && (hiX <= box.min[0] || loX >= box.max[0] || hiY <= box.min[1] || loY >= box.max[1] || hiZ <= box.min[2] || loZ >= box.max[2])) continue
    const m = solid.inverse
    if (m ? intersects(transform(a, m), transform(b, m), solid) : intersects(a, b, solid)) return false
  }
  return true
}

interface Cable {
  radius: number
  bend: number
  conductors: number
}

function cableOf(kind: PortKind | undefined, gauge: number | null): Cable {
  const conductors = kind === 'phases' ? 3 : kind === 'power' ? 2 : 1
  const radius = awgDiameterM(gauge ?? (conductors === 3 ? 22 : conductors === 2 ? 18 : 28)) / 2 + (conductors > 1 ? 0.00022 : 0.00015)
  // The innermost conductor needs 2 diameters from the bend centre to its inside wall.
  return { conductors, radius, bend: (4 + conductors) * radius }
}

function simplified(raw: Vec3[]): Vec3[] {
  const points: Vec3[] = []
  for (const p of raw) {
    const b = points.at(-1)
    if (b && distance(b, p) < EPS) continue
    const a = points.at(-2)
    if (a && b && dot(direction(a, b), direction(b, p)) > 1 - 1e-7) points.pop()
    points.push(p)
  }
  return points
}

function rounded(raw: Vec3[], radius: number): { points: Vec3[]; bends: HarnessRoute['bends'] } | undefined {
  const corners = simplified(raw)
  if (corners.length < 2) return undefined
  const bends: HarnessRoute['bends'] = []
  const points = [corners[0]!]
  let previousTrim = 0
  for (let i = 1; i < corners.length - 1; i++) {
    const a = corners[i - 1]!
    const b = corners[i]!
    const c = corners[i + 1]!
    const u = direction(a, b)
    const v = direction(b, c)
    const cosine = Math.max(-1, Math.min(1, dot(u, v)))
    const angle = Math.acos(cosine)
    const trim = radius * Math.tan(angle / 2)
    if (previousTrim + trim > distance(a, b) + EPS) {
      if (i <= 1 || i >= corners.length - 2) return undefined
      const previous = direction(corners[i - 2]!, a)
      const drop = cosine > -0.5 && dot(previous, u) > cosine ? i - 1 : i
      corners.splice(drop, 1)
      return rounded(corners, radius)
    }
    if (trim > distance(b, c) + EPS) {
      if (i >= corners.length - 2) return undefined
      const drop = i > 1 ? i : i + 1 < corners.length - 2 ? i + 1 : -1
      if (drop < 0) return undefined
      corners.splice(drop, 1)
      return rounded(corners, radius)
    }
    const tangent = add(b, u, -trim)
    const normal = add([0, 0, 0], add(v, u, -cosine), 1 / Math.sin(angle))
    const skipStart = distance(points.at(-1)!, tangent) <= EPS
    const first = skipStart ? points.length - 1 : points.length
    const samples = Math.max(2, Math.ceil(angle / (Math.PI / 12)))
    for (let j = skipStart ? 1 : 0; j <= samples; j++) {
      const t = angle * j / samples
      points.push(add(add(tangent, u, radius * Math.sin(t)), normal, radius * (1 - Math.cos(t))))
    }
    bends.push({ first, last: points.length - 1, radius })
    previousTrim = trim
  }
  const end = corners.at(-1)!
  if (distance(points.at(-1)!, end) > EPS) points.push(end)
  return { points, bends }
}

function ramp(start: Vec3, axis: Vec3, z: number, bend: number): Vec3[] {
  const dz = z - start[2]
  if (Math.abs(dz) < EPS) return [start]
  const run = Math.max(Math.abs(dz), 2 * bend)
  const tail = bend * (1.05 + Math.tan(Math.atan2(Math.abs(dz), run) / 2))
  return [start, atZ(add(start, axis, run), z), atZ(add(start, axis, run + tail), z)]
}

/** Short axial runs plus orthogonal detours around parts. Lane offsets keep parallel runs separated. */
function* flat(a: Vec3, b: Vec3, solids: Solid[], bend: number, lanes: XY[], shift: number, plate: Solid | undefined, inset: number): Generator<Vec3[]> {
  const z = a[2]
  const via = (x: number, y: number): Vec3 => [x, y, z]
  const inFace = (p: Vec3) => !plate || plate.planes.every(([nx, ny, offset]) => nx * p[0] + ny * p[1] >= offset + inset - EPS)
  const seen = new Set<string>()
  const open = (path: Vec3[]) => {
    spend(1)
    const simple = simplified(path)
    const key = simple.map((p) => p[0] + '/' + p[1]).join('|')
    if (seen.has(key)) return false
    seen.add(key)
    return simple.every((p, i) => (i === 0 || i === simple.length - 1 || inFace(p)) && (i === 0 || clearSegment(simple[i - 1]!, p, solids)))
  }
  const simple = [[a, via(a[0], b[1]), b], [a, via(b[0], a[1]), b]]
  for (const path of simple) if (open(path)) yield path
  const relevant = solids.filter((s) => s.bounds && z >= s.bounds.min[2] - EPS && z <= s.bounds.max[2] + EPS)
  spend(relevant.length / 4)
  const margins = relevant.flatMap((s): XY[] => (s.bounds ? [s.bounds.min, s.bounds.max].map((p) => [p[0], p[1]] as XY) : s.corners))
  const candidates = ([0, 1] as const).map((axis) => {
    const start = a[axis]
    const end = b[axis]
    const middle = (start + end) / 2
    const rim = plate?.bounds ? [plate.bounds.min[axis] + inset + 0.0002 + shift, plate.bounds.max[axis] - inset - 0.0002 - shift] : []
    return [...new Set([middle, ...[start, end].flatMap((v) => [v - 2 * bend - 0.0005, v + 2 * bend + 0.0005]),
      ...rim, ...lanes.map((p) => p[axis]), ...margins.flatMap((p) => [p[axis] - bend - shift, p[axis] + bend + shift])])]
      .sort((p, q) => Math.abs(p - middle) - Math.abs(q - middle))
  })
  for (const x of candidates[0]!) {
    const path = [a, via(x, a[1]), via(x, b[1]), b]
    if (open(path)) yield path
  }
  for (const y of candidates[1]!) {
    const path = [a, via(a[0], y), via(b[0], y), b]
    if (open(path)) yield path
  }
  for (const [x, y] of lanes) {
    const paths = [[a, via(x, a[1]), via(x, y), via(b[0], y), b], [a, via(a[0], y), via(x, y), via(x, b[1]), b]]
    for (const path of paths) if (open(path)) yield path
  }
}

function* ground(end: HarnessEnd, part: PartBox, z: number, cable: Cable, solids: Solid[], shift = 0, fanout = 0, plate?: Solid, inset = 0): Generator<Vec3[]> {
  const { anchor, direction: axis, partId } = end
  const { radius, bend } = cable
  const outward = end.kind === 'gland' || end.kind === 'pad' ? 0.0018 : end.kind === 'xt60' ? 0.006 : 0.003
  const tip = add(anchor, axis, outward + bend)
  const open = (p: Vec3[]) => p.every((point, i) => !i || clearSegment(p[i - 1]!, point, solids, i === 1 ? partId : undefined))
  const inFace = (p: Vec3) => !plate || plate.planes.every(([nx, ny, offset]) => nx * p[0] + ny * p[1] >= offset + inset - EPS)
  const fallback: Vec3[][] = []
  if (Math.abs(axis[2]) < 0.01) {
    if (Math.abs(anchor[2] - z) < EPS) {
      if (open([anchor, tip])) yield [anchor, tip]
      return
    }
    const cross: Vec3 = [-axis[1], axis[0], 0]
    if (fanout) {
      const stem = add(anchor, axis, outward)
      const branch = add(add(stem, axis, 0.008), cross, fanout)
      const line = [anchor, stem, branch, ...ramp(add(branch, axis, bend), axis, z, bend)]
      if (open(line)) {
        if (inFace(line.at(-1)!)) yield line
        else fallback.push(line)
      }
    }
    for (const extra of [0, 2 * bend, 0.014, 0.026]) {
      const stop = add(tip, axis, extra + shift)
      const straight = [anchor, ...ramp(stop, axis, z, bend)]
      if (open(straight)) {
        if (inFace(straight.at(-1)!)) yield straight
        else fallback.push(straight)
      }
      for (const sign of [1, -1]) {
        const side = add(stop, cross, sign * (2 * bend + radius))
        const branch = [anchor, stop, ...ramp(side, add([0, 0, 0], cross, sign), z, bend)]
        if (open(branch)) {
          if (inFace(branch.at(-1)!)) yield branch
          else fallback.push(branch)
        }
      }
    }
    yield* fallback
    return
  }
  if ((z - anchor[2]) * axis[2] >= outward + bend) {
    if (axis[2] < -0.99 && anchor[2] - z > 6 * bend) {
      const post = solids.find((s) => {
        if (!s.owner || s.owner === partId || !s.bounds) return false
        const { min, max } = s.bounds
        if (min[2] > z + EPS || max[2] < tip[2] - 0.02) return false
        const r = Math.max(max[0] - min[0], max[1] - min[1]) / 2
        return Math.hypot(anchor[0] - (min[0] + max[0]) / 2, anchor[1] - (min[1] + max[1]) / 2) <= r + 0.02
      })
      if (post) {
        const { min, max } = post.bounds!
        const cx = (min[0] + max[0]) / 2
        const cy = (min[1] + max[1]) / 2
        const r = Math.max(max[0] - min[0], max[1] - min[1]) / 2 + radius + 0.0008
        const base = Math.atan2(anchor[1] - cy, anchor[0] - cx)
        const drop = Math.min(0.01, (tip[2] - z) / 3)
        for (const sign of [1, -1]) {
          const p1: Vec3 = [cx + r * Math.cos(base - sign * Math.PI / 4), cy + r * Math.sin(base - sign * Math.PI / 4), tip[2] - drop]
          const p2: Vec3 = [cx + r * Math.cos(base - sign * Math.PI / 2), cy + r * Math.sin(base - sign * Math.PI / 2), tip[2] - 2 * drop]
          const path = [anchor, tip, p1, p2, atZ(p2, z)]
          if (open(path)) {
            if (inFace(path.at(-1)!)) yield path
            else fallback.push(path)
          }
        }
      }
    }
    const straight = [anchor, atZ(anchor, z)]
    if (open(straight)) {
      if (inFace(straight.at(-1)!)) yield straight
      else fallback.push(straight)
    }
    yield* fallback
    return
  }
  const { min, max } = part.bounds
  const escape = (p: Vec3, i: 0 | 1, sign: number, allowance: number): Vec3 => {
    const next: [number, number, number] = [...p]
    next[i] = (sign < 0 ? min[i] : max[i]) + sign * allowance
    return next
  }
  // Vertical sockets clear the case first, then drop beside its nearest edge.
  const faces = ([0, 1] as const).flatMap((i) => [-1, 1].map((sign) => ({ i, sign, p: escape(tip, i, sign, bend + radius) })))
  faces.sort((a, b) => distance(a.p, tip) - distance(b.p, tip))
  for (const { i, sign } of faces) {
    for (const extra of [0, 2 * bend, 0.015]) {
      const edge = escape(tip, i, sign, bend + radius + shift + extra)
      const path = [anchor, tip, edge, atZ(edge, z)]
      if (open(path)) {
        if (inFace(path.at(-1)!)) yield path
        else fallback.push(path)
      }
    }
  }
  yield* fallback
}

const armPoint = ([x, y]: Vec3, along: number, across: number, z: number): Vec3 => [x * along - y * across, y * along + x * across, z]

function motorAccess(end: HarnessEnd, arm: Arm, cable: Cable, doc: AssemblyDocument, lane: number): Vec3[] {
  const axis = arm.armDirection
  const { radius, bend } = cable
  const { anchor } = end
  const { armWidth } = doc.frame
  const cross: Vec3 = [-axis[1], axis[0], 0]
  const outward = Math.abs(dot(end.direction, cross)) > EPS ? end.direction : add(add([0, 0, 0], axis, -Math.cos(Math.PI / 6)), cross, 0.5)
  const leadSide = Math.sign(dot(outward, cross))
  const side = leadSide * (Math.max(armWidth / 2, Math.abs(dot(anchor, cross))) + 2 * radius + 0.0008)
  const turn = add(anchor, outward, (side - dot(anchor, cross)) / dot(outward, cross))
  const along = dot(turn, axis) - Math.max(3 * bend, anchor[2] + radius)
  return [
    anchor, turn,
    armPoint(axis, along, side, -radius), armPoint(axis, along, lane, -radius),
  ]
}

/** Step under the plate while still supported by the arm. */
function underPlate(arm: Arm, plate: Solid, cable: Cable, lane: number, z: number, depth: number): Vec3[] {
  const axis = arm.armDirection
  const cross = armPoint(axis, 0, lane, 0)
  const reach = Math.min(...plate.planes.map(([nx, ny, offset]) => {
    const slope = nx * axis[0] + ny * axis[1]
    return slope < -EPS ? (offset - nx * cross[0] - ny * cross[1]) / slope : Infinity
  }))
  const run = 2 * cable.bend
  const clear = Math.max(cable.radius + 0.0002, cable.bend * Math.tan(Math.atan2(Math.abs(z + cable.radius), run) / 2) + 0.0001)
  return [
    armPoint(axis, reach + run + clear, lane, -cable.radius),
    armPoint(axis, reach + clear, lane, z),
    armPoint(axis, reach - depth * cable.bend - 0.002, lane, z),
  ]
}

function* armGates(arm: Arm, doc: AssemblyDocument, cable: Cable, lane: number, side: number, z: number): Generator<Vec3[]> {
  const axis = arm.armDirection
  const reach = plateReach(doc.frame.plateSize, Math.atan2(axis[1], axis[0]))
  const { radius, bend } = cable
  const outside = reach + bend + radius
  const across = side * (0.675 * doc.frame.armWidth + radius)
  const climb = Math.abs(z + radius) < 2 * bend + EPS ? Math.sqrt(Math.max(0, (2 * bend) ** 2 - (z + radius) ** 2)) + 0.0005 : 0
  for (const extra of [0, bend]) {
    const start = outside + climb + extra
    yield [
      armPoint(axis, start, lane, -radius), armPoint(axis, start, across, -radius),
      armPoint(axis, outside, across, z), armPoint(axis, reach - 3 * bend, across, z),
    ]
  }
}

/** Enter the sandwich along the side of the arm, then wrap onto the top face. */
function* phaseGapGates(arm: Arm, doc: AssemblyDocument, plate: Solid, cable: Cable, side: number, z: number): Generator<Vec3[]> {
  const axis = arm.armDirection
  const { plateSize, armWidth, armThickness } = doc.frame
  const { radius, bend } = cable
  const reach = plateReach(plateSize, Math.atan2(axis[1], axis[0]))
  const p = (s: number, c: number, height: number) => armPoint(axis, s, side * c, height)
  for (const across of [0.675 * armWidth + radius, 0.62 * armWidth + radius]) {
    const outer = reach + 5 * bend
    const base = [p(outer, 0, -radius), p(outer, across, -radius), p(outer - 3 * bend, across, armThickness / 2)]
    for (const depth of [4, 5.5, 2.5]) {
      const gap = p(reach - depth * bend, across, armThickness / 2)
      const cross: Vec3 = [-axis[1] * side, axis[0] * side, 0]
      const faces = plate.planes.filter(([nx, ny]) => Math.abs(nx * ny) < EPS && nx * cross[0] + ny * cross[1] < -0.5)
      for (const [nx, ny, offset] of faces) {
        const normal: Vec3 = [-nx, -ny, 0]
        const tangent: Vec3 = [-ny, nx, 0]
        const distanceToEdge = nx * gap[0] + ny * gap[1] - offset
        const edge = add(gap, normal, distanceToEdge + bend + radius)
        const towardCentre = -Math.sign(dot(tangent, edge)) || 1
        for (const slide of [1.75, 2.5, 4, -1.75, -2.5, -4].map((value) => value * towardCentre * bend)) {
          const exit = atZ(add(edge, tangent, slide), z)
          const inside = add(exit, normal, -(3 * bend + radius))
          yield [...base, gap, edge, exit, inside]
        }
      }
    }
  }
}

function armLane(end: HarnessEnd, kind: PortKind | undefined): number {
  if (kind === 'phases' || !end.arm) return 0
  const [x, y] = end.arm.armDirection
  const across = -y * end.anchor[0] + x * end.anchor[1]
  return across
}

function tiesOnArm(points: Vec3[], arm: Arm | undefined, doc: AssemblyDocument, cable: Cable): HarnessRoute['ties'] {
  if (!arm) return []
  const axis = arm.armDirection
  const reach = plateReach(doc.frame.plateSize, Math.atan2(axis[1], axis[0]))
  const { radius } = cable
  const ties: HarnessRoute['ties'] = []
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!
    const b = points[i]!
    if (Math.abs(a[2] + radius) > EPS || Math.abs(b[2] + radius) > EPS || Math.abs(dot(direction(a, b), axis)) < 1 - EPS
      || Math.abs(a[0] * axis[1] - a[1] * axis[0]) > EPS) continue
    const lo = Math.max(reach + 0.004, Math.min(dot(a, axis), dot(b, axis)) + 0.004)
    const hi = Math.max(dot(a, axis), dot(b, axis)) - 0.004
    const count = Math.max(0, Math.ceil((hi - lo) / 0.06))
    for (let j = 0; j < count; j++) {
      const along = lo + (hi - lo) * (j + 0.5) / count
      ties.push({ point: armPoint(axis, along, 0, doc.frame.armThickness / 2 - radius), direction: axis, width: doc.frame.armWidth, thickness: doc.frame.armThickness + 2 * radius })
    }
  }
  return ties
}

function* armAccess(end: HarnessEnd, part: PartBox, cable: Cable, solids: Solid[], plate: Solid, doc: AssemblyDocument, kind: PortKind | undefined, z: number, target: Vec3): Generator<Vec3[]> {
  const arm = end.arm!
  const axis = arm.armDirection
  const lane = armLane(end, kind)
  const bases = part.motor ? [motorAccess(end, arm, cable, doc, lane)] : ground(end, part, -cable.radius, cable, solids)
  for (const path of bases) {
    if (Math.abs(z + cable.radius) < EPS) {
      yield path
      continue
    }
    const p = path.at(-1)!
    const localLane = -axis[1] * p[0] + axis[0] * p[1]
    if (z < 0) {
      if (Math.abs(localLane) <= doc.frame.armWidth / 2) {
        for (const depth of [2, 4, 6]) yield [...path, ...underPlate(arm, plate, cable, localLane, z, depth)]
      }
      const limit = doc.frame.armWidth / 3
      for (const candidate of new Set([Math.max(-limit, Math.min(limit, localLane)), 0, -limit, limit])) {
        if (Math.abs(candidate - localLane) < EPS) continue
        for (const advance of [cable.bend, 2 * cable.bend, 4 * cable.bend]) {
          const along = dot(p, axis) - advance
          yield [...path, armPoint(axis, along, candidate, -cable.radius), ...underPlate(arm, plate, cable, candidate, z, 4)]
        }
      }
      continue
    }
    const preferred = Math.sign(lane || (-axis[1] * target[0] + axis[0] * target[1])) || 1
    const sides = [preferred, -preferred]
    if (kind === 'phases' && doc.frame.plateThickness && z > 0 && Math.abs(localLane) < EPS) {
      for (const side of sides) for (const gate of phaseGapGates(arm, doc, plate, cable, side, z)) yield [...path, ...gate]
    }
    for (const side of sides) for (const gate of armGates(arm, doc, cable, localLane, side, z)) yield [...path, ...gate]
  }
}

const GATE_END: HarnessEnd = { partId: '', port: '', anchor: [0, 0, 0], direction: [0, 0, 1], kind: 'jst', width: 0, height: 0 }
const GATE_ENDS: HarnessRoute['ends'] = [GATE_END, GATE_END]

function* edgeCrossings(a: Vec3, b: Vec3, plate: Solid, cable: Cable, solids: Solid[], reserved: Lanes[]): Generator<Vec3[]> {
  const { bend, radius } = cable
  const dz = Math.abs(b[2] - a[2])
  const slide = dz < 2 * bend + EPS ? Math.sqrt(Math.max(0, (2 * bend) ** 2 - dz * dz)) + 0.0005 : 0
  const step = Math.max(2 * radius + 0.001, 0.0025)
  const gates = plate.corners.flatMap(([x, y], i) => {
    const [ex, ey] = plate.corners[(i + 1) % plate.corners.length]!
    // Axial crossings keep the straight sections on the face aligned with the frame.
    if (Math.abs(x - ex) > EPS && Math.abs(y - ey) > EPS) return []
    const [nx, ny] = plate.planes[i]!
    const length = Math.hypot(ex - x, ey - y)
    const axis: Vec3 = [(ex - x) / length, (ey - y) / length, 0]
    const origin: Vec3 = [x, y, a[2]]
    const margin = Math.min(length / 2, bend + radius + 0.002)
    const lo = margin
    const hi = length - margin
    if (hi < lo - EPS) return []
    const clamp = (v: number) => Math.max(lo, Math.min(hi, v))
    const lanes = [clamp(dot(add(b, origin, -1), axis)), clamp(dot(add(a, origin, -1), axis))]
    for (let u = lo; u <= hi + EPS; u += step) lanes.push(Math.min(hi, u))
    const unique = new Set<number>()
    return lanes.flatMap((lane) => {
      const key = Math.round(lane * 1e4)
      if (unique.has(key)) return []
      unique.add(key)
      const target = slide ? (lane + slide <= hi + EPS ? lane + slide : lane - slide >= lo - EPS ? lane - slide : NaN) : lane
      if (Number.isNaN(target)) return []
      const edgeA = add(origin, axis, lane)
      const edgeB = target === lane ? edgeA : add(origin, axis, target)
      const insideA = add(edgeA, [nx, ny, 0], bend + radius + 0.002)
      const outsideA = add(edgeA, [nx, ny, 0], -bend - radius)
      const outsideB = atZ(add(edgeB, [nx, ny, 0], -bend - radius), b[2])
      const insideB = atZ(add(edgeB, [nx, ny, 0], bend + radius + 0.002), b[2])
      return [[insideA, outsideA, outsideB, insideB]]
    })
  })
  gates.sort((p, q) => distance(p[3]!, b) - distance(q[3]!, b))
  const fallback: Vec3[][] = []
  for (const gate of gates) {
    if (!gate.slice(1).every((p, i) => clearSegment(gate[i]!, p, solids))) continue
    const lane: Lanes = { ...runs(gate), ends: GATE_ENDS, radius }
    if (reserved.some((prior) => sharesLane(lane, prior))) {
      fallback.push(gate)
      continue
    }
    yield gate
  }
  yield* fallback
}

function* candidatePaths(ends: [HarnessEnd, HarnessEnd], parts: [PartBox, PartBox], doc: AssemblyDocument, geo: FrameGeometry, cable: Cable, kind: PortKind | undefined, solids: Solid[], lanes: XY[], shift: number, fanout: [number, number], slots: [number, number], arms: Solid[], partSolids: Solid[], plateZ: readonly [number, number], reserved: Lanes[]): Generator<Vec3[]> {
  if (kind === 'phases' && !ends[0].arm && ends[1].arm) {
    for (const path of candidatePaths([ends[1], ends[0]], [parts[1], parts[0]], doc, geo, cable, kind, solids, lanes, shift, [fanout[1], fanout[0]], [slots[1], slots[0]], arms, partSolids, plateZ, reserved)) yield path.reverse()
    return
  }
  const { bend, radius } = cable
  const plate = solids[0]!
  const inset = radius + 0.002
  const top = geo.plates[0]!.position[2] + radius
  const bottom = geo.plates[1]!.position[2] - radius
  const sameArm = ends[0].arm && ends[0].arm === ends[1].arm
  const initial = (p: PartBox) => p.centre[2] < geo.plates[1]!.position[2] ? bottom : top
  const aZ = sameArm ? -radius : parts[0].arm ? kind === 'phases' ? initial(parts[1]) : bottom : initial(parts[0])
  const bZ = sameArm ? -radius : parts[1].arm ? kind === 'phases' ? aZ : bottom : initial(parts[1])
  const approach = (i: 0 | 1, z: number) => {
    const end = ends[i]
    return end.arm
      ? armAccess(end, parts[i], cable, solids, plate, doc, kind, z, ends[i === 0 ? 1 : 0].anchor)
      : ground(end, parts[i], z, cable, solids, slots[i], fanout[i], sameArm ? undefined : plate, inset)
  }
  const access = function* (i: 0 | 1, z: number) {
    for (const path of approach(i, z)) {
      if (kind !== 'phases' || !ends[i].arm || sameArm) {
        yield path
        continue
      }
      const route = rounded(path, bend)
      if (!route || !supported(route.points, plate, plateZ, arms, partSolids, cable)) continue
      if (route.points.some((p, j) => j && !clearSegment(route.points[j - 1]!, p, solids, j === 1 ? ends[i].partId : undefined))) continue
      yield path
    }
  }
  const finishIter = access(1, bZ)
  const finishCache: Vec3[][] = []
  const finishes = function* () {
    yield* finishCache
    for (const path of finishIter) {
      finishCache.push(path)
      yield path
    }
  }
  for (const start of access(0, aZ)) {
    const a = start.at(-1)!
    for (const finish of finishes()) {
      const b = finish.at(-1)!
      const reverse = [...finish].reverse()
      if (sameArm && clearSegment(a, b, solids)) yield [...start, ...reverse]
      if (Math.abs(a[2] - b[2]) < EPS) {
        for (const middle of flat(a, b, solids, bend, lanes, shift, sameArm ? undefined : plate, inset)) yield [...start, ...middle, ...reverse]
      } else {
        for (const gate of edgeCrossings(a, b, plate, cable, solids, reserved)) {
          const right: Vec3[][] = []
          for (const path of flat(gate[3]!, b, solids, bend, lanes, shift, plate, inset)) {
            const half = rounded([gate[1]!, gate[2]!, gate[3]!, ...path, ...reverse], bend)
            if (!half || !followsFace(half, geo, plate, radius)) continue
            right.push(path)
            if (right.length === 4) break
          }
          if (!right.length) continue
          let tried = 0
          for (const first of flat(a, gate[0]!, solids, bend, lanes, shift, plate, inset)) {
            const half = rounded([...start, ...first, gate[0]!, gate[1]!, gate[2]!], bend)
            if (!half || !followsFace(half, geo, plate, radius)) continue
            for (const last of right) yield [...start, ...first, ...gate, ...last, ...reverse]
            if (++tried === 4) break
          }
        }
      }
    }
  }
}

interface Run {
  start: Vec3
  end: Vec3
  axis: Vec3
  length: number
  travelled: number
}

function runs(points: Vec3[]): { spans: Run[]; total: number } {
  const spans: Run[] = []
  let total = 0
  for (let i = 1; i < points.length; i++) {
    const start = points[i - 1]!
    const next = points[i]!
    const length = distance(start, next)
    if (length >= 0.001) spans.push({ start, end: next, axis: direction(start, next), length, travelled: total })
    total += length
  }
  return { spans, total }
}

function nearby(a: Vec3, b: Vec3, c: Vec3, d: Vec3, gap: number): boolean {
  return Math.min(a[0], b[0]) - Math.max(c[0], d[0]) < gap && Math.min(c[0], d[0]) - Math.max(a[0], b[0]) < gap
    && Math.min(a[1], b[1]) - Math.max(c[1], d[1]) < gap && Math.min(c[1], d[1]) - Math.max(a[1], b[1]) < gap
    && Math.min(a[2], b[2]) - Math.max(c[2], d[2]) < gap && Math.min(c[2], d[2]) - Math.max(a[2], b[2]) < gap
}

function doublesBack(points: Vec3[], cable: Cable): boolean {
  spend(20)
  const diameter = 2 * cable.radius
  const spans = points.slice(1).map((end, i) => {
    const start = points[i]!
    const length = distance(start, end)
    return { start, end, length, axis: length > EPS ? direction(start, end) : [0, 0, 0] as Vec3 }
  })
  for (let i = 0; i < spans.length; i++) {
    const a = spans[i]!
    let separation = 0
    for (let j = i + 1; j < spans.length; j++) {
      const b = spans[j]!
      if (a.length + separation + b.length >= 3 * cable.bend && nearby(a.start, a.end, b.start, b.end, diameter)) {
        const count = Math.max(1, Math.ceil(a.length / 0.001))
        for (let k = 0; k <= count; k++) {
          const along = a.length * k / count
          const first = Math.max(0, 3 * cable.bend - (a.length - along) - separation)
          if (first > b.length) continue
          const delta = add(add(a.start, a.axis, along), b.start, -1)
          const nearest = Math.max(first, Math.min(b.length, dot(delta, b.axis)))
          if (Math.hypot(...add(delta, b.axis, -nearest)) < diameter) return true
        }
      }
      separation += b.length
    }
  }
  return false
}

function outlineDistance(p: Vec3, solid: Solid): number {
  if (solid.planes.every(([nx, ny, offset]) => nx * p[0] + ny * p[1] >= offset)) return 0
  let nearest = Infinity
  for (let i = 0; i < solid.corners.length; i++) {
    const a = solid.corners[i]!
    const b = solid.corners[(i + 1) % solid.corners.length]!
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const fraction = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)))
    nearest = Math.min(nearest, Math.hypot(p[0] - a[0] - fraction * dx, p[1] - a[1] - fraction * dy))
  }
  return nearest
}

function supported(points: Vec3[], plate: Solid, plateZ: readonly [number, number], arms: Solid[], parts: Solid[], cable: Cable): boolean {
  if (++supportChecks > supportLimit) throw OUT_OF_EFFORT
  spend(10 + points.reduce((sum, p, i) => sum + (i ? distance(points[i - 1]!, p) : 0), 0) / 0.0015)
  const edge = cable.bend + 2 * cable.radius
  const band = 2 * cable.radius + 0.001
  const nearPart = (p: Vec3, solid: Solid) => {
    const local = transform(p, solid.inverse!)
    return Math.hypot(outlineDistance(local, solid), Math.max(0, solid.minZ - local[2], local[2] - solid.maxZ)) <= edge
  }
  const inPlate = (p: Vec3) => outlineDistance(p, plate) === 0
  const nearPlateEdge = (p: Vec3) => outlineDistance(p, plate) <= edge && p[2] >= plateZ[0] - edge && p[2] <= plateZ[1] + edge
  const underArm = (p: Vec3, arm: Solid) => Math.abs(p[2]) <= band && arm.planes.every(([nx, ny, offset]) => nx * p[0] + ny * p[1] >= offset)
  const onFrame = (p: Vec3) => inPlate(p) || nearPlateEdge(p) || arms.some((arm) => {
    const { min, max } = arm.bounds!
    if (p[0] < min[0] - band || p[0] > max[0] + band || p[1] < min[1] - band || p[1] > max[1] + band) return false
    if (p[2] < -band || p[2] > arm.maxZ + band) return false
    const inArm = arm.planes.every(([nx, ny, offset]) => nx * p[0] + ny * p[1] >= offset)
    if (inArm) return Math.abs(p[2]) <= band || arm.planes.some(([nx, ny, offset]) => nx * p[0] + ny * p[1] - offset <= band)
    return outlineDistance(p, arm) <= band
  }) || parts.some((part) => {
    const bounds = part.bounds!
    return ([0, 1, 2] as const).every((i) => p[i] >= bounds.min[i] - edge && p[i] <= bounds.max[i] + edge) && nearPart(p, part)
  })
  return points.every((end, i) => {
    if (!i) return onFrame(end)
    const start = points[i - 1]!
    if ((inPlate(start) && inPlate(end)) || (nearPlateEdge(start) && nearPlateEdge(end))) return true
    if (arms.some((arm) => underArm(start, arm) && underArm(end, arm))) return true
    const count = Math.max(1, Math.ceil(distance(start, end) / 0.00075))
    const delta = add(end, start, -1)
    for (let j = 1; j <= count; j++) {
      const point = add(start, delta, j / count)
      if (onFrame(point)) continue
      return false
    }
    return true
  })
}

function followsFace(route: NonNullable<ReturnType<typeof rounded>>, geo: FrameGeometry, plate: Solid, radius: number): boolean {
  const { points, bends } = route
  const axes: Vec3[] = [[1, 0, 0], [0, 1, 0], ...geo.armMounts.map((arm) => arm.armDirection)]
  let arc = 0
  return points.every((p, i) => {
    if (!i) return true
    while (bends[arc] && i > bends[arc]!.last) arc++
    if (bends[arc] && i > bends[arc]!.first) return true
    const a = points[i - 1]!
    if (Math.abs(a[2] - p[2]) > EPS || distance(a, p) < EPS) return true
    if (Math.abs(a[2] - geo.plates[0]!.position[2] - radius) > EPS && Math.abs(a[2] - geo.plates[1]!.position[2] + radius) > EPS) return true
    const middle = add(a, add(p, a, -1), 0.5)
    if (plate.planes.some(([nx, ny, offset]) => nx * middle[0] + ny * middle[1] < offset)) return true
    return axes.some((axis) => Math.abs(dot(axis, direction(a, p))) >= Math.cos(Math.PI / 180))
  })
}

interface Lanes {
  ends: HarnessRoute['ends']
  radius: number
  spans: Run[]
  total: number
}

const sameSocket = (a: HarnessEnd, b: HarnessEnd) => a.partId === b.partId && (a.port === b.port || (!!a.group && a.group === b.group))

function sharesLane(candidate: Lanes, reserved: Lanes): boolean {
  const clearance = candidate.radius + reserved.radius
  const near = (ends: Lanes['ends'], other: Lanes['ends'], side: 0 | 1) => other.some((end) => sameSocket(ends[side], end)) ? 0.015 : 0
  const aStart = near(candidate.ends, reserved.ends, 0)
  const aStop = candidate.total - near(candidate.ends, reserved.ends, 1)
  const bStart = near(reserved.ends, candidate.ends, 0)
  const bStop = reserved.total - near(reserved.ends, candidate.ends, 1)
  for (const a of candidate.spans) {
    const start = Math.max(0, aStart - a.travelled)
    const stop = Math.min(a.length, aStop - a.travelled)
    if (stop <= start) continue
    for (const b of reserved.spans) {
      const slope = dot(a.axis, b.axis)
      if (Math.abs(slope) < 0.99985 || !nearby(a.start, a.end, b.start, b.end, clearance)) continue
      if (Math.abs(a.axis[2]) < EPS && Math.abs(b.axis[2]) < EPS && Math.abs(a.start[2] - b.start[2]) >= clearance) continue
      const delta = add(b.start, a.start, -1)
      const along = dot(delta, a.axis)
      const lo = Math.max(0, bStart - b.travelled)
      const hi = Math.min(b.length, bStop - b.travelled)
      if (hi <= lo) continue
      const first = along + slope * (slope > 0 ? lo : hi)
      const last = along + slope * (slope > 0 ? hi : lo)
      const overlapStart = Math.max(start, first)
      const overlapEnd = Math.min(stop, last)
      if (overlapEnd <= overlapStart + EPS) continue
      const offset = add(delta, a.axis, -along)
      const yaw = add(b.axis, a.axis, -slope)
      const k = Math.min((overlapEnd - along) / slope, (overlapStart - along) / slope)
      const upper = Math.max((overlapEnd - along) / slope, (overlapStart - along) / slope)
      const closest = Math.max(k, Math.min(upper, -dot(offset, yaw) / Math.max(EPS, dot(yaw, yaw))))
      if (Math.hypot(...add(offset, yaw, closest)) < clearance - EPS) return true
    }
  }
  return false
}

export function wireHarness(doc: AssemblyDocument, geo: FrameGeometry, components: ComponentIndex, assets: AssetBounds): ReadonlyMap<string, HarnessRoute> {
  const routes = new Map<string, HarnessRoute>()
  if (!doc.wires?.length) return routes
  const solids = frameSolids(doc, geo)
  const { plateSize, plateThickness, armWidth, armThickness } = doc.frame
  if (plateThickness) {
    for (const [x, y] of spacers(geo.motors.map((m) => m.angle), plateSize, armWidth)) {
      const outline = Array.from({ length: 8 }, (_, i): XY => [x + 0.003 * Math.cos(i * Math.PI / 4), y + 0.003 * Math.sin(i * Math.PI / 4)])
      solids.push(prism(outline, 0, armThickness))
    }
  }
  const plateZ = [solids[0]!.minZ, (plateThickness ? solids[1]! : solids[0]!).maxZ] as const
  const arms = solids.slice(plateThickness ? 2 : 1, (plateThickness ? 2 : 1) + 2 * geo.motors.length)
  const partStart = solids.length
  const boxes = partBoxes(doc, geo, components, assets, solids)
  const partSolids = solids.slice(partStart).filter((s) => s.support)
  const half = plateSize * 0.38
  const lanes: XY[] = [[half, half], [-half, half], [half, -half], [-half, -half]]
  const reserved: Lanes[] = []
  const keyOf = (end: WireEnd) => end.partId + '/' + end.port
  const connections = new Map<string, number>()
  for (const wire of doc.wires) for (const end of [wire.from, wire.to]) {
    const key = keyOf(end)
    connections.set(key, (connections.get(key) ?? 0) + 1)
  }
  const usedPorts = new Map<string, number>()
  const usedParts = new Map<string, number>()
  let failedEffort = 0
  let signalLane = 0
  let powerLane = 0
  for (const wire of doc.wires) {
    const from = boxes.get(wire.from.partId)
    const to = boxes.get(wire.to.partId)
    if (!from || !to || from === to) continue
    const ends: [HarnessEnd, HarnessEnd] = [connector(wire.from, from, to), connector(wire.to, to, from)]
    const kind = from.ports.find((p) => p.id === wire.from.port)?.kind ?? to.ports.find((p) => p.id === wire.to.port)?.kind
    const cable = cableOf(kind, wire.gaugeAwg)
    const spacing = 2 * cable.radius + 0.00015
    const shift = cable.conductors === 1 ? (signalLane++ % 10) * spacing : cable.conductors === 2 ? (powerLane++ % 8) * spacing : 0
    const nextSlot = (end: HarnessEnd) => {
      const used = usedParts.get(end.partId) ?? 0
      usedParts.set(end.partId, used + 1)
      return (used % 8) * spacing
    }
    const fan = (end: HarnessEnd) => {
      const key = keyOf(end)
      const total = connections.get(key) ?? 1
      const index = usedPorts.get(key) ?? 0
      usedPorts.set(key, index + 1)
      return total > 1 ? (index - (total - 1) / 2) * spacing * 1.25 : 0
    }
    const wireLanes: XY[] = shift ? lanes.map(([x, y]) => [x - Math.sign(x) * shift, y - Math.sign(y) * shift]) : lanes
    const slots: [number, number] = [nextSlot(ends[0]), nextSlot(ends[1])]
    const fanout: [number, number] = [fan(ends[0]), fan(ends[1])]
    let firstClear: { route: NonNullable<ReturnType<typeof rounded>>; next: Lanes } | undefined
    let candidates = 0
    effort = 0
    supportChecks = 0
    supportLimit = WIRE_SUPPORT_CHECKS
    effortLimit = Math.max(SPENT_WIRE_EFFORT, WIRE_EFFORT - 20 * failedEffort)
    try {
    for (const raw of candidatePaths(ends, [from, to], doc, geo, cable, kind, solids, wireLanes, shift, fanout, slots, arms, partSolids, plateZ, reserved)) {
      const route = rounded(raw, cable.bend)
      if (!route) continue
      const { points } = route
      if (!followsFace(route, geo, solids[0]!, cable.radius)) continue
      if (points.some((p, i) => i && !clearSegment(points[i - 1]!, p, solids, i === 1 ? ends[0].partId : i === points.length - 1 ? ends[1].partId : undefined))) continue
      const next = { ...runs(points), ends, radius: cable.radius }
      const overlaps = reserved.some((prior) => sharesLane(next, prior))
      if (firstClear && overlaps) {
        if (++candidates >= 48) break
        continue
      }
      if (!supported(points, solids[0]!, plateZ, arms, partSolids, cable) || doublesBack(points, cable)) continue
      if (!firstClear) effortLimit = supportLimit = Infinity
      firstClear ??= { route, next }
      if (!overlaps) {
        firstClear = { route, next }
        break
      }
      candidates++
    }
    } catch (error) {
      if (error !== OUT_OF_EFFORT) throw error
    } finally {
      effortLimit = supportLimit = Infinity
    }
    if (!firstClear) {
      failedEffort += effort
      continue
    }
    const { route, next } = firstClear
    const lengthMm = next.total * 1000 + SERVICE_MM
    const arm = from.motor ? from.arm : to.motor ? to.arm : undefined
    routes.set(wire.id, { ...route, ...cable, ends, kind, lengthMm, ties: tiesOnArm(route.points, arm, doc, cable) })
    reserved.push(next)
  }
  return routes
}

export function wireRoutes(doc: AssemblyDocument, geo: FrameGeometry, components: ComponentIndex, assets: AssetBounds): ReadonlyMap<string, WireRoute> {
  return wireHarness(doc, geo, components, assets)
}
