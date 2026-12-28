import { expect, it } from 'vitest'
import { stickNames, type DeviceCalibration } from '../../src/features/input/calibration'
import { checkAxis, createDraft } from '../../src/features/input/calibration-draft'
import type { InputDevice } from '../../src/features/input/gamepads'
import { createStepCapture, createSweepSteps, initialDraft, modeDraft, modeForDraft, movementFor } from '../../src/features/input/guided-steps'

const pad = (axes = [0, 0, 0, 0], connection = 1): InputDevice => ({
  id: 'Wireless Controller (Vendor: 054c Product: 05c4)', index: 0, connection, mapping: 'standard', axes, buttons: [],
})

it.each([
  ['1', [1, 1, 2, 2, 3, 3, 0, 0]],
  ['2', [3, 3, 2, 2, 1, 1, 0, 0]],
  ['3', [1, 1, 0, 0, 3, 3, 2, 2]],
  ['4', [3, 3, 0, 0, 1, 1, 2, 2]],
] as const)('directs and validates each movement in Mode %s', (mode, axes) => {
  const capture = createStepCapture(pad(), mode)
  for (const [step, axis] of axes.entries()) {
    const rawSign = [-1, 1, 1, -1, -1, 1, 1, -1][step]!
    expect(movementFor(mode, step)).toMatchObject({
      axis, rawSign, side: axis < 2 ? 'Left' : 'Right',
      direction: ['up', 'down', 'right', 'left', 'up', 'down', 'right', 'left'][step],
    })
    const values = [0, 0, 0, 0]
    values[axis] = rawSign * 0.9
    const time = step * 300
    expect(capture.update(pad(values), time)).toEqual({ status: 'hold', step })
    expect(capture.update(pad(values), time + 100)).toEqual({ status: 'hold', step })
    expect(capture.update(pad(values), time + 210)).toMatchObject({ step: step + 1 })
  }
  expect(capture.update(pad([0, 0, 0, 1]), 2400).status).toBe('release')
  expect(capture.update(pad([0, 0.01, 0, 0]), 2500).status).toBe('rest')
  expect(capture.update(pad([0, -0.03, 0, 0]), 2600).status).toBe('rest')
  const result = capture.update(pad(), 3200)
  expect(result.status).toBe('done')
  if (result.status !== 'done') return
  for (const stick of stickNames) {
    const { binding } = checkAxis(result.draft, stick, 4)
    expect(binding).toMatchObject({ min: -0.9, max: 0.9, reverse: false })
    if (binding?.axis === 1) {
      expect(binding.trim).toBeCloseTo(-0.01)
      expect(binding.deadZone).toBeCloseTo(0.02)
    }
  }
})

it('rejects the wrong axis and direction, remeasures when going back, and keeps the draft reverse flag', () => {
  const draft = modeDraft('3')
  draft.forward.reverse = true
  const capture = createStepCapture(pad(), '3', draft)
  const wrong = pad([1, 1, 0, 0])
  expect(capture.update(wrong, 0)).toEqual({ status: 'wrong-axis', step: 0 })
  expect(capture.update(wrong, 300)).toEqual({ status: 'wrong-axis', step: 0 })
  const down = pad([0, 1, 0, 0])
  const up = pad([0, -1, 0, 0])
  expect(capture.update(up, 350)).toEqual({ status: 'hold', step: 0 })
  expect(capture.update(down, 400)).toEqual({ status: 'wrong-direction', step: 0 })
  expect(capture.update(down, 650)).toEqual({ status: 'wrong-direction', step: 0 })
  expect(capture.update(up, 700)).toEqual({ status: 'hold', step: 0 })
  expect(capture.update(up, 950)).toEqual({ status: 'move', step: 1 })
  expect(capture.update(up, 980)).toEqual({ status: 'wrong-direction', step: 1 })
  expect(capture.back()).toBe(0)
  for (let step = 0; step < 8; step++) {
    const movement = movementFor('3', step)!
    const axes = [0, 0, 0, 0]
    axes[movement.axis] = movement.rawSign * (step < 2 ? 0.85 : 1)
    capture.update(pad(axes), 1000 + step * 300)
    expect(capture.update(pad(axes), 1250 + step * 300)).toMatchObject({ step: step + 1 })
  }
  capture.update(pad(), 3500)
  const result = capture.update(pad(), 4200)
  expect(result.status).toBe('done')
  if (result.status === 'done') {
    expect(checkAxis(result.draft, 'forward', 4).binding).toMatchObject({ reverse: true, min: -0.85, max: 0.85 })
  }
})

it('moves a sweep to the other end, then finishes once the stick rests at its centre', () => {
  const sweep = createSweepSteps(-1)
  expect(sweep(0, 0)).toEqual({ status: 'move', sign: -1 })
  expect(sweep(-0.7, 10)).toEqual({ status: 'move', sign: -1 })
  expect(sweep(-1, 20)).toEqual({ status: 'move', sign: 1 })
  // Resting between the two ends must not finish the sweep.
  expect(sweep(0, 30)).toEqual({ status: 'move', sign: 1 })
  expect(sweep(0, 2000)).toEqual({ status: 'move', sign: 1 })
  expect(sweep(1, 2010)).toEqual({ status: 'release' })
  expect(sweep(1, 4000)).toEqual({ status: 'release' })
  expect(sweep(0.02, 4010)).toEqual({ status: 'release' })
  expect(sweep(0.5, 4300)).toEqual({ status: 'release' })
  expect(sweep(0.04, 4400)).toEqual({ status: 'release' })
  expect(sweep(0, 4700)).toEqual({ status: 'release' })
  expect(sweep(0, 5060)).toEqual({ status: 'done', trim: 0.02 })
})

it('accepts the ends in either order and never finishes a stick that stays at an end', () => {
  const sweep = createSweepSteps(-1)
  expect(sweep(1, 0)).toEqual({ status: 'move', sign: -1 })
  expect(sweep(-1, 10)).toEqual({ status: 'release' })
  expect(sweep(-1, 9000)).toEqual({ status: 'release' })
  expect(sweep(NaN, 9100)).toEqual({ status: 'release' })
})

it('discards a disconnected session even when the same device reconnects', () => {
  const capture = createStepCapture(pad(), '3')
  capture.update(pad([0, -1, 0, 0]), 0)
  expect(capture.update(undefined, 100)).toEqual({ status: 'cancelled' })
  expect(capture.update(pad([0, -1, 0, 0], 2), 300)).toEqual({ status: 'cancelled' })
})

it('defaults a fresh DualShock 4 to Mode 3 and leaves saved axes and measurements intact', () => {
  expect(modeForDraft(initialDraft(pad()))).toBe('3')
  const binding = Object.freeze({ min: -0.9, max: 0.8, trim: 0.01, deadZone: 0.02, reverse: true })
  const saved: DeviceCalibration = Object.freeze({
    forward: { ...binding, axis: 3 }, right: { ...binding, axis: 2 },
    yawRight: { ...binding, axis: 0 }, throttle: { ...binding, axis: 1 },
  })
  const draft = initialDraft(pad(), saved)
  expect(modeForDraft(draft)).toBe('2')
  expect(draft).toEqual(createDraft(saved))
  draft.forward.reverse = false
  expect(saved.forward.reverse).toBe(true)
})

