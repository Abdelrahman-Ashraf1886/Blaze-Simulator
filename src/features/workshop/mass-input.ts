/**
 * The assembly as the mass calculation (src/domain/mass.ts) sees it: every body
 * placed in body coordinates, and the thrust points of the motor mounts.
 *
 * Frame: its entered mass spread evenly over the drawn 2D outlines of the centre
 * plate and each arm outside the plate (chamfers, lightening holes, slots and
 * motor pads included, extruded to armThickness; see src/three/frame-mass.ts).
 * With `plateThickness` the frame is a sandwich: a top and a bottom plate (each
 * extruded to plateThickness) and whole arms from their clamp root, with the mass
 * spread by volume (section area × its thickness). Collision shapes and positions
 * still come from `frameBoxes`; each body carries the outline's inertia and centroid
 * offset as an override, falling back to plain boxes when the outline has no valid
 * straight arm. Screws are ignored (labelled in the UI).
 */
import { Matrix4, Quaternion, Vector3 } from 'three'
import type { AssemblyDocument, AssemblyPart, PartShape } from '../../../electron/ipc/contract'
import {
  hoverBalance,
  massProperties,
  type BodyInput,
  type CollisionShape,
  type HoverBalance,
  type MassProperties,
  type MotorInput,
  type Quat,
  type Vec3,
} from '../../domain/mass'
import { dimensionOf, isUnit, toSI } from '../../domain/units'
import { portsOf } from '../../domain/wiring'
import type { FrameGeometry } from '../../three/frame-geometry'
import { frameSections } from '../../three/frame-mass'
import { clampRoot } from '../../three/frame-shapes'
import { placeModel, placePoint } from '../../three/model-units'
import { mountFrames, shapeExtent, worldMatrix, type AssetBounds } from './assembly-ops'
import { effectiveMass, effectiveShape, effectiveSpinInertia, linkedComponent, type ComponentIndex } from './links'
import { wireHarness, type HarnessRoute } from './wire-routes'
import { wiringParts } from './wiring-input'

export const FRAME_BODY_ID = 'frame'

/** Display name of a frame body from its id (plates and arms); other ids come back unchanged. */
export function frameBodyName(id: string): string {
  if (id === `${FRAME_BODY_ID}:plate`) return 'Frame plate'
  if (id === `${FRAME_BODY_ID}:plate-top`) return 'Frame top plate'
  if (id === `${FRAME_BODY_ID}:plate-bottom`) return 'Frame bottom plate'
  if (id.startsWith(`${FRAME_BODY_ID}:arm-`)) return `Frame arm ${id.split('-').pop()}`
  return id
}

/**
 * The frame as boxes of uniform density: id suffix, centre, size, rotation about Z.
 * With a plate thickness: a top and a bottom plate clamping arms that start at their clamp root.
 */
export function frameBoxes(geo: FrameGeometry, plateSize: number, armWidth: number, t: number, plateThickness = 0) {
  if (plateThickness > 0) {
    const tp = plateThickness
    const root = clampRoot(plateSize, armWidth, geo.arms.length)
    const sandwich: { id: string; center: Vec3; size: Vec3; angle: number }[] = [
      { id: `${FRAME_BODY_ID}:plate-top`, center: [0, 0, t + tp / 2], size: [plateSize, plateSize, tp], angle: 0 },
      { id: `${FRAME_BODY_ID}:plate-bottom`, center: [0, 0, -tp / 2], size: [plateSize, plateSize, tp], angle: 0 },
    ]
    geo.arms.forEach((arm, i) => {
      const dir = geo.motors[i]!.armDirection
      const length = arm.length - root
      if (length <= 0) return
      const mid = root + length / 2
      sandwich.push({ id: `${FRAME_BODY_ID}:arm-${i + 1}`, center: [dir[0] * mid, dir[1] * mid, t / 2], size: [length, armWidth, t], angle: arm.angle })
    })
    return sandwich
  }
  const boxes: { id: string; center: Vec3; size: Vec3; angle: number }[] = [
    { id: `${FRAME_BODY_ID}:plate`, center: [0, 0, t / 2], size: [plateSize, plateSize, t], angle: 0 },
  ]
  geo.arms.forEach((arm, i) => {
    const dir = geo.motors[i]!.armDirection
    // Where the arm's centre line leaves the square plate.
    const exit = plateSize / 2 / Math.max(Math.abs(dir[0]), Math.abs(dir[1]), 1e-12)
    const length = arm.length - exit
    if (length <= 0) return
    const mid = exit + length / 2
    boxes.push({ id: `${FRAME_BODY_ID}:arm-${i + 1}`, center: [dir[0] * mid, dir[1] * mid, t / 2], size: [length, armWidth, t], angle: arm.angle })
  })
  return boxes
}

const quatZ = (angle: number): Quat => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)]

/**
 * The shape a part collides as: its box or cylinder envelope, or for an imported model the
 * convex hull computed at import (electron/main/assets/hull.ts), mapped with the part's
 * units and up axis like the drawn model. A model without a usable hull collides as its
 * bounding box, which contains it.
 */
export function collisionShape(shape: PartShape, assets: AssetBounds): CollisionShape {
  if (shape.type !== 'model') return massShape(shape, assets)
  const asset = assets[shape.assetId]
  const points = asset?.hull?.points
  if (asset && points && points.length >= 4) {
    const placement = placeModel(asset.bounds, shape.units, shape.upAxis)
    return { type: 'hull', points: points.map((p) => placePoint(p, placement) as Vec3) }
  }
  return massShape(shape, assets)
}

/**
 * The shape the mass model takes for a part's derived inertia: the envelope, or a model's
 * bounding box as a uniform solid (a labelled approximation; see mass.ts).
 */
export function massShape(shape: PartShape, assets: AssetBounds): CollisionShape {
  if (shape.type === 'box') return { type: 'box', halfExtents: shape.size.map((v) => v / 2) as Vec3 }
  if (shape.type === 'cylinder') return { type: 'cylinder', radius: shape.radius, halfHeight: shape.height / 2 }
  const extent = shapeExtent(shape, assets) ?? [0, 0, 0]
  return { type: 'box', halfExtents: extent.map((v) => v / 2) as Vec3 }
}

function pose(m: Matrix4): { position: Vec3; quaternion: Quat } {
  const p = new Vector3()
  const q = new Quaternion()
  m.decompose(p, q, new Vector3())
  q.normalize()
  return { position: [p.x, p.y, p.z], quaternion: [q.x, q.y, q.z, q.w] }
}

function motorLeadRoutes(doc: AssemblyDocument, geo: FrameGeometry, components: ComponentIndex, assets: AssetBounds) {
  const escPorts = new Map(wiringParts(doc, geo, components).filter((p) => p.kind === 'esc')
    .map((p) => [p.id, new Set(portsOf(p).filter((port) => port.kind === 'phases').map((port) => port.id))]))
  const routes = new Map<string, HarnessRoute>()
  for (const route of wireHarness(doc, geo, components, assets).values()) {
    const [a, b] = route.ends
    const [motor, esc] = a.port === 'phases' ? [a, b] : [b, a]
    if (motor.port === 'phases' && escPorts.get(esc.partId)?.has(esc.port) && !routes.has(motor.partId)) routes.set(motor.partId, route)
  }
  return routes
}

function leadBodies(motor: AssemblyPart, massKg: number, route: HarnessRoute): BodyInput[] {
  const segments = route.points.slice(1).map((point, i) => {
    const start = new Vector3(...route.points[i]!)
    const direction = new Vector3(...point).sub(start)
    return { start, direction, length: direction.length() }
  })
  const total = segments.reduce((sum, segment) => sum + segment.length, 0)
  const axis = new Vector3(0, 0, 1)
  return segments.flatMap(({ start, direction, length }, i) => length > 0 ? [{
    id: `${motor.id}:lead:${i}`,
    name: `${motor.name} lead`,
    massKg: massKg * length / total,
    model: 'solid',
    massOnlyFor: motor.id,
    shape: { type: 'cylinder', radius: route.radius, halfHeight: length / 2 },
    position: start.addScaledVector(direction, 0.5).toArray(),
    quaternion: new Quaternion().setFromUnitVectors(axis, direction.divideScalar(length)).toArray(),
  }] : [])
}

export function massBodies(
  doc: AssemblyDocument,
  geo: FrameGeometry,
  components: ComponentIndex,
  assets: AssetBounds = {},
): BodyInput[] {
  const { plateSize, armWidth, armThickness: t } = doc.frame
  const tp = doc.frame.plateThickness ?? 0
  const boxes = frameBoxes(geo, plateSize, armWidth, t, tp)
  const frameMass = doc.frameMass?.valueKg ?? null
  const bodies: BodyInput[] = []
  if (frameMass === null) {
    bodies.push({ id: FRAME_BODY_ID, name: 'Frame', massKg: null, model: 'solid', shape: { type: 'box', halfExtents: [0, 0, 0] }, position: [0, 0, 0], quaternion: [0, 0, 0, 1] })
  } else {
    const plates = tp > 0 ? 2 : 1
    const sections = boxes.length === geo.arms.length + plates ? frameSections(geo, doc.frame) : null
    if (sections) {
      const list = tp > 0 ? [sections.plate, sections.plate, ...sections.arms] : [sections.plate, ...sections.arms]
      // Thickness of each body; a flat frame weighs by area only.
      const thick = (i: number) => (i < plates ? (tp > 0 ? tp : t) : t)
      const weight = (sec: { area: number }, i: number) => (tp > 0 ? sec.area * thick(i) : sec.area)
      const totalWeight = list.reduce((s, sec, i) => s + weight(sec, i), 0)
      boxes.forEach((b, i) => {
        const sec = list[i]!
        const h = thick(i)
        const m = (frameMass * weight(sec, i)) / totalWeight
        const dist = i < plates ? 0 : Math.hypot(b.center[0], b.center[1])
        bodies.push({
          id: b.id,
          name: frameBodyName(b.id),
          massKg: m,
          model: 'solid',
          shape: { type: 'box', halfExtents: b.size.map((v) => v / 2) as Vec3 },
          position: b.center,
          quaternion: quatZ(b.angle),
          override: {
            inertia: [m * (sec.yy + (h * h) / 12), m * (sec.xx + (h * h) / 12), m * (sec.xx + sec.yy), -m * sec.xy, 0, 0],
            comOffset: [sec.cx - dist, sec.cy, 0],
          },
        })
      })
    } else {
      const volume = boxes.reduce((s, b) => s + b.size[0] * b.size[1] * b.size[2], 0)
      for (const b of boxes) {
        bodies.push({
          id: b.id,
          name: frameBodyName(b.id),
          massKg: (frameMass * b.size[0] * b.size[1] * b.size[2]) / volume,
          model: 'solid',
          shape: { type: 'box', halfExtents: b.size.map((v) => v / 2) as Vec3 },
          position: b.center,
          quaternion: quatZ(b.angle),
        })
      }
    }
  }
  let routes: ReturnType<typeof motorLeadRoutes> | undefined
  for (const p of doc.parts) {
    const placed = pose(worldMatrix(doc, geo, p.id))
    const massKg = effectiveMass(p, components)?.valueKg ?? null
    const spec = p.kind === 'motor' ? p.overrides?.leadMass ?? linkedComponent(p, components)?.specs.leadMass : undefined
    const leadKg = typeof spec?.value === 'number' && 'unit' in spec && typeof spec.unit === 'string' && isUnit(spec.unit) && dimensionOf(spec.unit) === 'mass'
      ? toSI(spec.value, spec.unit) : 0
    const route = massKg !== null && leadKg > 0 && leadKg < massKg && doc.wires?.length
      ? (routes ??= motorLeadRoutes(doc, geo, components, assets)).get(p.id) : undefined
    const leads = route ? leadBodies(p, leadKg, route) : []
    bodies.push({
      id: p.id,
      name: p.name,
      massKg: leads.length && massKg !== null ? massKg - leadKg : massKg,
      model: p.kind === 'propeller' ? 'propeller' : 'solid',
      shape: collisionShape(effectiveShape(p, components), assets),
      inertiaShape: massShape(effectiveShape(p, components), assets),
      spinInertia: effectiveSpinInertia(p, components),
      ...placed,
      override: p.inertia ? { inertia: p.inertia.inertia, comOffset: p.inertia.comOffset } : null,
    }, ...leads)
  }
  return bodies
}

/**
 * One thrust point per motor mount. With a motor on the mount, thrust acts at the
 * prop hub (the prop's centre) or, without a prop, at the top of the motor; with an
 * empty mount, at the mount surface. The axis is the mount's +Z (tilt included).
 */
export function motorInputs(
  doc: AssemblyDocument,
  geo: FrameGeometry,
  components: ComponentIndex,
  assets: AssetBounds = {},
): MotorInput[] {
  const frames = mountFrames(geo)
  return geo.motors.map((mount) => {
    const frame = frames.get(mount.id)!
    const axis = new Vector3(0, 0, 1).applyQuaternion(frame.quaternion)
    const motor = doc.parts.find((p) => p.kind === 'motor' && p.parentId === null && p.mountId === mount.id)
    const prop = motor && doc.parts.find((p) => p.kind === 'propeller' && p.parentId === motor.id)
    let position: Vec3 = [...mount.position]
    if (prop) position = pose(worldMatrix(doc, geo, prop.id)).position
    else if (motor) {
      const h = (shapeExtent(effectiveShape(motor, components), assets)?.[2] ?? 0) / 2
      const top = new Vector3(0, 0, h).applyMatrix4(worldMatrix(doc, geo, motor.id))
      position = [top.x, top.y, top.z]
    }
    return {
      partId: motor?.id ?? mount.id,
      name: `Motor ${mount.number}`,
      position,
      thrustAxis: [axis.x, axis.y, axis.z],
      spin: mount.spin,
    }
  })
}

export interface MassState {
  mp: MassProperties
  motors: MotorInput[]
  /** null until the CoM is known. */
  hover: HoverBalance | null
}

/** Mass properties of a document (pure; also used by the checks). */
export function massState(
  doc: AssemblyDocument,
  geo: FrameGeometry,
  components: ComponentIndex,
  assets: AssetBounds = {},
): MassState {
  const mp = massProperties(massBodies(doc, geo, components, assets))
  const motors = motorInputs(doc, geo, components, assets)
  const hover = mp.com ? hoverBalance(motors, mp.com, mp.totalMassKg) : null
  return { mp, motors, hover }
}

