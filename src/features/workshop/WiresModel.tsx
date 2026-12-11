import { memo, useEffect, useMemo } from 'react'
import { BoxGeometry, Curve, SphereGeometry, TubeGeometry, Vector3, type BufferGeometry } from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { AssemblyDocument } from '../../../electron/ipc/contract'
import type { FrameGeometry } from '../../three/frame-geometry'
import type { Vec3 } from '../../three/views'
import { wireColor } from '../electrical/wire-colors'
import type { AssetBounds } from './assembly-ops'
import type { ComponentIndex } from './links'
import { wireHarness, type HarnessEnd, type HarnessRoute } from './wire-routes'
import { connectorBasis, connectorFinish } from '../../three/wire-connectors'

const ignoreRaycast = () => {}

/** TubeGeometry places one ring at each waypoint, preserving the straight runs. */
class Polyline extends Curve<Vector3> {
  private vertices: Vector3[]
  private tangents: Vector3[]

  constructor(points: Vec3[]) {
    super()
    this.vertices = points.map((p) => new Vector3(...p))
    const directions = this.vertices.slice(1).map((p, i) => p.clone().sub(this.vertices[i]!).normalize())
    this.tangents = this.vertices.map((_, i) => {
      const previous = directions[i - 1] ?? directions[i]!
      const next = directions[i] ?? previous
      const tangent = previous.clone().add(next).normalize()
      return tangent.lengthSq() ? tangent : next
    })
  }

  getPoint(t: number, target = new Vector3()) {
    const position = t * (this.vertices.length - 1)
    const i = Math.min(Math.floor(position), this.vertices.length - 2)
    return target.lerpVectors(this.vertices[i]!, this.vertices[i + 1]!, position - i)
  }

  getPointAt(t: number, target?: Vector3) {
    return this.getPoint(t, target)
  }

  getTangentAt(t: number, target = new Vector3()) {
    return target.copy(this.tangents[Math.round(t * (this.vertices.length - 1))]!)
  }
}

const BLACK = '#202124'
const SOLDER = '#9da1a4'
const UP = new Vector3(0, 0, 1)

function ribbon(route: HarnessRoute): Vec3[][] {
  const { points, radius, conductors, ends } = route
  if (conductors === 1) return [points]
  const vertices = points.map((point) => new Vector3(...point))
  const axis = new Vector3()
  const side = new Vector3()
  const previous = new Vector3().setFromMatrixColumn(connectorBasis(new Vector3(...ends[0].direction)), 0)
  const frames = vertices.map((v, i) => {
    axis.subVectors(vertices[i + 1] ?? v, vertices[i - 1] ?? v).normalize()
    side.crossVectors(UP, axis)
    if (side.lengthSq() < 1e-8) return previous.clone()
    side.normalize()
    if (side.dot(previous) < 0) side.negate()
    return previous.copy(side).clone()
  })
  return Array.from({ length: conductors }, (_, n) => vertices.map((p, i) => {
    const end = i === 0 ? ends[0] : i === vertices.length - 1 ? ends[1] : undefined
    const finish = end && connectorFinish(end)
    const pitch = finish?.kind === 'fillet' ? finish.pitch : 2 * radius
    return p.clone().addScaledVector(frames[i]!, (n - (conductors - 1) / 2) * pitch).toArray()
  }))
}

function termination(end: HarnessEnd, leads: Vec3[], radius: number, batch: (color: string, geometry: BufferGeometry) => void) {
  const { anchor, direction, kind } = end
  const finish = connectorFinish(end)
  const frame = connectorBasis(new Vector3(...direction)).setPosition(...anchor)
  if (finish.kind === 'gland') return
  if (finish.kind === 'fillet') {
    const normal = new Vector3().setFromMatrixColumn(frame, 1)
    for (const point of leads) {
      const contact = new Vector3(...point).addScaledVector(normal, radius * 0.25)
      batch(SOLDER, new SphereGeometry(Math.max(radius, 0.00052), 8, 6).scale(1, 0.65, 1.5).applyMatrix4(frame.clone().setPosition(contact)).toNonIndexed())
    }
    return
  }
  const { width, height, depth, seat, neckWidth, neckHeight } = finish
  const color = kind === 'xt60' ? '#eab42f' : '#ede9df'
  const box = (color: string, w: number, h: number, l: number, z: number) =>
    batch(color, new BoxGeometry(w, h, l).translate(0, 0, z).applyMatrix4(frame).toNonIndexed())
  if (end.plugAnchor) frame.setPosition(...end.plugAnchor)
  if (end.fallback) box('#b5b4af', width * 1.12, height * 1.12, 0.0012, 0)
  const shoulder = 0.0008
  box(color, neckWidth, neckHeight, seat + shoulder, (shoulder - seat) / 2)
  box(color, width * 0.93, height * 0.93, depth - shoulder, (depth + shoulder) / 2)
}

function bands(route: HarnessRoute, batch: (color: string, geometry: BufferGeometry) => void) {
  for (const { point, direction, width, thickness } of route.ties) {
    const frame = connectorBasis(new Vector3(...direction)).setPosition(...point)
    const strap = 0.00055
    const span = 0.0023
    const bar = (w: number, h: number, x: number, y: number) => batch(BLACK, new BoxGeometry(w, h, span).translate(x, y, 0).applyMatrix4(frame).toNonIndexed())
    for (const sign of [-1, 1]) {
      bar(width + strap, strap, 0, sign * thickness / 2)
      bar(strap, thickness, sign * width / 2, 0)
    }
    bar(0.003, 0.0014, width / 2 - 0.002, -thickness / 2 - 0.0004)
  }
}

export const WiresModel = memo(function WiresModel({ doc, geo, components, assets, visible }: {
  doc: AssemblyDocument
  geo: FrameGeometry
  components: ComponentIndex
  assets: AssetBounds
  visible: boolean
}) {
  const batches = useMemo(() => {
    const routes = wireHarness(doc, geo, components, assets)
    const byColor = new Map<string, BufferGeometry[]>()
    const batch = (color: string, geometry: BufferGeometry) => {
      const group = byColor.get(color)
      if (group) group.push(geometry)
      else byColor.set(color, [geometry])
    }
    const plugs = new Set<string>()
    for (const wire of doc.wires ?? []) {
      const route = routes.get(wire.id)
      if (!route) continue
      const leads = ribbon(route)
      leads.forEach((points, i) => {
        const color = route.kind === 'power' ? i ? BLACK : '#cc262c'
          : wire.color ? wireColor(wire.color) : route.kind === 'phases' ? BLACK : '#676b70'
        const tube = new TubeGeometry(new Polyline(points), points.length - 1, route.radius, 8)
        batch(color, tube.toNonIndexed())
        tube.dispose()
      })
      for (const [i, end] of route.ends.entries()) {
        const key = end.partId + '/' + (end.group ?? end.port)
        const plug = connectorFinish(end).kind === 'plug'
        if (plug && plugs.has(key)) continue
        termination(end, leads.map((points) => i === 0 ? points[0]! : points.at(-1)!), route.radius, batch)
        if (plug) plugs.add(key)
      }
      bands(route, batch)
    }
    return [...byColor].map(([color, tubes]) => {
      const geometry = mergeGeometries(tubes)!
      tubes.forEach((tube) => tube.dispose())
      return { color, geometry }
    })
  }, [doc, geo, components, assets])
  useEffect(() => () => batches.forEach(({ geometry }) => geometry.dispose()), [batches])

  return <group name="Wires" visible={visible}>
    {batches.map(({ color, geometry }) => (
      <mesh key={color} geometry={geometry} raycast={ignoreRaycast}>
        <meshStandardMaterial color={color} roughness={0.8} />
      </mesh>
    ))}
  </group>
})
