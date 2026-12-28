import { byCanonicalContent, canonical } from './canonical-json'
import type { Inertia6, Quat, Vec3 } from './mass'

export const aircraftUnits = { mass: 'kg', position: 'm', inertia: 'kg·m²', specs: 'SI' } as const
export const unknownFact = (reason: string) => ({ known: false as const, reason })
type UnknownFact = ReturnType<typeof unknownFact>
type Fact<T> = UnknownFact | T

export interface AircraftFirmware { stack: string; version: string; sha256?: string }
export interface AircraftCalibration { name: string; sha256: string }

export type AircraftSpec = UnknownFact | number | string
  | { value: number; dimension: string }
  | { ports: { name: string; type: string }[] }
  | { dimensions: Record<string, string>; rows: Record<string, number | string>[] }

export type AircraftComponent = Fact<{
  category: string
  manufacturer: Fact<string>
  name: string
  specs: Record<string, AircraftSpec>
}>

export interface AircraftIdentity {
  version: 1
  frame: 'FLU'
  units: typeof aircraftUnits
  frameDesign: {
    type: 'quad-x' | 'hex-x' | 'octo-x'
    motorDiagonal: number
    armWidth: number
    armThickness: number
    plateSize: number
    plateThickness?: number
  }
  massKg: Fact<number>
  cgM: Fact<Vec3>
  /** Ixx, Iyy, Izz, Ixy, Ixz, Iyz, about cgM in body axes. */
  inertiaKgM2: Fact<Inertia6>
  motors: {
    index: number
    positionM: Fact<Vec3>
    thrustAxis: Fact<Vec3>
    spin: Fact<'cw' | 'ccw'>
    motor: AircraftComponent
    propeller: AircraftComponent
  }[]
  board: Fact<AircraftComponent[]>
  battery: Fact<AircraftComponent[]>
  parts: {
    kind: string
    component: AircraftComponent
    positionM: Vec3
    rotation: Quat
    massKg: Fact<number>
    shape: { type: 'box'; size: Vec3 } | { type: 'cylinder'; radius: number; height: number }
      | { type: 'model'; sha256: string; scaleToM: number; upAxis: 'y' | 'z' }
    inertiaOverride: Fact<{ tensor: Inertia6; comOffsetM: Vec3 }>
  }[]
  firmware: Fact<AircraftFirmware>
  calibration: Fact<AircraftCalibration>
}

export function canonicalAircraft(content: AircraftIdentity): string {
  return canonical({
    ...content,
    parts: byCanonicalContent(content.parts),
    board: Array.isArray(content.board) ? byCanonicalContent(content.board) : content.board,
    battery: Array.isArray(content.battery) ? byCanonicalContent(content.battery) : content.battery,
  })
}
