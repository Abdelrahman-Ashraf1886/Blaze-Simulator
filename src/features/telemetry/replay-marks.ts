import type { DamageEvent } from '../../../electron/ipc/contract'
import { damageSeverity, type DamageSeverity } from '../flight/damage-notes'

export interface DamageMark {
  fraction: number
  events: number[]
  severity: DamageSeverity
}

export interface ChosenEvent {
  index: number
  timeS: number
}

const SEVERITY_RANK: Record<DamageSeverity, number> = { ok: 0, warn: 1, fault: 2 }

function worseSeverity(a: DamageSeverity, b: DamageSeverity): DamageSeverity {
  return SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a
}

export function eventTime(event: Pick<DamageEvent, 'timeS'>, firstS: number, lastS: number): number {
  const hi = Math.max(firstS, lastS)
  if (!Number.isFinite(event.timeS)) return firstS
  return Math.min(hi, Math.max(firstS, event.timeS))
}

function timeFraction(timeS: number, firstS: number, lastS: number): number {
  const span = lastS - firstS
  if (!(span > 0) || !Number.isFinite(span)) return 0
  return (timeS - firstS) / span
}

/** Sorted by time. An event joins the previous mark when it is less than minGapPx from that mark's FIRST event. */
export function damageMarks(
  events: readonly DamageEvent[],
  firstS: number,
  lastS: number,
  widthPx: number,
  minGapPx = 8,
): DamageMark[] {
  const width = Number.isFinite(widthPx) && widthPx > 0 ? widthPx : 0
  const order = events.map((_, i) => i).sort((a, b) => events[a]!.timeS - events[b]!.timeS || a - b)
  const marks: DamageMark[] = []
  for (const index of order) {
    const event = events[index]!
    const fraction = timeFraction(eventTime(event, firstS, lastS), firstS, lastS)
    const severity = damageSeverity(event.kind)
    const previous = marks.at(-1)
    if (previous && (fraction - previous.fraction) * width < minGapPx - 1e-9) {
      previous.events.push(index)
      previous.severity = worseSeverity(previous.severity, severity)
    } else {
      marks.push({ fraction, events: [index], severity })
    }
  }
  return marks
}

/** The chosen event while the cursor is still at its time; otherwise the last event at or before the cursor; -1 before the first. */
export function currentEvent(
  events: readonly DamageEvent[],
  timeS: number,
  chosen: ChosenEvent | null,
  firstS: number,
  lastS: number,
): number {
  if (events.length === 0) return -1
  if (chosen && chosen.index >= 0 && chosen.index < events.length && chosen.timeS === timeS) {
    return chosen.index
  }
  for (let i = events.length - 1; i >= 0; i--) {
    if (eventTime(events[i]!, firstS, lastS) <= timeS) return i
  }
  return -1
}

/** Next: current + 1. Previous: the current event when the cursor is past it, else current - 1. null when there is none. */
export function stepEvent(
  events: readonly DamageEvent[],
  timeS: number,
  chosen: ChosenEvent | null,
  direction: 1 | -1,
  firstS: number,
  lastS: number,
): number | null {
  if (events.length === 0) return null
  const current = currentEvent(events, timeS, chosen, firstS, lastS)
  if (direction === 1) {
    const next = current + 1
    return next < events.length ? next : null
  }
  if (current < 0) return null
  if (timeS > eventTime(events[current]!, firstS, lastS)) return current
  return current > 0 ? current - 1 : null
}
