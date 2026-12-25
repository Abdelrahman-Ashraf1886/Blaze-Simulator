import type { FlightFrame } from './frame'
import type { CutoffType } from './readiness'

export interface Instruments {
  altitudeM: number
  verticalMps: number
  speedMps: number
  headingDeg: number
  packVoltageV: number
  chargeUsedMah: number
  low: 'voltage' | 'charge' | null
}

export function headingRad(frame: Pick<FlightFrame, 'quaternion'>): number {
  const [x, y, z, w] = frame.quaternion
  return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
}

export function instruments(frame: FlightFrame, cutoff: { type: CutoffType; value: number } | null): Instruments {
  const [vx, vy, verticalMps] = frame.linearVelocityMps
  const { packVoltageV, chargeUsedMah } = frame
  let low: Instruments['low'] = null
  if (cutoff?.type === 'voltageV' && packVoltageV <= cutoff.value * 1.05) low = 'voltage'
  if (cutoff?.type === 'chargeMah' && chargeUsedMah >= cutoff.value * 0.95) low = 'charge'
  return {
    altitudeM: frame.comM[2], verticalMps, speedMps: Math.hypot(vx, vy),
    headingDeg: Math.round(360 - headingRad(frame) * 180 / Math.PI) % 360,
    packVoltageV, chargeUsedMah, low,
  }
}
