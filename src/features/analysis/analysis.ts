/**
 * Everything the Engineering Analysis page shows, derived from the saved assembly by the functions the
 * workshop, the electrical designer and the flight page already use. Nothing is calculated here: each field
 * is the result of one of those functions (named in its comment); this file only wires them together the way
 * the flight page does, so the page and its sources cannot disagree. Pure (no React, no IPC).
 */
import type { AssemblyDocument, FrameParams } from '../../../electron/ipc/contract'
import type { Component } from '../../../electron/ipc/component-fields'
import { projectedAreas, type AreaInput, type ProjectedAreas } from '../../domain/aero'
import type { PropulsionDefinition } from '../../domain/propulsion'
import { isUnit, toSI } from '../../domain/units'
import type { ArmInput } from '../../domain/vibration'
import { plateReach } from '../../three/frame-shapes'
import { areaInputs } from '../workshop/aero-input'
import { effectiveMass } from '../workshop/links'
import { motorSlots } from '../workshop/propulsion-input'
import { maxThrust } from '../flight/indicators'
import { runChecks, type Finding } from '../../domain/checks'
import { calculate, DEFAULT_LOAD_CASE, type ElectricalResult, type LoadCase } from '../../domain/electrical'
import { horizontalOffset, massFindings, principalAxes, type Vec3 } from '../../domain/mass'
import type { ReferenceDensity, ReadyItem } from '../../domain/propulsion'
import { wiringFindings, escOfMotor } from '../../domain/wiring'
import type { FrameGeometry } from '../../three/frame-geometry'
import { checkInput } from '../workshop/check-input'
import type { AssetBounds } from '../workshop/assembly-ops'
import type { ComponentIndex } from '../workshop/links'
import { massState, type MassState } from '../workshop/mass-input'
import { wiringParts } from '../workshop/wiring-input'
import { assemblyThrust, type Indicator, type MaxThrust } from '../flight/indicators'
import { conditionBlockers, conditionsOf, type FlightBlocker, type FlightConditions } from '../flight/readiness'

export interface MotorDensity {
  partId: string
  name: string
  /** `PairFit.referenceDensity`: the density the motor's thrust data was taken at, and where that comes from. */
  density: ReferenceDensity | null
}

export interface Analysis {
  /** `massState`: mass properties, motor thrust points and hover balance, as the workshop's Mass panel. */
  mass: MassState
  /** `horizontalOffset(com)`, metres; null while the CoM is unknown. */
  comOffsetM: number | null
  /** `massFindings` (the workshop adds them once the build has a part). */
  hoverFindings: Finding[]
  /** The user's hover-share margin the findings were judged with, in percent. */
  tolerancePct: number
  conditions: FlightConditions
  /** `airDensityFor`: null until the ambient altitude is entered. */
  airDensityKgM3: number | null
  /** `thrustIndicator`: the flight page's maximum T/W (4.5 solver, pack sag, air density of the flight). */
  thrust: Indicator
  /** `maxThrust`: the numbers behind the indicator (per motor, pack, total, T/W); null while the indicator is unknown. */
  maxThrust: MaxThrust | null
  /** `principalAxes` of the inertia tensor; null with the inertia. */
  principal: ReturnType<typeof principalAxes> | null
  motorDensities: MotorDensity[]
  /** `calculate` with the Electrical Designer's starting load case. */
  loadCase: LoadCase
  electrical: ElectricalResult
  /** `wiringFindings`: the electrical checks. */
  wiringFindings: Finding[]
  /** `runChecks`: the assembly checks the workshop's Checks panel lists. */
  assemblyFindings: Finding[]
  /** `readyToFly`: what the build still lacks before it can fly. */
  ready: ReadyItem[]
  /** `conditionBlockers`: the flight conditions still to enter. */
  conditionBlockers: FlightBlocker[]
  /** The frame's own parameters (metres), as entered in the workshop. */
  frame: FrameParams
  /** One row per motor mount: where its rotor turns and what drives it (aerodynamics and vibration inputs). */
  rotors: RotorData[]
  /** What the aerodynamics analyser needs besides the airframe and the rotors. */
  aero: AeroSpec
  /** `areaInputs` without the propellers: the solids the aerodynamics analyser rebuilds the airframe from. */
  airframe: AreaInput[]
  /** `projectedAreas` of the same solids (body drag areas per axis). */
  areas: ProjectedAreas
  /** The cantilever arms of the vibration analysis, one per motor mount. */
  arms: ArmInput[]
}

export interface RotorData {
  id: string
  number: number
  name: string
  /** Propeller hub (rotor centre), body axes, m; the motor top or mount without a propeller. */
  position: Vec3
  thrustAxis: Vec3
  spin: 'cw' | 'ccw'
  /** Arm angle from +X towards +Y, rad; motor tilt about the arm, rad. */
  armAngleRad: number
  tiltRad: number
  motorName: string | null
  propName: string | null
  propDiameterM: number | null
  propPitchM: number | null
  blades: number | null
  motorMassKg: number | null
  propMassKg: number | null
  /** `hoverBalance` thrust of this rotor, N. */
  hoverThrustN: number | null
  /** ω = √(T_hover / k_T'), k_T' scaled to the air density used (see `AeroSpec.airDensityFrom`), rad/s. */
  hoverOmegaRadS: number | null
  /** `maxThrust` at full throttle, at the same air density. */
  maxThrustN: number | null
  maxOmegaRadS: number | null
}

export interface AeroSpec {
  massKg: number | null
  /** Forward speed the drag and cruise power are worked out at (the analyser's tested 12 m/s by default). */
  speedMs: number
  propDiameterIn: number | null
  propPitchIn: number | null
  blades: number | null
  /** True when the rotors carry different propellers (the analyser takes one size: the first is used). */
  mixedProps: boolean
  /** Air density of the rotor speeds and of the analyser, kg/m³. */
  airDensityKgM3: number | null
  airDensityFrom: 'flight-conditions' | 'thrust-data' | null
  /** What is still needed before the analyser can run. */
  missing: string[]
}

export const DEFAULT_AERO_SPEED_MS = 12
const INCH = 0.0254

/** A quantity spec of a component in SI, or an integer spec as is; null when not stated. */
function specValue(c: Component | null, key: string): number | null {
  const s = c?.specs[key]
  if (!s || typeof s.value !== 'number') return null
  if ('unit' in s && typeof s.unit === 'string' && isUnit(s.unit)) return toSI(s.value, s.unit)
  return s.value
}

function rotorData(doc: AssemblyDocument, geo: FrameGeometry, components: ComponentIndex, mass: MassState, definition: PropulsionDefinition | null, air: number | null): { rotors: RotorData[]; airFrom: AeroSpec['airDensityFrom']; airUsed: number | null } {
  const slots = motorSlots(doc, geo, components)
  const ref = definition?.motors[0]?.referenceDensityKgM3 ?? null
  const airUsed = air ?? ref
  const airFrom = air !== null ? 'flight-conditions' : ref !== null ? 'thrust-data' : null
  const full = definition && airUsed !== null && mass.mp.totalMassKg > 0 ? maxThrust(definition, airUsed, mass.mp.totalMassKg) : null
  const rotors = geo.motors.map((mount, i): RotorData => {
    const slot = slots[i]!
    const input = mass.motors[i]
    const motorPart = slot.motor ? doc.parts.find((p) => p.id === slot.motor!.partId) : undefined
    const propPart = slot.prop ? doc.parts.find((p) => p.id === slot.prop!.partId) : undefined
    const prop = slot.prop?.component ?? null
    const def = definition?.motors.find((m) => m.partId === slot.partId)
    const hoverThrustN = mass.hover?.feasible ? mass.hover.thrustN[i] ?? null : null
    const kT = def && airUsed !== null ? def.thrustCoefNs2 * (airUsed / def.referenceDensityKgM3) : null
    const max = full?.motors.find((m) => m.partId === slot.partId)
    return {
      id: mount.id,
      number: mount.number,
      name: mount.name,
      position: input ? [...input.position] : [...mount.position],
      thrustAxis: input ? [...input.thrustAxis] : [0, 0, 1],
      spin: mount.spin,
      armAngleRad: mount.angle,
      tiltRad: mount.tilt,
      motorName: slot.motor?.component?.name ?? slot.motor?.name ?? null,
      propName: prop?.name ?? slot.prop?.name ?? null,
      propDiameterM: specValue(prop, 'diameter'),
      propPitchM: specValue(prop, 'pitch'),
      blades: specValue(prop, 'blades'),
      motorMassKg: motorPart ? effectiveMass(motorPart, components)?.valueKg ?? null : null,
      propMassKg: propPart ? effectiveMass(propPart, components)?.valueKg ?? null : null,
      hoverThrustN,
      hoverOmegaRadS: kT && hoverThrustN !== null && hoverThrustN > 0 ? Math.sqrt(hoverThrustN / kT) : null,
      maxThrustN: max && Number.isFinite(max.thrustN) ? max.thrustN : null,
      maxOmegaRadS: max && Number.isFinite(max.omegaRadS) ? max.omegaRadS : null,
    }
  })
  return { rotors, airFrom, airUsed }
}

function aeroSpec(rotors: RotorData[], mass: MassState, air: number | null, airFrom: AeroSpec['airDensityFrom']): AeroSpec {
  const withProp = rotors.filter((r) => r.propDiameterM !== null)
  const first = withProp[0]
  const missing: string[] = []
  if (mass.mp.totalMassKg <= 0) missing.push('Take-off mass: no part has a mass yet.')
  else if (mass.mp.missingMass.length > 0) missing.push(`Take-off mass is incomplete: no mass for ${mass.mp.missingMass.map((m) => m.name).join(', ')}.`)
  if (rotors.length < 3) missing.push('At least three rotors.')
  if (!first) missing.push('Propeller diameter: fit propellers to the motors and link them to library propellers that state a diameter.')
  else if (withProp.length < rotors.length) missing.push(`${rotors.length - withProp.length} motor mount${rotors.length - withProp.length === 1 ? ' has' : 's have'} no propeller with a stated diameter.`)
  const same = (a: number | null, b: number | null) => a === b || (a !== null && b !== null && Math.abs(a - b) < 1e-6)
  return {
    massKg: mass.mp.totalMassKg > 0 ? mass.mp.totalMassKg : null,
    speedMs: DEFAULT_AERO_SPEED_MS,
    propDiameterIn: first?.propDiameterM ? first.propDiameterM / INCH : null,
    propPitchIn: first?.propPitchM ? first.propPitchM / INCH : null,
    blades: first?.blades ?? null,
    mixedProps: withProp.some((r) => !same(r.propDiameterM, first!.propDiameterM) || !same(r.propPitchM, first!.propPitchM)),
    airDensityKgM3: air,
    airDensityFrom: airFrom,
    missing,
  }
}

function armInputs(doc: AssemblyDocument, geo: FrameGeometry, rotors: RotorData[]): ArmInput[] {
  const r = doc.frame.motorDiagonal / 2
  return geo.motors.map((mount, i) => {
    const rotor = rotors[i]!
    const tip = rotor.motorMassKg === null ? null : rotor.motorMassKg + (rotor.propMassKg ?? 0)
    return {
      id: `arm-${mount.number}`,
      name: `Arm ${mount.number} (${mount.name.toLowerCase()})`,
      lengthM: Math.max(0, r - plateReach(doc.frame.plateSize, mount.angle)),
      widthM: doc.frame.armWidth,
      thicknessM: doc.frame.armThickness,
      tipMassKg: tip,
      hoverOmegaRadS: rotor.hoverOmegaRadS,
      maxOmegaRadS: rotor.maxOmegaRadS,
      hoverThrustN: rotor.hoverThrustN,
      maxThrustN: rotor.maxThrustN,
      blades: rotor.blades,
    }
  })
}

export function analyse(doc: AssemblyDocument, geo: FrameGeometry, components: ComponentIndex, assets: AssetBounds, tolerancePct: number): Analysis {
  const mass = massState(doc, geo, components, assets)
  const { mp, motors, hover } = mass
  const conditions = conditionsOf(doc)
  const { indicator: thrust, numbers: maxThrustNumbers, propulsion, definition, air: airDensityKgM3 } = assemblyThrust(doc, geo, components, mass, conditions)
  const parts = wiringParts(doc, geo, components)
  const wires = doc.wires ?? []
  const { rotors, airFrom, airUsed } = rotorData(doc, geo, components, mass, definition, airDensityKgM3)
  const airframe = areaInputs(doc, geo, components, assets).filter((s) => !s.propeller)
  return {
    frame: doc.frame,
    rotors,
    aero: aeroSpec(rotors, mass, airUsed, airFrom),
    airframe,
    areas: projectedAreas(airframe),
    arms: armInputs(doc, geo, rotors),
    mass,
    comOffsetM: mp.com ? horizontalOffset(mp.com as Vec3) : null,
    hoverFindings: doc.parts.length > 0 ? massFindings(mp, motors, hover, tolerancePct) : [],
    tolerancePct,
    conditions,
    airDensityKgM3,
    thrust,
    maxThrust: maxThrustNumbers,
    principal: mp.inertia ? principalAxes(mp.inertia) : null,
    motorDensities: propulsion.motors.map((m) => ({ partId: m.slot.partId, name: m.slot.name, density: m.fit?.referenceDensity ?? null })),
    loadCase: DEFAULT_LOAD_CASE,
    electrical: calculate(parts, wires, DEFAULT_LOAD_CASE),
    wiringFindings: wiringFindings(parts, wires),
    assemblyFindings: runChecks({ ...checkInput(doc, geo, components), escOfMotor: escOfMotor(parts, wires) }),
    ready: propulsion.ready,
    conditionBlockers: conditionBlockers(conditions),
  }
}
