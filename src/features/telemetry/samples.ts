import type { RecordingHeader, RecordingPoint, RecordingSampleQuery, RecordingSeries } from '../../../electron/ipc/contract'
import type { PlotChannel } from './layout'

export interface TimeRange {
  fromS: number
  toS: number
}

export function comparisonOffset(primary: TimeRange, comparison: TimeRange, anchors?: { primaryS: number; comparisonS: number }): number {
  return anchors ? anchors.primaryS - anchors.comparisonS : primary.fromS - comparison.fromS
}

export function shiftedRange(range: TimeRange, offset: number): TimeRange {
  return { fromS: range.fromS + offset, toS: range.toS + offset }
}

export function intersectRanges(a: TimeRange, b: TimeRange): TimeRange | undefined {
  const fromS = Math.max(a.fromS, b.fromS)
  const toS = Math.min(a.toS, b.toS)
  if (fromS <= toS) return { fromS, toS }
}

export function recordingRange(header: RecordingHeader, count: number): TimeRange | undefined {
  if (!count) return
  // Same sample clock as electron/main/telemetry/reader.ts:132–134.
  const timeAt = (index: number) => (header.firstSampleStep + index * header.samplePeriodSteps) * header.stepLengthS
  return { fromS: timeAt(0), toS: timeAt(count - 1) }
}

export function sampleQuery(
  id: string,
  names: readonly string[],
  width: number,
  range?: TimeRange,
): RecordingSampleQuery | undefined {
  // One point per CSS pixel per series. The IPC requires a positive integer
  // budget, unique channels and a finite, nonnegative range (schemas.ts:33–43).
  const maxPoints = Math.floor(width)
  if (!names.length || !Number.isSafeInteger(maxPoints) || maxPoints < 1) return
  if (range && (!Number.isFinite(range.fromS) || !Number.isFinite(range.toS)
    || range.fromS < 0 || range.fromS > range.toS)) return
  return { id, channels: [...new Set(names)], maxPoints, ...range }
}

export type SampleValue = number | null
export const sampleValue = (value: SampleValue | undefined): SampleValue =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

// The reader decimates each column independently (decimation.ts:26–35).
// uPlot uses undefined for another series' timestamp, and null for a real gap.
export function alignSamples(series: readonly RecordingSeries[]): [number[], ...(SampleValue | undefined)[][]] {
  const times = [...new Set(series.flatMap(({ points }) => points.map(({ timeS }) => timeS)))].sort((a, b) => a - b)
  return [times, ...series.map(({ points }) => {
    const values = new Map(points.map(({ timeS, value }) => [timeS, sampleValue(value)]))
    return times.map((time) => values.get(time))
  })]
}

export function pointAt(points: readonly RecordingPoint[], timeS: number, stepped: boolean): SampleValue {
  let first = 0
  let stop = points.length
  while (first < stop) {
    const mid = Math.floor((first + stop) / 2)
    if (points[mid]!.timeS <= timeS) first = mid + 1
    else stop = mid
  }
  const before = points[first - 1]
  const after = points[first]
  if (!before || (!after && before.timeS !== timeS)) return null
  if (stepped || !after || timeS - before.timeS <= after.timeS - timeS) return sampleValue(before.value)
  return sampleValue(after.value)
}

export function livePointIndex(times: Float64Array, timeS: number, stepped: boolean): number {
  let first = 0
  let stop = times.length
  while (first < stop) {
    const mid = Math.floor((first + stop) / 2)
    if (times[mid]! <= timeS) first = mid + 1
    else stop = mid
  }
  const before = times[first - 1]
  const after = times[first]
  if (before === undefined || (after === undefined && before !== timeS)) return -1
  return stepped || after === undefined || timeS - before <= after - timeS ? first - 1 : first
}

/** Tick labels with enough digits to tell neighbours apart, for any step between ticks. */
export function tickLabels(ticks: readonly number[], step: number): string[] {
  const largest = Math.max(...ticks.map(Math.abs))
  const digits = (scale: number) => {
    let n = 0
    while (n < 15 && Math.abs(Math.round(step * scale * 10 ** n) - step * scale * 10 ** n) > 1e-6 * step * scale * 10 ** n) n++
    return n
  }
  if (largest > 0 && largest < 0.001) {
    const power = Math.floor(Math.log10(largest))
    const n = digits(10 ** -power)
    return ticks.map((tick) => Math.abs(tick) < step / 2 ? '0' : `${Number((tick * 10 ** -power).toFixed(n))}e${power}`)
  }
  const format = new Intl.NumberFormat('en-US', { maximumFractionDigits: digits(1) })
  return ticks.map((tick) => format.format(Math.abs(tick) < step / 2 ? 0 : tick))
}

/** Longest tick label a range can need with up to ten steps. It depends on the range alone, never on the step chosen. */
export function tickLabelLength(min: number, max: number): number {
  if (!(max > min)) return 0
  const step = 2.5 * 10 ** Math.floor(Math.log10((max - min) / 10))
  const first = Math.ceil(min / step)
  const last = Math.floor(max / step)
  // Two at each end: every other multiple of 2.5 has one digit more.
  const ticks = [first, first + 1, last - 1, last].map((n) => n * step)
  return Math.max(...tickLabels(ticks, step).map((label) => label.length))
}

export function valueLabel(channel: PlotChannel, value: SampleValue): string {
  if (value === null) return '—'
  if (channel.kind === 'enum') return channel.values[value] ?? String(value)
  // simulation-engine/engine-host/src/telemetry.rs:210–212.
  if (channel.kind === 'flag' && (value === 0 || value === 1)) return value === 1 ? 'True' : 'False'
  return String(value)
}
