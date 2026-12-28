import { medianPeriod, type TraceChannel, type TraceGap, type TraceSample } from './measured-log'

export interface ComparisonPoint {
  timeS: number
  measured: number
  simulated: number
}
type ComparedSeries = { series: ComparisonPoint[][]; excluded: TraceGap[] }
export type TraceComparison = ComparedSeries & (
  | { status: 'nothing-to-compare'; comparedSamples: 0 }
  | { status: 'compared'; bias: number; rmse: number; peakError: number; usableDurationS: number; comparedSamples: number }
)

export class TraceComparisonError extends Error {}

const wrap = (value: number) => Math.atan2(Math.sin(value), Math.cos(value))
const lowerBound = <T>(entries: readonly T[], target: number, key: (entry: T) => number) => {
  let lo = 0, hi = entries.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (key(entries[mid]!) < target) lo = mid + 1
    else hi = mid
  }
  return lo
}

function intervalLookup<T>(entries: readonly T[], start: (entry: T) => number, end: (entry: T) => number) {
  const sorted = [...entries].sort((a, b) => start(a) - start(b))
  let limit = -Infinity
  const ends = sorted.map((entry) => limit = Math.max(limit, end(entry)))
  return function* overlaps(from: number, to: number): Generator<T> {
    for (let i = lowerBound(ends, from, (n) => n); i < sorted.length && start(sorted[i]!) <= to; i++) {
      const item = sorted[i]!
      if (end(item) >= from) yield item
    }
  }
}

function breaks(channel: TraceChannel) {
  const gaps = intervalLookup(channel.gaps, (gap) => gap.fromS, (gap) => gap.toS)
  const resets = intervalLookup(channel.resets, (reset) => reset.timeS, (reset) => reset.timeS)
  return (from: number, to: number, segment: number) => {
    for (const gap of gaps(from, to)) {
      if (gap.segment !== undefined && gap.segment !== segment) continue
      // A sparse interval and a dropout start/end border may have valid samples at the edges.
      const open = gap.segment === undefined || gap.reason === 'PX4 logger dropout' || gap.reason.startsWith('Sample interval')
      if (open && gap.fromS !== gap.toS && (from >= gap.toS || to <= gap.fromS)) continue
      return gap.reason
    }
    if (from < to) for (const reset of resets(from, to)) {
      if (reset.segment === segment && reset.timeS > from) return reset.detail
    }
  }
}

/** Plot times use the measured clock. Signed bias is simulation minus measurement. */
export function compareTraces(simulation: TraceChannel, measured: TraceChannel, offsetS: number): TraceComparison {
  if (simulation.unit !== measured.unit) throw new TraceComparisonError(`Unit mismatch: ${simulation.unit} versus ${measured.unit}`)
  if (simulation.frame !== measured.frame) throw new TraceComparisonError(`Frame mismatch: ${simulation.frame} versus ${measured.frame}`)
  if (simulation.worldConvention !== measured.worldConvention) {
    throw new TraceComparisonError(`Frame mismatch: world convention ${simulation.worldConvention ?? 'unspecified'} versus ${measured.worldConvention ?? 'unspecified'}`)
  }
  if ((simulation.quantity ?? simulation.name) !== (measured.quantity ?? measured.name)) throw new TraceComparisonError('Quantity mismatch between channels')
  if (!Number.isFinite(offsetS)) throw new TraceComparisonError('Clock offset must be finite')
  const angular = measured.unit === 'rad'
  // One nominal record period with 5% tolerance for clock quantization and jitter.
  const tolerance = (medianPeriod(simulation.samples) ?? 0) * 1.05
  const simBreak = breaks(simulation)
  const measuredBreak = breaks(measured)
  const segments = new Map<number, TraceSample[]>()
  for (const sample of simulation.samples) {
    const entries = segments.get(sample.segment)
    if (entries) entries.push(sample)
    else segments.set(sample.segment, [sample])
  }
  const candidates = intervalLookup([...segments.values()], (entries) => entries[0]!.timeS, (entries) => entries.at(-1)!.timeS)
  function at(time: number): { value: number; segment: number } | string {
    let found: TraceSample[] | undefined
    for (const entries of candidates(time, time)) {
      if (found) return 'Simulation clock segments overlap'
      found = entries
    }
    if (!found) return 'Outside simulation time range'
    const i = lowerBound(found, time, (sample) => sample.timeS)
    const right = found[i]!
    const left = right.timeS === time ? right : found[i - 1]!
    const reason = simBreak(left.timeS, right.timeS, right.segment)
    if (reason) return `Simulation: ${reason}`
    if (right.timeS - left.timeS > tolerance) return 'Simulation bracket exceeds one sample period'
    const delta = right.value - left.value
    const value = right === left ? right.value : left.value + (angular ? wrap(delta) : delta) * (time - left.timeS) / (right.timeS - left.timeS)
    return Number.isFinite(value) ? { value, segment: right.segment } : 'Invalid simulation value'
  }

  const series: ComparisonPoint[][] = []
  const excluded: TraceGap[] = []
  function exclude(fromS: number, toS: number, reason: string, segment: number) {
    const last = excluded.at(-1)
    if (last?.reason === reason && last.segment === segment && last.toS === fromS) last.toS = toS
    else excluded.push({ fromS, toS, reason, segment })
  }
  let previous: TraceSample | undefined
  let previousSimSegment: number | undefined
  let active: ComparisonPoint[] | undefined
  let total = 0, square = 0, peakError = 0, usableDurationS = 0, comparedSamples = 0
  for (const { timeS, value, segment } of measured.samples) {
    const shifted = timeS + offsetS
    const invalid = measuredBreak(timeS, timeS, segment)
    const simulated = invalid ? `Measured: ${invalid}` : at(shifted)
    const sameSegment = previous?.segment === segment
    const fromS = sameSegment ? previous!.timeS : timeS
    const interruption = previous && (!sameSegment ? 'Measured clock reset'
      : measuredBreak(fromS, timeS, segment)
      ?? (typeof simulated !== 'string' && previousSimSegment !== undefined
        ? previousSimSegment !== simulated.segment ? 'Simulation clock reset'
          : simBreak(fromS + offsetS, shifted, simulated.segment) : undefined))
    if (interruption) {
      exclude(fromS, timeS, interruption, segment)
      active = undefined
    }
    if (typeof simulated === 'string' || !Number.isFinite(value)) {
      exclude(fromS, timeS, typeof simulated === 'string' ? simulated : 'Invalid measured value', segment)
      active = undefined
      previousSimSegment = undefined
    } else {
      if (!active) series.push(active = [])
      else usableDurationS += timeS - fromS
      active.push({ timeS, simulated: simulated.value, measured: value })
      const error = angular ? wrap(simulated.value - value) : simulated.value - value
      comparedSamples++
      total += error
      square += error * error
      peakError = Math.max(peakError, Math.abs(error))
      previousSimSegment = simulated.segment
    }
    previous = { timeS, value, segment }
  }
  // Include explicitly recorded gaps at the edges, where no samples may exist.
  for (const gap of measured.gaps) excluded.push(gap)
  return comparedSamples === 0 ? { status: 'nothing-to-compare', series, excluded, comparedSamples }
    : { status: 'compared', series, excluded, comparedSamples, bias: total / comparedSamples, rmse: Math.sqrt(square / comparedSamples), peakError, usableDurationS }
}
