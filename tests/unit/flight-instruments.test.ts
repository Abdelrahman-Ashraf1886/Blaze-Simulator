import { expect, it } from 'vitest'
import type { FlightFrame } from '../../src/features/flight/frame'
import { instruments } from '../../src/features/flight/instruments'

function frame(yaw: number) {
  const half = yaw * Math.PI / 360
  return { quaternion: [0, 0, Math.sin(half), Math.cos(half)], comM: [0, 0, 12], linearVelocityMps: [3, 4, -2], packVoltageV: 14.7, chargeUsedMah: 950 } as unknown as FlightFrame
}

it.each([[90, 270], [-90, 90], [0.1, 0], [-0.1, 0], [180, 180]] as const)('reads yaw %s clockwise', (yaw, expected) => {
  expect(instruments(frame(yaw), null).headingDeg).toBe(expected)
})

it('uses horizontal speed and only warns for the selected cut-off', () => {
  const sample = frame(0)
  expect(instruments(sample, null)).toMatchObject({ altitudeM: 12, verticalMps: -2, speedMps: 5, low: null })
  expect(instruments(sample, { type: 'voltageV', value: 14 }).low).toBe('voltage')
  expect(instruments(sample, { type: 'chargeMah', value: 1000 }).low).toBe('charge')
  expect(instruments(sample, { type: 'voltageV', value: 13 }).low).toBeNull()
  expect(instruments(sample, { type: 'chargeMah', value: 1100 }).low).toBeNull()
})
