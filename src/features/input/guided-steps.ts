import { applyGamepadAxisSign } from '../../domain/input-mapping'
import { isAxisSample, stickNames, type DeviceCalibration } from './calibration'
import { createDraft } from './calibration-draft'
import type { InputDevice } from './gamepads'
import { createGuidedCapture, PLAYSTATION_MODES, type StickMode } from './playstation-capture'
import { identifyPlayStation } from './playstation'

export const MOVEMENTS = [
  ['forward', 1, 'Forward'], ['forward', -1, 'Back'],
  ['right', 1, 'Right'], ['right', -1, 'Left'],
  ['throttle', 1, 'Up'], ['throttle', -1, 'Down'],
  ['yawRight', 1, 'Yaw right'], ['yawRight', -1, 'Yaw left'],
] as const

export function axisDirection(axis: number, sign: number) {
  const side = axis < 2 ? 'Left' : 'Right'
  const direction = axis % 2 === 0 ? (sign > 0 ? 'right' : 'left') : (sign > 0 ? 'down' : 'up')
  return { side, direction } as const
}

export function movementFor(mode: StickMode, step: number) {
  const movement = MOVEMENTS[step]
  if (!movement) return null
  const [stick, sign, label] = movement
  const axis = PLAYSTATION_MODES[mode][stick]
  const rawSign = applyGamepadAxisSign(sign, axis, 'standard')
  return { stick, axis, rawSign, label, ...axisDirection(axis, rawSign) }
}

export function modeDraft(mode: StickMode, previous = createDraft()) {
  const empty = createDraft()
  const next = { ...previous }
  for (const stick of stickNames) {
    const axis = PLAYSTATION_MODES[mode][stick]
    if (next[stick].axis !== axis) next[stick] = { ...empty[stick], axis }
  }
  return next
}

export function modeForDraft(draft: ReturnType<typeof createDraft>) {
  return (Object.keys(PLAYSTATION_MODES) as StickMode[]).find((mode) =>
    stickNames.every((stick) => draft[stick].axis === PLAYSTATION_MODES[mode][stick])) ?? ''
}

export function initialDraft(device: InputDevice, saved?: DeviceCalibration) {
  if (saved) return createDraft(saved)
  return device.mapping === 'standard' && identifyPlayStation(device.id) === 'DualShock 4' && device.axes.length >= 4
    ? modeDraft('3')
    : createDraft()
}

const HOLD_MS = 200
const REST_MS = 650
const ENDPOINT = 0.8
const REST_LIMIT = 0.25

/** Follows one stick through both ends, in either order, then waits for it to settle at the centre. */
export function createSweepSteps(firstSign: number) {
  const reached = { first: false, second: false }
  let restSince: number | undefined
  let rest = { min: 0, max: 0 }
  return function update(value: unknown, now: number) {
    if (isAxisSample(value) && Math.abs(value) >= ENDPOINT) {
      if (Math.sign(value) === firstSign) reached.first = true
      else reached.second = true
    }
    if (!reached.first || !reached.second) return { status: 'move', sign: reached.first ? -firstSign : firstSign } as const
    if (!isAxisSample(value) || Math.abs(value) > REST_LIMIT) {
      restSince = undefined
      return { status: 'release' } as const
    }
    if (restSince === undefined) {
      restSince = now
      rest = { min: value, max: value }
    }
    rest = { min: Math.min(rest.min, value), max: Math.max(rest.max, value) }
    if (now - restSince < REST_MS) return { status: 'release' } as const
    return { status: 'done', trim: (rest.min + rest.max) / 2 } as const
  }
}

export function createStepCapture(device: InputDevice, mode: StickMode, draft = createDraft()) {
  const preset = modeDraft(mode, draft)
  const endpoints: InputDevice[] = []
  let held: { since: number; peak: number } | undefined
  let rest: { since: number; capture: ReturnType<typeof createGuidedCapture> } | undefined
  let cancelled = false

  function update(sample: InputDevice | undefined, now: number) {
    if (cancelled || sample?.connection !== device.connection || sample.mapping !== 'standard' || sample.axes.length < 4) {
      cancelled = true
      return { status: 'cancelled' } as const
    }
    const step = endpoints.length
    const movement = movementFor(mode, step)
    if (!movement) {
      if (!sample.axes.slice(0, 4).every((value) => isAxisSample(value) && Math.abs(value) <= REST_LIMIT)) {
        rest = undefined
        return { status: 'release', step } as const
      }
      if (!rest) {
        const capture = createGuidedCapture(sample, mode)
        for (const endpoint of endpoints) capture.add(endpoint)
        capture.finishRange(sample)
        capture.startRest(sample)
        rest = { since: now, capture }
      }
      rest.capture.add(sample)
      if (now - rest.since < REST_MS) return { status: 'rest', step } as const
      const result = rest.capture.finish(sample)
      if (!result) return { status: 'cancelled' } as const
      for (const stick of stickNames) {
        result.draft[stick].reverse = preset[stick].reverse
        result.draft[stick].deadZone = String(result.spreads[stick] ?? 0)
      }
      return { status: 'done', draft: result.draft } as const
    }

    const value = sample.axes[movement.axis]
    const wrongAxis = sample.axes.slice(0, 4).some((other, axis) =>
      axis !== movement.axis && isAxisSample(other) && Math.abs(other) > 0.5)
    if (wrongAxis || !isAxisSample(value) || Math.abs(value) < ENDPOINT) {
      held = undefined
      return { status: wrongAxis ? 'wrong-axis' : 'move', step } as const
    }
    if (Math.sign(value) !== movement.rawSign) {
      held = undefined
      return { status: 'wrong-direction', step } as const
    }
    held ??= { since: now, peak: value }
    if (Math.abs(value) > Math.abs(held.peak)) held.peak = value
    if (now - held.since < HOLD_MS) return { status: 'hold', step } as const

    // Each endpoint contributes only its requested axis to the measured sweeps.
    const { peak } = held
    endpoints.push({ ...sample, axes: sample.axes.map((_, axis) => axis === movement.axis ? peak : NaN) })
    held = undefined
    return { status: step + 1 === MOVEMENTS.length ? 'release' : 'move', step: step + 1 } as const
  }

  return {
    update,
    back() {
      endpoints.pop()
      held = undefined
      rest = undefined
      return endpoints.length
    },
  }
}

