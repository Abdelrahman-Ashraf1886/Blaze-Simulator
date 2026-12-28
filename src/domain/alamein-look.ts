import rows from './alamein-colliders.json'
import { TWIN_WORLDS } from './twin-worlds'

// Visual estimates only. Collision geometry remains the V8 export.
export const ALAMEIN_ESTIMATED = [
  'Colours, finishes, trim and rail profiles',
  'Glazing layout except for the five Engineering rows, including bay widths',
  'Coach shape, equipment and wheel positions, pedestrian appearance',
  'Fence weave and turf colours',
] as const

type Vec = [number, number, number]
export type Part = {
  shape: 'box' | 'column' | 'wheel' | 'net' | 'oval'
  role: 'body' | 'trim' | 'window' | 'wheel' | 'rail'
  size: Vec
  at: Vec
  color: string
}
export type Placement = { center: Vec; yaw: number; parts: Part[]; zone?: string }
const props = TWIN_WORLDS.alamein.props
type Prop = typeof props[number]
const sides = [-1, 1]
const glass = '#203b55'
const graphite = '#26313c'
const stone = '#eae7dd'
const steel = '#818996'

function part(size: Vec, at: Vec, color: string, role: Part['role'] = 'trim', shape: Part['shape'] = 'box'): Part {
  return { size, at, color, role, shape }
}

export function coach(size: Vec, centerZ: number): Part[] {
  const [length, width] = size
  const x = length / 2
  const y = width / 2
  const blue = '#236495'
  const parts = [part(size, [0, 0, 0], '#f4f6f5', 'body')]
  for (const side of sides) {
    const edge = side * (y + 0.006)
    parts.push(
      part([length, 0.01, 0.49], [0, edge, -1.2], blue),
      part([length, 0.01, 1.34], [0, edge, 0.52], graphite),
      part([length, 0.01, 0.08], [0, edge, -0.28], blue),
      part([0.012, width - 0.13, 1.59], [side * (x + 0.006), 0, 0.42], glass, 'window'),
      part([0.014, width, 0.3], [side * (x + 0.007), 0, -1.25], blue),
      part([0.014, 1.35, 0.24], [side * (x + 0.007), 0, -0.84], graphite),
    )
    for (let i = 0; i < 9; i++) {
      if (side < 0 && i === 8) continue
      parts.push(part([1.22, 0.01, 1.21], [(i - 4) * 1.31, side * (y + 0.017), 0.52], glass, 'window'))
    }
    for (const end of sides) {
      parts.push(part([0.018, 0.37, 0.2], [end * (x + 0.009), side * 0.94, -0.85], end > 0 ? '#ffecb8' : '#c34235'))
    }
    for (const axle of [-3.63, 3.45]) {
      const z = 0.53 - centerZ
      parts.push(
        part([1.06, 0.32, 1.06], [axle, side * (y - 0.142), z], '#161b20', 'wheel', 'wheel'),
        part([0.62, 0.01, 0.62], [axle, side * (y + 0.023), z], '#a8b3bc', 'wheel', 'wheel'),
      )
    }
  }
  parts.push(
    part([1.2, 0.012, 2.53], [5.19, -y - 0.017, -0.1], graphite),
    part([0.01, width - 0.13, 0.24], [x + 0.018, 0, 1.1], graphite),
    part([0.01, 0.055, 1.34], [x + 0.018, 0, 0.3], graphite),
  )
  for (const xDoor of [4.91, 5.47]) {
    parts.push(part([0.49, 0.005, 2.15], [xDoor, -y - 0.026, -0.03], '#436079', 'window'))
  }
  return parts
}

// Project neighbours into this wall's local frame. Conservative bounds also
// exclude bays that would graze a curved tower or a differently angled wing.
function neighbours(p: Prop) {
  const yaw = p.obstacle.yaw ?? 0
  const c = Math.cos(yaw)
  const s = Math.sin(yaw)
  const result = []
  for (const q of props) {
    if (q === p) continue
    const dx = q.center[0] - p.center[0]
    const dy = q.center[1] - p.center[1]
    const delta = (q.obstacle.yaw ?? 0) - yaw
    const a = Math.abs(Math.cos(delta))
    const b = Math.abs(Math.sin(delta))
    const [w, d, h] = q.size
    const x = dx * c + dy * s
    const y = dy * c - dx * s
    const rx = (a * w + b * d) / 2
    const ry = (b * w + a * d) / 2
    if (Math.abs(x) > rx + p.size[0] / 2 + 0.04 || Math.abs(y) > ry + p.size[1] / 2 + 0.04) continue
    result.push({ x, y, rx, ry, z: q.center[2] - p.center[2], rz: h / 2 })
  }
  return result
}

type Style = { wall: string; pane: string; bay: number; fraction: number; height: number; pitch: number }
const styles: Record<string, Style> = {
  B1: { wall: stone, pane: glass, bay: 3.6, fraction: 1, height: 3.3, pitch: 3.9 },
  A: { wall: '#eee3cd', pane: '#33616c', bay: 3.2, fraction: 0.65, height: 2.18, pitch: 4 },
  AI: { wall: '#abbcc5', pane: '#193d54', bay: 2.1, fraction: 0.91, height: 2.85, pitch: 4.2 },
  LOG: { wall: '#cecfc9', pane: '#364e65', bay: 3, fraction: 0.95, height: 1.7, pitch: 3.8 },
  M: { wall: '#f1dfba', pane: '#315953', bay: 3.3, fraction: 0.38, height: 5.6, pitch: 11 },
  G: { wall: '#d5c8b4', pane: '#405768', bay: 2, fraction: 0.9, height: 1.45, pitch: 4 },
  W: { wall: '#cfc5b6', pane: '#54606a', bay: 4, fraction: 0.58, height: 1.6, pitch: 3.2 },
  D: { wall: '#d4c1a4', pane: '#515961', bay: 3, fraction: 0.48, height: 1.45, pitch: 3.5 },
  H: { wall: '#b9b9b4', pane: '#465967', bay: 5, fraction: 0.83, height: 1.2, pitch: 5 },
  S: { wall: '#ded5c7', pane: '#586675', bay: 3.8, fraction: 0.47, height: 2, pitch: 3.7 },
}

// Face codes ±1 and ±2 correspond to the local X and Y normals.
const engineeringFaces: Record<string, number> = {
  'alm-B1-335': -2, 'alm-B1-337': -1, 'alm-B1-340': 1,
}
function facade(p: Prop, key: string, style: Style, parts: Part[]) {
  const eng = key === 'B1'
  const face = engineeringFaces[p.obstacle.name!]
  const h = p.size[2]
  if (eng ? !face : Math.min(...p.size) < 3.9) return
  const nearby = neighbours(p)
  const floors = eng ? 5 : Math.max(1, Math.floor((h + 0.25) / style.pitch))
  for (const normal of eng ? [face!] : [-1, 1, -2, 2]) {
    const alongX = Math.abs(normal) === 2
    const span = p.size[alongX ? 0 : 1]
    const edge = p.size[alongX ? 1 : 0] / 2
    const run = span * (eng ? 0.81 : 0.94)
    const bays = Math.max(1, Math.round(run / style.bay))
    const pitch = run / bays
    const width = pitch * style.fraction
    function panel(u: number, z: number, w: number, height: number, color: string, layer = 0, role: Part['role'] = 'trim') {
      const v = Math.sign(normal) * (edge + 0.0035 + layer * 0.007)
      parts.push(part(alongX ? [w, 0.006, height] : [0.006, w, height], alongX ? [u, v, z] : [v, u, z], color, role))
    }
    for (let i = 0; i < floors; i++) {
      const z = eng ? 6.8 + i * 3.9 - p.center[2] : ((i + 0.5) / floors - 0.5) * h
      for (let j = 0; j < bays; j++) {
        const u = (j + 0.5) * pitch - run / 2
        const blocked = nearby.some((q) =>
          Math.abs(q.z - z) <= q.rz + style.height / 2 + (key === 'M' ? 0.75 : 0.04) &&
          Math.abs((alongX ? q.y : q.x) - Math.sign(normal) * edge) <= (alongX ? q.ry : q.rx) + 0.04 &&
          Math.abs((alongX ? q.x : q.y) - u) <= (alongX ? q.rx : q.ry) + width / 2 + 0.04)
        if (blocked) continue
        panel(u, z, width, style.height, style.pane, 0, 'window')
        if (eng) {
          for (const offset of [-1, 0, 1]) panel(u + offset * width / 3, z, 0.075, 3.3, graphite, 1)
          panel(u, z + 0.96, width, 0.11, graphite, 2)
          panel(u - width / 2 + 0.09, z, 0.18, 3.88, steel, 2)
          panel(u, z - 1.68, width, 0.26, '#a9afb6', 3)
          for (let r = 0; r < 5; r++) panel(u, z - 1.43 + r * 0.18, width, 0.047, '#d6dce0', 3, 'rail')
        } else if (key === 'M') {
          for (let step = 1; step <= 4; step++) {
            panel(u, z + 3.57 - step * 0.17, width * (step / 5), 0.18, style.pane, 1)
          }
        } else if (key === 'A' || key === 'AI') {
          panel(u, z, 0.08, style.height, '#b1b9b6', 1)
          panel(u, z - style.height / 2, width + 0.12, 0.13, steel, 2)
        }
      }
    }
  }
}

function fence([w, d, h]: Vec): Part[] {
  const parts = [part([w, d, h], [0, 0, 0], '#2a564c', 'body', 'net')]
  const length = Math.max(w, d)
  const count = Math.ceil(length / 0.16)
  for (let i = 0; i <= count; i++) {
    const u = (length - 0.06) * (i / count - 0.5)
    const t = i % 20 === 0 || i === count ? 0.06 : 0.012
    parts.push(part([t, t, h], w > d ? [u, 0, 0] : [0, u, 0], '#244438'))
  }
  for (let i = 0; i <= 40; i++) {
    const t = i % 20 === 0 ? 0.05 : 0.012
    parts.push(part(w > d ? [w, t, t] : [t, d, t], [0, 0, (h - 0.05) * (i / 40 - 0.5)], '#385e50'))
  }
  return parts
}

function building(p: Prop, zone: string): Part[] {
  const { size, obstacle } = p
  const [w, d, h] = size
  const id = obstacle.name!
  const round = obstacle.type === 'cylinder'
  const shape = round ? 'column' : 'box'
  const key = zone.startsWith('Medical_') ? 'A' : zone.replace(/\d+$/, '')
  const style = styles[zone] ?? styles[key]
  if (zone === 'F' && h > 3) return fence(size)
  let color = style?.wall ?? '#b3ac9e'
  if (/^[NE]\d/.test(zone)) color = h < 0.6 ? '#aaa497' : '#928e86'
  if (zone === 'F') color = '#e4dfcf'
  if (zone === 'G' && h < 1) color = '#325164'
  if (zone === 'B1_Interior') color = round ? '#336887' : h < 1 ? '#c8c1b5' : '#e6dfcf'
  if (zone === 'Engineering_Exhibits') color = w > 1 ? '#c47637' : '#394658'
  if (zone === 'B1') {
    if (h < 1) color = '#bcbcb8'
    if (['alm-B1-344', 'alm-B1-329', 'alm-B1-334'].includes(id)) color = graphite
  }
  if (key === 'A' && Math.min(w, d) < 0.2 && h > 3) color = '#38606a'
  const parts = [part(size, [0, 0, 0], color, 'body', shape)]
  function band(z: number, height: number, finish: string) {
    if (round) parts.push(part([w + 0.024, d + 0.024, height], [0, 0, z], finish, 'trim', shape))
    // Side strips only, so distant trim cannot show through the roof.
    else for (const side of sides) {
      parts.push(
        part([w + 0.024, 0.012, height], [0, side * (d / 2 + 0.006), z], finish),
        part([0.012, d, height], [side * (w / 2 + 0.006), 0, z], finish),
      )
    }
  }
  if (zone === 'B1' && h > 2 && p.center[2] - h / 2 < 1) band(-h / 2 + 0.38, 0.76, steel)
  if (zone === 'G' && h < 1) band(0.19, 0.18, stone)
  if (zone === 'M') {
    if (round && h < 5) band(0, 2.7, '#38605b')
    if (h > 3) {
      band(h / 2 - 0.38, 0.25, '#ad844f')
      band(h / 2 - 0.9, 0.48, '#42645e')
    }
  }
  if (round && (key === 'A' || key === 'AI' || key === 'LOG') && h > 10) {
    for (let z = 3; z < h - 1; z += 4) band(z - h / 2, key === 'AI' ? 1.65 : 0.32, '#436172')
  }
  if (!round && style) facade(p, zone === 'B1' ? zone : key, style, parts)
  return parts
}

export function alameinLook(replaced: readonly string[] = []) {
  return props.flatMap((p, index) => {
    if (replaced.includes(p.obstacle.id)) return []
    const { id, zone, kind } = rows[index]!
    const parts = kind === 'vehicle' ? coach(p.size, p.center[2]) : building(p, zone)
    return [{ id, zone, kind, center: p.center, yaw: p.obstacle.yaw ?? 0, parts }]
  })
}

// Opposite end fences and the continuous sideline define the playing surface.
export function pitch(): Placement {
  const ends = props.filter(p => p.obstacle.name === 'alm-F-1193' || p.obstacle.name === 'alm-F-1195')
  const [a, b] = [ends[0]!, ends[1]!]
  const x = (a.center[0] + b.center[0]) / 2
  const y = (a.center[1] + b.center[1]) / 2
  const length = Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) - a.size[1]
  const parts = Array.from({ length: 10 }, (_, i) => part(
    [a.size[0] - 0.07, length / 10, 0.01], [0, (i - 4.5) * length / 10, 0], i % 2 ? '#578152' : '#527b50',
  ))
  return { center: [x, y, 0.005], yaw: a.obstacle.yaw!, parts }
}

/** Two steps of a person of 1.75 m, as stride_m in unreal-renderer/campus_v9/people/people.json. */
export const STRIDE_M = 1.4
/** Height of the hip above the middle of walkerParts, which is 1.8 m tall. */
export const HIP_Z = 0.02
const LEG = 0.9 + HIP_Z
const STANCE = 0.6

/**
 * Legs of walkerParts after a distance in its own metres: how far forward each one swings from the hip, how much longer it gets, and how far the
 * body sinks. A foot is on the ground for 60 % of the cycle and then goes back exactly as fast as the body goes forward.
 */
export function walkerStep(distanceM: number, startPhase = 0) {
  const stride = STRIDE_M * 1.8 / 1.75
  const cycle = distanceM / stride + startPhase
  const sink = 0.0175 * (1 - Math.cos(4 * Math.PI * (cycle - STANCE / 2)))
  const legs = sides.map((_, i) => {
    const p = (((cycle + i / 2) % 1) + 1) % 1
    const t = Math.max(0, (p - STANCE) / (1 - STANCE))
    const half = STANCE / 2 * stride
    const back = (1 - STANCE) * stride
    // In the air it comes forward again, without a jump in speed at either end.
    const ahead = p <= STANCE ? half - p * stride
      : -half * (2 * t ** 3 - 3 * t ** 2 + 1) + half * (3 * t ** 2 - 2 * t ** 3) - back * (2 * t ** 3 - 3 * t ** 2 + t)
    const height = LEG - sink - 0.07 * Math.sin(Math.PI * t) ** 2
    return { angle: Math.atan2(ahead, height), longer: Math.hypot(ahead, height) - LEG }
  })
  return { sink, legs }
}

export function walkerParts(shirt: string) {
  const skin = '#ae7553'
  const parts = [
    part([0.23, 0.35, 0.67], [0, 0, 0.31], shirt, 'body', 'oval'),
    part([0.22, 0.2, 0.29], [0, 0, 0.745], skin, 'body', 'oval'),
    part([0.23, 0.21, 0.14], [-0.012, 0, 0.83], '#332822', 'body', 'oval'),
    part([0.05, 0.05, 0.07], [0.1, 0, 0.74], skin, 'body', 'oval'),
  ]
  const legs = sides.map(s => {
    parts.push(
      part([0.09, 0.09, 0.52], [0, s * 0.19, 0.25], skin, 'body', 'oval'),
      part([0.11, 0.11, 0.3], [0, s * 0.18, 0.42], shirt, 'body', 'oval'),
    )
    return [
      part([0.15, 0.14, 0.98], [0, s * 0.077, -0.36], graphite, 'body', 'oval'),
      part([0.23, 0.13, 0.12], [0.03, s * 0.077, -0.84], '#252325', 'body', 'oval'),
    ]
  })
  return { torso: parts, legs }
}
