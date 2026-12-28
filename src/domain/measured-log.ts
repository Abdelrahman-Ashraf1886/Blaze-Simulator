export const MAX_MEASURED_BYTES = 50 * 1024 * 1024
export const MAX_LOG_SAMPLES = 2_000_000
export const MAX_LOG_CHANNELS = 512

export type LogSource = 'ulog' | 'csv'
export type UlogWorld = 'enu' | 'north-west-up'
export type ChannelClass = 'measured' | 'estimated' | 'command'
export interface TraceGap { fromS: number; toS: number; reason: string; segment?: number }
export interface TraceReset { timeS: number; kind: 'clock' | 'estimator'; detail: string; segment: number; channel?: string }
export interface TraceSample { timeS: number; value: number; segment: number }
export interface TraceChannel {
  name: string
  unit: string
  frame: string
  worldConvention?: UlogWorld
  quantity?: string
  samples: TraceSample[]
  gaps: TraceGap[]
  resets: TraceReset[]
}
export interface MeasuredChannel extends TraceChannel {
  class: ChannelClass
  source: { topic: string; field: string; instance?: number }
}
export interface ParsedLog {
  sourceKind: LogSource
  channels: MeasuredChannel[]
  clock: { startTimestamp: number; unit: string }
  gaps: TraceGap[]
  resets: TraceReset[]
  diagnostics: string[]
  firmware?: Record<string, string | number>
}
export interface MeasuredLog extends ParsedLog {
  sha256: string
  initialParametersSha256?: string
}

export const WORLD_FRAME = 'World Z-up'
export const BODY_FRAME = 'Body FLU (forward, left, up)'
export const QUATERNION_FRAME = 'Body to world, quaternion XYZW'

export class MeasuredLogError extends Error {}

export function medianPeriod(samples: readonly TraceSample[]): number | null {
  const periods: number[] = []
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!, b = samples[i]!
    if (a.segment === b.segment && b.timeS > a.timeS) periods.push(b.timeS - a.timeS)
  }
  periods.sort((a, b) => a - b)
  const n = periods.length
  return n ? (periods[Math.floor((n - 1) / 2)]! + periods[Math.floor(n / 2)]!) / 2 : null
}

export class ChannelSamples {
  private segment = 0
  private lastTime?: number
  private missing?: TraceGap

  constructor(readonly channel: MeasuredChannel) {}

  add(timeS: number, value: number, invalid?: string): void {
    if (this.lastTime !== undefined && timeS < this.lastTime) {
      this.missing = undefined
      this.channel.resets.push({ timeS, kind: 'clock', detail: 'Timestamp moved backwards', segment: ++this.segment, channel: this.channel.name })
    }
    this.lastTime = timeS
    if (invalid || !Number.isFinite(value)) {
      const reason = invalid ?? 'Non-finite value'
      if (this.missing?.reason === reason) this.missing.toS = timeS
      else {
        this.missing = { fromS: timeS, toS: timeS, reason, segment: this.segment }
        this.channel.gaps.push(this.missing)
      }
    } else {
      this.missing = undefined
      this.channel.samples.push({ timeS, value, segment: this.segment })
    }
  }

  reset(timeS: number, detail: string): void {
    this.channel.resets.push({ timeS, kind: 'estimator', detail, segment: this.segment, channel: this.channel.name })
  }

  dropout(gap: TraceGap): void {
    this.channel.gaps.push({ ...gap, segment: this.segment })
  }

  finish(): MeasuredChannel {
    const { samples, gaps } = this.channel
    const period = medianPeriod(samples)
    // Three times the median positive within-segment interval tolerates brief jitter and missed publishes.
    if (period !== null) {
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1]!, b = samples[i]!
        if (a.segment === b.segment && b.timeS - a.timeS > 3 * period) {
          gaps.push({ fromS: a.timeS, toS: b.timeS, reason: 'Sample interval exceeds three median periods', segment: a.segment })
        }
      }
    }
    return this.channel
  }
}
