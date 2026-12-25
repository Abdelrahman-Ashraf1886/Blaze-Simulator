import { describe, expect, it } from 'vitest'
import type { DamageEvent, DamageKind } from '../../electron/ipc/contract'
import { currentEvent, damageMarks, eventTime, stepEvent, type ChosenEvent } from '../../src/features/telemetry/replay-marks'

function event(timeS: number, kind: DamageKind = 'bladeLost', partId = 'prop-1'): DamageEvent {
  return { timeS, partId, kind, with: 'obstacle:wall', forceN: 50, limitN: 40, detail: {} }
}

describe('eventTime', () => {
  it('clamps event times to the recorded sample range', () => {
    expect(eventTime(event(-1), 0, 10)).toBe(0)
    expect(eventTime(event(4.5), 0, 10)).toBe(4.5)
    expect(eventTime(event(12), 0, 10)).toBe(10)
    expect(eventTime(event(5), 3, 3)).toBe(3)
  })
})

describe('damageMarks', () => {
  it('places marks at the start, middle and end fractions', () => {
    const marks = damageMarks([event(2), event(6), event(10)], 2, 10, 200)
    expect(marks).toEqual([
      { fraction: 0, events: [0], severity: 'fault' },
      { fraction: 0.5, events: [1], severity: 'fault' },
      { fraction: 1, events: [2], severity: 'fault' },
    ])
  })

  it('returns an empty list when there are no events', () => {
    expect(damageMarks([], 0, 10, 200)).toEqual([])
  })

  it('merges events 7 px apart and keeps events 8 px apart separate', () => {
    const merged = damageMarks([event(0), event(7)], 0, 100, 100, 8)
    expect(merged).toHaveLength(1)
    expect(merged[0]).toEqual({ fraction: 0, events: [0, 1], severity: 'fault' })

    const separate = damageMarks([event(0), event(8)], 0, 100, 100, 8)
    expect(separate).toHaveLength(2)
    expect(separate[0]?.events).toEqual([0])
    expect(separate[1]?.events).toEqual([1])

    // Floating-point subtraction 0.18 - 0.10 = 0.07999999999999999 must not falsely merge an 8 px gap.
    const floatBoundary = damageMarks([event(1), event(1.8)], 0, 10, 100, 8)
    expect(floatBoundary).toHaveLength(2)
  })

  it('does not collapse a long chain of close events into one mark', () => {
    const events = [0, 5, 10, 15, 20].map((t) => event(t))
    const marks = damageMarks(events, 0, 100, 100, 8)
    expect(marks).toHaveLength(3)
    expect(marks.map((m) => m.events)).toEqual([[0, 1], [2, 3], [4]])
    expect(marks.map((m) => m.fraction)).toEqual([0, 0.1, 0.2])
  })

  it('assigns each mark the worst severity among its events (fault > warn > ok)', () => {
    const okOnly = damageMarks([event(1, 'motorRestarted'), event(1.01, 'motorRestarted')], 0, 10, 100)
    expect(okOnly[0]?.severity).toBe('ok')

    const okAndWarn = damageMarks([event(1, 'motorRestarted'), event(1.01, 'bladeChipped')], 0, 10, 100)
    expect(okAndWarn[0]?.severity).toBe('warn')

    const warnAndFault = damageMarks([event(1, 'bladeChipped'), event(1.01, 'armBroken')], 0, 10, 100)
    expect(warnAndFault[0]?.severity).toBe('fault')

    const faultAndOk = damageMarks([event(1, 'bladeLost'), event(1.01, 'motorRestarted')], 0, 10, 100)
    expect(faultAndOk[0]?.severity).toBe('fault')

    const allThree = damageMarks([event(1, 'motorRestarted'), event(1.01, 'motorDesync'), event(1.02, 'batteryHazard')], 0, 10, 100)
    expect(allThree[0]?.severity).toBe('fault')
  })

  it('clamps events outside the recorded sample range to 0 and 1', () => {
    const marks = damageMarks([event(-2), event(5), event(15)], 0, 10, 200)
    expect(marks.map((m) => m.fraction)).toEqual([0, 0.5, 1])
  })

  it('produces finite fractions when firstS === lastS or widthPx === 0', () => {
    const zeroSpan = damageMarks([event(4), event(4.5)], 4, 4, 200)
    expect(zeroSpan).toHaveLength(1)
    expect(Number.isFinite(zeroSpan[0]!.fraction)).toBe(true)
    expect(zeroSpan[0]?.fraction).toBe(0)

    const zeroWidth = damageMarks([event(0), event(5), event(10)], 0, 10, 0)
    expect(zeroWidth.length).toBeGreaterThan(0)
    for (const mark of zeroWidth) {
      expect(Number.isFinite(mark.fraction)).toBe(true)
      expect(mark.fraction).toBeGreaterThanOrEqual(0)
      expect(mark.fraction).toBeLessThanOrEqual(1)
    }
  })
})

describe('currentEvent and stepEvent', () => {
  it('visits three events at the same instant in order with Next and in reverse with Previous', () => {
    const events = [event(5, 'bladeChipped'), event(5, 'bladeLost'), event(5, 'armBroken')]
    const firstS = 0
    const lastS = 10
    let timeS = 0
    let chosen: ChosenEvent | null = null

    expect(currentEvent(events, timeS, chosen, firstS, lastS)).toBe(-1)
    expect(stepEvent(events, timeS, chosen, -1, firstS, lastS)).toBeNull()

    const visitedForward: number[] = []
    while (true) {
      const next = stepEvent(events, timeS, chosen, 1, firstS, lastS)
      if (next === null) break
      visitedForward.push(next)
      timeS = eventTime(events[next]!, firstS, lastS)
      chosen = { index: next, timeS }
      expect(currentEvent(events, timeS, chosen, firstS, lastS)).toBe(next)
    }
    expect(visitedForward).toEqual([0, 1, 2])
    expect(stepEvent(events, timeS, chosen, 1, firstS, lastS)).toBeNull()

    const visitedBackward: number[] = []
    while (true) {
      const prev = stepEvent(events, timeS, chosen, -1, firstS, lastS)
      if (prev === null) break
      visitedBackward.push(prev)
      timeS = eventTime(events[prev]!, firstS, lastS)
      chosen = { index: prev, timeS }
      expect(currentEvent(events, timeS, chosen, firstS, lastS)).toBe(prev)
    }
    expect(visitedBackward).toEqual([1, 0])
    expect(stepEvent(events, timeS, chosen, -1, firstS, lastS)).toBeNull()
  })

  it('goes to the earlier event when Previous is pressed between two events', () => {
    const events = [event(2), event(8)]
    expect(currentEvent(events, 5, null, 0, 10)).toBe(0)
    expect(stepEvent(events, 5, null, -1, 0, 10)).toBe(0)
    expect(stepEvent(events, 5, null, 1, 0, 10)).toBe(1)
  })

  it('ignores a stale chosen event once the cursor moves away', () => {
    const events = [event(2), event(5), event(8)]
    const chosen: ChosenEvent = { index: 0, timeS: 2 }
    expect(currentEvent(events, 6, chosen, 0, 10)).toBe(1)
    expect(stepEvent(events, 6, chosen, -1, 0, 10)).toBe(1)
  })

  it('returns null at the ends and when there are no events', () => {
    expect(currentEvent([], 0, null, 0, 10)).toBe(-1)
    expect(stepEvent([], 0, null, 1, 0, 10)).toBeNull()
    expect(stepEvent([], 0, null, -1, 0, 10)).toBeNull()

    const events = [event(2), event(8)]
    expect(stepEvent(events, 0, null, -1, 0, 10)).toBeNull()
    expect(stepEvent(events, 2, { index: 0, timeS: 2 }, -1, 0, 10)).toBeNull()
    expect(stepEvent(events, 8, { index: 1, timeS: 8 }, 1, 0, 10)).toBeNull()
    expect(stepEvent(events, 10, null, 1, 0, 10)).toBeNull()
  })

  it('handles events outside the sample range without getting stuck', () => {
    const events = [event(-1), event(5), event(12)]
    // Event 0 clamps to 0: at time 0, Previous returns null rather than repeating 0.
    expect(currentEvent(events, 0, null, 0, 10)).toBe(0)
    expect(stepEvent(events, 0, null, -1, 0, 10)).toBeNull()
    // Event 2 clamps to 10: at time 10, Next returns null and Previous steps back to event 1.
    expect(currentEvent(events, 10, null, 0, 10)).toBe(2)
    expect(stepEvent(events, 10, null, 1, 0, 10)).toBeNull()
    expect(stepEvent(events, 10, null, -1, 0, 10)).toBe(1)
  })
})
