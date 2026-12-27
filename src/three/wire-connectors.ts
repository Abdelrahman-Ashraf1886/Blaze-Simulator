import { Matrix4, Vector3 } from 'three'
import type { PartShape } from '../../electron/ipc/contract'
import { portsOf, escChannels, type Port, type WiringPart } from '../domain/wiring'
import { catalogModelFor } from './catalog'
import type { FrameGeometry } from './frame-geometry'
import type { Vec3 } from './views'

export interface WireConnector {
  /** Socket mouth, pad contact, or cable gland, in part-local metres. */
  anchor: Vec3
  direction: Vec3
  kind: 'jst' | 'xt60' | 'pad' | 'gland'
  width: number
  height: number
  /** The selected GLB already supplies this socket or cable opening. */
  catalog?: boolean
  /** Adjacent electrical ports in one physical receptacle. */
  group?: string
  plugAnchor?: Vec3
  plugWidth?: number
  socketDepth?: number
}

const jst = (anchor: Vec3, direction: Vec3, width = 0.005): WireConnector => ({ anchor, direction, kind: 'jst', width, height: 0.0026 })
const xt60 = (anchor: Vec3, direction: Vec3, width: number, height: number, socketDepth: number): WireConnector => ({ anchor, direction, kind: 'xt60', width, height, socketDepth })
const pad = (anchor: Vec3, direction: Vec3, width: number): WireConnector => ({ anchor, direction, kind: 'pad', width, height: 0.00035 })

// Mouth centres from pixhawk6c.sculta, where the rear case roof is at z = +4.2 mm. Which port is behind each
// opening is from Holybro's port drawing (src/domain/boards/holybro-pixhawk-6c.json).
const PIXHAWK_TOP: Record<string, [x: number, y: number, width: number]> = {
  Power1: [-0.1, 13.2, 11.4], 'DSM RC': [-0.1, -1.3, 8.1],
  Power2: [-7.4, 13.2, 11.4], GPS2: [-7.4, -1.3, 11.3], CAN1: [-7.4, -14.5, 8.9],
  GPS1: [-14.9, 10.7, 16.3], CAN2: [-14.9, -14.5, 8.9],
  Telem1: [-22.2, 13.2, 11.4], Telem2: [-22.2, 0, 11.3], Telem3: [-22.2, -13.2, 11.4],
  'PPM/SBUS RC': [-29.5, 6.4, 10.2], I2C: [-29.5, -7, 8.8],
}
/** "I/O PWM OUT" (MAIN 1 to 8) and "FMU PWM OUT" (AUX 1 to 8): the opening's centre and output 1, across the case. */
const PIXHAWK_PWM = { main: { center: -10.7, first: -15.13 }, aux: { center: 10.7, first: 6.38 } } as const

function fcConnector(port: Port, ports: Port[], [l, w, h]: Vec3, pixhawk: boolean): WireConnector {
  const pwm = /^PWM(\d+)$/.exec(port.id)
  if (pixhawk) {
    const opening = PIXHAWK_TOP[port.id]
    if (opening) {
      const [x, y, width] = opening
      return { ...jst([x / 1000, y / 1000, 0.0042], [0, 0, 1], width / 1000), catalog: true, height: 0.0032 }
    }
    if (pwm) {
      const index = Number(pwm[1]) - 1
      const group = index < 8 ? 'main' : 'aux'
      const { center, first } = PIXHAWK_PWM[group]
      return { ...jst([-0.0368, (first + (index % 8) * 1.25) / 1000, 0.0042], [0, 0, 1], 0.0012), catalog: true, height: 0.0032, group, plugAnchor: [-0.0368, center / 1000, 0.0042], plugWidth: 0.0163 }
    }
    if (port.id === 'USB') return { ...jst([0.001, -w / 2, -0.0028], [0, -1, 0], 0.0094), catalog: true }
  }
  const order = ['GPS', 'TELEM', 'I2C', 'CAN', 'POWER']
  const rank = (id: string) => {
    const index = order.findIndex((name) => id.toUpperCase().startsWith(name))
    return index < 0 ? order.length : index
  }
  const base = ports.filter((p) => !/^PWM\d+$/.test(p.id)).sort((a, b) => rank(a.id) - rank(b.id) || (a.id < b.id ? -1 : Number(a.id !== b.id)))
  const outputs = ports.filter((p) => /^PWM\d+$/.test(p.id))
  const row = pwm ? outputs : base
  const pitch = w * 0.86 / row.length
  const sign = pwm ? 1 : -1
  return jst([sign * l / 2, (row.indexOf(port) - (row.length - 1) / 2) * pitch, -h * 0.1], [sign, 0, 0], Math.min(0.006, pitch * 0.92))
}

/** Connector layout used by the part meshes and the harness. Motor/ESC orientations come from their mounts. */
export function partConnectors(part: WiringPart, shape: PartShape, matrix: Matrix4, geo: FrameGeometry, armNumber?: number): Map<string, WireConnector> {
  const ports = portsOf(part)
  const connectors = new Map<string, WireConnector>()
  const catalog = catalogModelFor(part.component?.id, shape)?.name
  const inverse = matrix.clone().invert()
  const local = (direction: Vec3) => new Vector3(...direction).transformDirection(inverse)
  if (part.kind === 'motor' && shape.type === 'cylinder') {
    const arm = geo.armMounts.find((a) => a.number === armNumber)
    const inward = local(arm ? [-arm.armDirection[0], -arm.armDirection[1], 0] : [-1, 0, 0])
    inward.z = 0
    inward.normalize()
    // Aim the gland toward the arm side so the cable can turn down beside it.
    inward.applyAxisAngle(new Vector3(0, 0, 1), -Math.PI / 6)
    const r = catalog === 'mn3110' ? 0.01752 : shape.radius * 0.9
    const z = catalog === 'mn3110' ? -0.0135 : -shape.height * 0.45
    connectors.set('phases', { ...jst([inward.x * r, inward.y * r, z], inward.toArray(), 0.004), kind: 'gland' })
  }
  if (shape.type !== 'box') return connectors
  const [l, w, h] = shape.size
  const role = part.component?.category ?? part.kind
  const peripheral = part.component?.specs.role?.value
  const multi = role === 'esc' && escChannels(part) > 1
  const arm = geo.armMounts.find((a) => a.number === armNumber)
  const facing = arm ? local(arm.armDirection) : new Vector3(1, 0, 0)
  const alongX = Math.abs(facing.x) >= Math.abs(facing.y)
  const sign = Math.sign(alongX ? facing.x : facing.y) || 1
  const direction: Vec3 = alongX ? [sign, 0, 0] : [0, sign, 0]
  const opposite: Vec3 = [-direction[0], -direction[1], 0]
  const boardZ = -0.2 * h + 0.00035
  for (const port of ports) {
    let connector: WireConnector | undefined
    switch (role) {
      case 'battery':
        connector = xt60([-0.3 * l, -w / 2, -0.35 * h], [0, -1, 0], Math.min(w * 0.4, 0.016), Math.max(0.003, h * 0.12), Math.min(l * 0.14, 0.017))
        break
      case 'power-module':
        connector = port.id === 'sense'
          ? { ...jst([0, -w * 0.25, h / 2], [0, 0, 1]), socketDepth: w * 0.15 }
          : xt60([port.id === 'in' ? -l / 2 : l / 2, 0, 0], [port.id === 'in' ? -1 : 1, 0, 0], Math.min(w, 0.016), h, Math.min(l * 0.3, 0.016))
        break
      case 'esc':
        if (multi) {
          if (port.kind === 'phases') {
            const motor = geo.motors[Number(port.id.slice(3)) - 1]
            const aim = local(motor?.armDirection ?? [1, 1, 0])
            const sx = Math.sign(aim.x) || 1
            const sy = Math.sign(aim.y) || 1
            connector = pad([sx * (l / 2 - 0.001), sy * (w / 2 - 0.004), boardZ], [sx, 0, 0], 0.006)
          } else if (port.kind === 'power') {
            connector = pad([l / 2 - 0.001, 0, boardZ], [1, 0, 0], 0.006)
          } else {
            connector = { ...jst([(Number(port.id.slice(3)) - 2.5) * 0.0023, -w / 2, boardZ], [0, -1, 0], 0.0021), group: 'signals', plugAnchor: [0, -w / 2, boardZ], plugWidth: 0.0092 }
          }
        } else {
          const side = port.kind === 'phases' ? sign : -sign
          const span = (alongX ? l : w) / 2 - (port.kind === 'signal' ? 0 : 0.001)
          const shift = port.kind === 'phases' ? 0 : port.kind === 'signal' ? -0.0038 : 0.0038
          const z = port.kind === 'signal' ? boardZ - 0.001 : boardZ
          const anchor: Vec3 = alongX ? [side * span, shift, z] : [shift, side * span, z]
          connector = port.kind === 'signal' ? jst(anchor, opposite, 0.004) : pad(anchor, port.kind === 'phases' ? direction : opposite, 0.006)
        }
        break
      case 'flight-controller':
        connector = fcConnector(port, ports, shape.size, catalog === 'pixhawk6c')
        break
      case 'peripheral':
        if (peripheral === 'gps') {
          // The M10/M9N bottom slot spans the lower cone. Use its flat inner lip.
          connector = { ...jst([-0.006, 0, -h / 2 + (catalog === 'm10gps' ? 0.0014 : 0)], [0, 0, -1], 0.0032), catalog: catalog === 'm10gps' }
        } else {
          connector = peripheral === 'telemetry-radio' ? jst([-l / 2, -w * 0.2, 0], [-1, 0, 0]) : jst([l / 2, 0, 0], [1, 0, 0])
        }
        break
    }
    if (connector) connectors.set(port.id, connector)
  }
  return connectors
}

/** Right-handed frame for plugs, sockets and flat pad rows. Local Z is the plug axis. */
export function connectorBasis(direction: Vector3): Matrix4 {
  const width = new Vector3().crossVectors(new Vector3(0, 0, 1), direction)
  if (width.lengthSq() < 1e-10) width.set(0, 1, 0)
  width.normalize()
  return new Matrix4().makeBasis(width, new Vector3().crossVectors(direction, width).normalize(), direction)
}

/** Dimensions shared by the socket opening and the seated cable termination. */
export function connectorFinish(socket: WireConnector) {
  const { kind, width, height, plugWidth } = socket
  if (kind === 'gland') return { kind: 'gland' } as const
  if (kind === 'pad') return { kind: 'fillet', pitch: 0.0015 } as const
  const power = kind === 'xt60'
  const wall = power || plugWidth ? 0.0009 : socket.catalog ? 0.00095 : 0.00036
  const w = plugWidth ?? width
  return {
    kind: 'plug',
    depth: power ? 0.006 : 0.003,
    seat: 0.001,
    wall,
    width: w,
    height,
    neckWidth: Math.max(0.0006, w - 2 * wall - 0.0001),
    neckHeight: Math.max(0.0006, height - 2 * (socket.catalog && !plugWidth ? 0.00036 : wall) - 0.0001),
  } as const
}
