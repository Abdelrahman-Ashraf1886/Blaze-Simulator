import type { AircraftIdentity } from '../../domain/aircraft-identity'
import { byCanonicalContent, canonical } from '../../domain/canonical-json'
import { COMPONENT_FIELDS } from '../../../electron/ipc/component-fields'
import type { TraceGap } from '../../domain/measured-log'

const facts = {
  frameDesign: 'Frame', massKg: 'Mass', cgM: 'Centre of gravity', inertiaKgM2: 'Inertia',
  motors: 'Motor or propeller setup', board: 'Flight board', battery: 'Battery',
  parts: 'Fitted parts', firmware: 'Firmware', calibration: 'Calibration',
} as const

const fittedPartGroup: Record<string, 'battery' | 'board' | 'motors'> = {
  battery: 'battery', 'flight-controller': 'board', motor: 'motors', propeller: 'motors',
}

export function aircraftDifferences(current: AircraftIdentity, previous: AircraftIdentity): string[] {
  const partsIn = (aircraft: AircraftIdentity, group: string) =>
    byCanonicalContent((aircraft.parts ?? []).filter(({ kind }) => (fittedPartGroup[kind] ?? 'parts') === group))
  return (Object.keys(facts) as (keyof typeof facts)[])
    .filter((key) => (key !== 'parts' && canonical(current[key]) !== canonical(previous[key])) ||
      canonical(partsIn(current, key)) !== canonical(partsIn(previous, key)))
    .map((key) => `${facts[key]} changed`)
}

function unknownPaths(value: unknown, path: string[] = []): string[] {
  if (!value || typeof value !== 'object') return []
  if ('known' in value && value.known === false) return [path.join(' ')]
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => unknownPaths(entry, value.length === 1 ? path : [...path, String(index + 1)]))
  }
  const fields = 'category' in value && typeof value.category === 'string'
    ? COMPONENT_FIELDS[value.category as keyof typeof COMPONENT_FIELDS] : undefined
  return Object.entries(value).flatMap(([key, child]) => {
    if (key === 'specs') {
      return Object.entries(child as object).flatMap(([spec, fact]) =>
        unknownPaths(fact, [...path, (fields?.find((field) => field.key === spec)?.label ?? plainWords(spec)).toLowerCase()]))
    }
    const label = { massKg: 'mass', positionM: 'position', cgM: 'centre of gravity' }[key] ?? plainWords(key).toLowerCase()
    return unknownPaths(child, [...path, label])
  })
}

export function aircraftUnknowns(aircraft: AircraftIdentity): string[] {
  return (Object.keys(facts) as (keyof typeof facts)[]).flatMap((key) =>
    [...new Set(unknownPaths(aircraft[key]))].map((path) => path ? `${facts[key]}: ${path}` : facts[key]))
}

export function plainWords(value: string): string {
  const words = value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export const displayUnit = (unit: string) => unit === '1' ? '' : unit

export function axisTicks(from: number, to: number, count = 4): { value: number; label: string }[] {
  const target = to / count - from / count
  if (!(target > 0) || !Number.isFinite(target)) return []
  const power = Math.max(-323, Math.floor(Math.log10(target)))
  const scale = 10 ** power
  const factor = [1, 2, 5, 10].find((n) => n * scale >= target)!
  const step = factor * scale
  const first = Math.ceil(from / step)
  const scientific = Math.max(Math.abs(from), Math.abs(to)) >= 1e6 || step < 0.001
  const exponent = factor === 10 ? power + 1 : power
  const digits = Math.max(0, -exponent)
  const ticks: { value: number; label: string }[] = []
  for (let index = 0; index < 6; index++) {
    const multiple = first + index
    const value = Number((multiple * step).toPrecision(16)) || 0
    if (value < from || value > to || value === ticks.at(-1)?.value) continue
    const precision = Math.max(0, Math.floor(Math.log10(Math.abs(value))) - exponent)
    const label = value === 0 ? '0' : scientific ? value.toExponential(Math.min(15, precision)).replace('e+', 'e')
      : value.toFixed(Math.min(20, digits))
    ticks.push({ value, label })
  }
  return ticks
}

export function graphSegments<T extends { timeS: number; segment: number }>(points: readonly T[], gaps: readonly TraceGap[]): T[][] {
  const series: T[][] = []
  let previous: T | undefined
  for (const point of points) {
    const overlaps = (gap: TraceGap) => (gap.segment === undefined || gap.segment === point.segment) &&
      (gap.fromS === gap.toS ? previous!.timeS < gap.toS && gap.toS <= point.timeS
        : previous!.timeS < gap.toS && gap.fromS < point.timeS)
    if (!previous || point.segment !== previous.segment || point.timeS < previous.timeS || gaps.some(overlaps)) series.push([])
    series.at(-1)!.push(point)
    previous = point
  }
  return series
}

export const seconds = (n: number) => `${Number(n.toFixed(3))} s`

const reasons: Record<string, string> = {
  'Invalid PX4 flag: xy_valid': 'Position not valid according to the autopilot',
  'Invalid PX4 flag: z_valid': 'Height not valid according to the autopilot',
  'Invalid PX4 flag: v_xy_valid': 'Horizontal speed not valid according to the autopilot',
  'Invalid PX4 flag: v_z_valid': 'Vertical speed not valid according to the autopilot',
  'Invalid PX4 flag: heading_good_for_control': 'Heading not valid for flight control',
  'Invalid PX4 flag: vel_ned_valid': 'GPS velocity not valid',
  'Invalid PX4 flag: connected': 'Battery disconnected',
  'PX4 GPS has no 3D fix': 'No 3D GPS fix',
  'PX4 current unavailable': 'Battery current unavailable',
  'PX4 charge unavailable': 'Battery charge used unavailable',
  'PX4 logger dropout': 'Missing samples',
  'Sample interval exceeds three median periods': 'Missing samples',
  'Empty CSV cell': 'Missing sample',
  'Non-finite value': 'Missing samples',
  'Simulation bracket exceeds one sample period': 'Missing simulated samples',
  'Outside simulation time range': 'The simulated run does not cover this time',
  'Dropout before the first timestamped sample': 'Missing samples at the start of the log',
}

export function displayReason(reason: string): string {
  const prefix = /^(Measured|Simulation): (.*)$/.exec(reason)
  if (prefix) return `${prefix[1] === 'Measured' ? 'Flight log' : 'Simulated run'}: ${displayReason(prefix[2]!)}`
  if (/^\w+\.\w+_reset_counter /.test(reason)) return 'Autopilot corrected its estimate'
  if (/^Truncated/.test(reason)) return reason.replace(/^Truncated/, 'Incomplete')
  const skipped = /^Skipped ULog message type (.+) at byte (\d+)$/.exec(reason)
  if (skipped) return `Unrecognized log message (${skipped[1]}) at byte ${skipped[2]}`
  return reasons[reason] ?? reason
}
