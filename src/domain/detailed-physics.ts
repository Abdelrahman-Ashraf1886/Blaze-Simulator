/**
 * The detailed physics a flight uses by default, and the engine fields each switch adds.
 * Leaving a field out keeps the engine's simpler model, bit for bit.
 *
 * Values marked ASSUMED are not measured on this build. They are typical figures, stated here so
 * they can be replaced: documentation/alamein/propulsion.md and airflow.md.
 */
import type { MotorSlot } from './propulsion'
import { dimensionOf, toSI } from './units'

export interface DetailedPhysics {
  /** ESC command delay, armed idle and ramp. */
  escResponse: boolean
  /** Rotor inflow, wake, wall, ceiling and neighbour effects. */
  rotorAirflow: boolean
  /** Extra lift from moving through the air, and the loss of rotors behind others. Part of the rotor airflow, so it needs `rotorAirflow`. */
  forwardLift: boolean
  /** Copper heating of the PCB feed. Needs a board feed. */
  boardHeating: boolean
}
export const DETAILED_PHYSICS: DetailedPhysics = { escResponse: true, rotorAirflow: true, forwardLift: true, boardHeating: true }

/** ASSUMED: 3 ms of delay, 6 % armed idle, full rise in 50 ms, full fall in 29 ms. */
export const ESC_RESPONSE = { delayTicks: 3, idle: 0.06, risePerS: 20, fallPerS: 35 }

export interface RotorAero {
  radiusM: number
  advanceRatio?: 'apc-sf-10x4.7'
  pitchToDiameter?: number
  /** ASSUMED: solidity 0.125 and lift slope 5.73 /rad (0.91 of thin-aerofoil 2π). */
  blade: { solidity: number; liftSlopePerRad: number }
  dynamicInflow: true; descent: true; coaxial: true; ceiling: true; wall: true; interaction: true
  /** Left out when the user turns it off. */
  forwardFlight?: true
}

export interface BoardThermal { solvedTempC: number; ambientC: number; thermalResistanceKPerW: number; heatCapacityJPerK: number }

const lengthOf = (motor: MotorSlot, key: 'diameter' | 'pitch'): number | null => {
  const spec = motor.prop?.component?.specs[key]
  if (!spec || typeof spec.value !== 'number' || !('unit' in spec) || dimensionOf(spec.unit) !== 'length') return null
  const metres = toSI(spec.value, spec.unit)
  return Number.isFinite(metres) && metres > 0 ? metres : null
}

/** One propeller size for the whole aircraft, or undefined (the engine takes a single radius). */
export function rotorAero(motors: readonly MotorSlot[], forwardLift = true): RotorAero | undefined {
  const diameters = motors.map((m) => lengthOf(m, 'diameter'))
  const d = diameters[0]
  if (d == null || diameters.some((x) => x === null || Math.abs(x - d) > 1e-6)) return undefined
  const pitches = motors.map((m) => lengthOf(m, 'pitch'))
  const ratio = pitches[0] == null || pitches.some((p) => p === null || Math.abs(p - pitches[0]!) > 1e-6) ? null : pitches[0] / d
  return {
    radiusM: d / 2,
    // The engine scales the published 10x4.7 curve by pitch over diameter, within 0.2 to 1.5.
    ...(ratio !== null && ratio >= 0.2 && ratio <= 1.5 && { advanceRatio: 'apc-sf-10x4.7', pitchToDiameter: ratio }),
    blade: { solidity: 0.125, liftSlopePerRad: 5.73 },
    dynamicInflow: true, descent: true, coaxial: true, ceiling: true, wall: true, interaction: true,
    ...(forwardLift && { forwardFlight: true }),
  }
}

/**
 * Bare FR4 board of the given size cooled on both faces.
 * ASSUMED: 25 W/m²K. Laminate 1850 kg/m³ and 1100 J/kgK; copper is left out, so it heats a little early.
 */
export function boardThermal(sizeM: readonly [number, number, number], solvedTempC: number, ambientC: number): BoardThermal | undefined {
  const [thickness, width, length] = [...sizeM].sort((a, b) => a - b) as [number, number, number]
  if (!(thickness > 0) || !Number.isFinite(length) || !(ambientC >= -50 && ambientC <= 150)) return undefined
  // The board file's height includes its components. Take a 1.6 mm laminate unless thinner.
  const laminate = Math.min(thickness, 0.0016)
  return {
    solvedTempC, ambientC,
    thermalResistanceKPerW: 1 / (25 * 2 * width * length),
    heatCapacityJPerK: width * length * laminate * 1850 * 1100,
  }
}
