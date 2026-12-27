/**
 * The Engineering Analysis as one CSV file (format `blaze-analysis-csv`, version 1): a long ("tidy")
 * table with one value per row, so that a spreadsheet, another simulator or the aerodynamics analyser
 * (scripts/aero-analyser/blaze_aero.py) can each pivot what it needs.
 *
 * Columns: section, item, name, quantity, value, unit, source
 * - Units are SI unless `unit` says otherwise; body axes are x forward, y left, z up, origin at the
 *   frame centre, bottom of the arms.
 * - Sections: meta, frame, mass, inertia, aero_spec, rotor, airframe, body_drag, propulsion,
 *   electrical, vibration, finding, readiness.
 * - The analyser reads `aero_spec` (spec), `rotor` (x_m, y_m, z_m) and `airframe` (one closed solid per
 *   item: box half extents, cylinder radius and half height, or hull points, each placed by
 *   x_m/y_m/z_m and the quaternion qx..qw). Propellers are left out of `airframe`, as it asks.
 * Pure (no React, no IPC).
 */
import type { FrameType } from '../../../electron/ipc/contract'
import type { VibrationReport } from '../../domain/vibration'
import type { Analysis } from './analysis'

export const ANALYSIS_CSV_FORMAT = 'blaze-analysis-csv'
export const ANALYSIS_CSV_VERSION = 1
export const CSV_COLUMNS = ['section', 'item', 'name', 'quantity', 'value', 'unit', 'source'] as const

export type CsvValue = string | number | boolean | null | undefined
export type CsvRow = [section: string, item: string, name: string, quantity: string, value: CsvValue, unit?: string, source?: string]

const cell = (v: CsvValue): string => {
  if (v === null || v === undefined) return ''
  const s = typeof v === 'number' ? (Number.isFinite(v) ? String(Number(v.toPrecision(10))) : '') : String(v)
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toCsv(rows: readonly CsvRow[]): string {
  const lines = [CSV_COLUMNS.join(',')]
  for (const r of rows) lines.push([r[0], r[1], r[2], r[3], r[4], r[5] ?? '', r[6] ?? ''].map(cell).join(','))
  return lines.join('\r\n') + '\r\n'
}

export interface CsvContext {
  projectName: string
  frameType: FrameType
  appVersion?: string
  /** Forward speed for the aerodynamics spec, m/s (the Analysis page's choice; the default otherwise). */
  speedMs?: number
  vibration?: VibrationReport
  exportedAt?: string
}

const IN = 0.0254
const SRC = {
  frame: 'workshop frame parameters',
  mass: 'massProperties (src/domain/mass.ts)',
  hover: 'hoverBalance (src/domain/mass.ts)',
  shapes: 'areaInputs (src/features/workshop/aero-input.ts)',
  areas: 'projectedAreas (src/domain/aero.ts)',
  prop: 'linked propeller component',
  thrust: 'maxThrust (src/features/flight/indicators.ts)',
  electrical: 'calculate (src/domain/electrical.ts)',
  vibration: 'vibrationReport (src/domain/vibration.ts)',
}

export function analysisRows(a: Analysis, ctx: CsvContext): CsvRow[] {
  const rows: CsvRow[] = []
  const add = (...r: CsvRow) => rows.push(r)
  const { mp } = a.mass

  add('meta', 'file', 'File', 'format', ANALYSIS_CSV_FORMAT)
  add('meta', 'file', 'File', 'version', ANALYSIS_CSV_VERSION)
  add('meta', 'file', 'File', 'project', ctx.projectName)
  add('meta', 'file', 'File', 'frame_type', ctx.frameType)
  add('meta', 'file', 'File', 'axes', 'x forward, y left, z up; origin at the frame centre, bottom of the arms')
  add('meta', 'file', 'File', 'units', 'SI unless the unit column says otherwise')
  if (ctx.appVersion) add('meta', 'file', 'File', 'app_version', ctx.appVersion)
  if (ctx.exportedAt) add('meta', 'file', 'File', 'exported_at', ctx.exportedAt)

  // ---- Frame
  const f = a.frame
  add('frame', 'frame', 'Frame', 'motor_diagonal', f.motorDiagonal, 'm', SRC.frame)
  add('frame', 'frame', 'Frame', 'arm_width', f.armWidth, 'm', SRC.frame)
  add('frame', 'frame', 'Frame', 'arm_thickness', f.armThickness, 'm', SRC.frame)
  add('frame', 'frame', 'Frame', 'plate_size', f.plateSize, 'm', SRC.frame)
  add('frame', 'frame', 'Frame', 'plate_thickness', f.plateThickness ?? null, 'm', f.plateThickness === undefined ? 'one plate level with the arms' : SRC.frame)
  add('frame', 'frame', 'Frame', 'rotor_count', a.rotors.length)

  // ---- Mass and inertia
  add('mass', 'total', 'Take-off mass', 'mass', mp.totalMassKg, 'kg', SRC.mass)
  add('mass', 'total', 'Take-off mass', 'complete', mp.missingMass.length === 0)
  for (const m of mp.missingMass) add('mass', m.id, m.name, 'missing_mass', true)
  if (mp.com) (['x', 'y', 'z'] as const).forEach((k, i) => add('mass', 'com', 'Centre of mass', `com_${k}`, mp.com![i], 'm', SRC.mass))
  if (a.comOffsetM !== null) add('mass', 'com', 'Centre of mass', 'horizontal_offset', a.comOffsetM, 'm', SRC.mass)
  if (mp.inertia) {
    const names = ['ixx', 'iyy', 'izz', 'ixy', 'ixz', 'iyz']
    mp.inertia.forEach((v, i) => add('inertia', 'about_com', 'Inertia about the CoM, body axes', names[i]!, v, 'kg*m^2', SRC.mass))
  }
  a.principal?.moments.forEach((v, i) => {
    add('inertia', `principal_${i + 1}`, `Principal moment ${i + 1}`, 'moment', v, 'kg*m^2', 'principalAxes')
    const ax = a.principal!.axes[i]!
    ;(['x', 'y', 'z'] as const).forEach((k, j) => add('inertia', `principal_${i + 1}`, `Principal moment ${i + 1}`, `axis_${k}`, ax[j]))
  })

  // ---- The aerodynamics analyser's spec
  const s = a.aero
  add('aero_spec', 'spec', 'Analyser spec', 'mass_kg', s.massKg, 'kg', SRC.mass)
  add('aero_spec', 'spec', 'Analyser spec', 'speed_ms', ctx.speedMs ?? s.speedMs, 'm/s', 'chosen forward speed')
  add('aero_spec', 'spec', 'Analyser spec', 'prop_diameter_in', s.propDiameterIn, 'in', SRC.prop)
  add('aero_spec', 'spec', 'Analyser spec', 'prop_pitch_in', s.propPitchIn, 'in', SRC.prop)
  add('aero_spec', 'spec', 'Analyser spec', 'prop_blades', s.blades, '', SRC.prop)
  add('aero_spec', 'spec', 'Analyser spec', 'mixed_props', s.mixedProps)
  add('aero_spec', 'spec', 'Analyser spec', 'air_density_kg_m3', s.airDensityKgM3, 'kg/m^3', s.airDensityFrom ?? 'not known')
  add('aero_spec', 'spec', 'Analyser spec', 'ready', s.missing.length === 0)
  s.missing.forEach((m, i) => add('aero_spec', `missing_${i + 1}`, 'Still needed', 'missing', m))

  // ---- Rotors
  for (const r of a.rotors) {
    const n = `Motor ${r.number} (${r.name})`
    ;(['x', 'y', 'z'] as const).forEach((k, i) => add('rotor', r.id, n, `${k}_m`, r.position[i], 'm', 'propeller hub (motorInputs)'))
    ;(['x', 'y', 'z'] as const).forEach((k, i) => add('rotor', r.id, n, `axis_${k}`, r.thrustAxis[i]))
    add('rotor', r.id, n, 'spin', r.spin)
    add('rotor', r.id, n, 'arm_angle', r.armAngleRad, 'rad')
    add('rotor', r.id, n, 'tilt', r.tiltRad, 'rad')
    add('rotor', r.id, n, 'motor', r.motorName)
    add('rotor', r.id, n, 'propeller', r.propName)
    add('rotor', r.id, n, 'prop_diameter', r.propDiameterM, 'm', SRC.prop)
    add('rotor', r.id, n, 'prop_diameter_in', r.propDiameterM === null ? null : r.propDiameterM / IN, 'in', SRC.prop)
    add('rotor', r.id, n, 'prop_pitch', r.propPitchM, 'm', SRC.prop)
    add('rotor', r.id, n, 'prop_pitch_in', r.propPitchM === null ? null : r.propPitchM / IN, 'in', SRC.prop)
    add('rotor', r.id, n, 'blades', r.blades, '', SRC.prop)
    add('rotor', r.id, n, 'motor_mass', r.motorMassKg, 'kg')
    add('rotor', r.id, n, 'prop_mass', r.propMassKg, 'kg')
    add('rotor', r.id, n, 'hover_thrust', r.hoverThrustN, 'N', SRC.hover)
    add('rotor', r.id, n, 'hover_speed', r.hoverOmegaRadS, 'rad/s', 'sqrt(T_hover / k_T)')
    add('rotor', r.id, n, 'hover_speed_rpm', r.hoverOmegaRadS === null ? null : (r.hoverOmegaRadS * 60) / (2 * Math.PI), 'rpm')
    add('rotor', r.id, n, 'max_thrust', r.maxThrustN, 'N', SRC.thrust)
    add('rotor', r.id, n, 'max_speed', r.maxOmegaRadS, 'rad/s', SRC.thrust)
    add('rotor', r.id, n, 'max_speed_rpm', r.maxOmegaRadS === null ? null : (r.maxOmegaRadS * 60) / (2 * Math.PI), 'rpm')
  }

  // ---- Airframe solids
  for (const b of a.airframe) {
    const sh = b.shape
    add('airframe', b.id, b.id, 'shape', sh.type, '', SRC.shapes)
    ;(['x', 'y', 'z'] as const).forEach((k, i) => add('airframe', b.id, b.id, `${k}_m`, b.position[i], 'm'))
    ;(['qx', 'qy', 'qz', 'qw'] as const).forEach((k, i) => add('airframe', b.id, b.id, k, b.quaternion[i]))
    if (sh.type === 'box') (['x', 'y', 'z'] as const).forEach((k, i) => add('airframe', b.id, b.id, `half_${k}_m`, sh.halfExtents[i], 'm'))
    else if (sh.type === 'cylinder') {
      add('airframe', b.id, b.id, 'radius_m', sh.radius, 'm')
      add('airframe', b.id, b.id, 'half_height_m', sh.halfHeight, 'm', 'along the solid\'s local z')
    } else add('airframe', b.id, b.id, 'points_m', sh.points.map((p) => p.map((v) => Number(v.toPrecision(7))).join(' ')).join('; '), 'm', 'convex hull points, local axes')
  }

  // ---- Body drag
  ;(['x', 'y', 'z'] as const).forEach((k, i) => {
    add('body_drag', `axis_${k}`, `Body ${k} axis`, 'projected_area', a.areas.area[i], 'm^2', SRC.areas)
    add('body_drag', `axis_${k}`, `Body ${k} axis`, 'area_error', a.areas.error[i], 'm^2', SRC.areas)
  })

  // ---- Propulsion
  add('propulsion', 'air', 'Flight air density', 'density', a.airDensityKgM3, 'kg/m^3', 'airDensityFor')
  add('propulsion', 'thrust', 'Thrust indicator', 'state', a.thrust.state)
  add('propulsion', 'thrust', 'Thrust indicator', 'detail', a.thrust.detail)
  if (a.maxThrust) {
    add('propulsion', 'full_throttle', 'Full throttle', 'thrust_to_weight', a.maxThrust.thrustToWeight, '', SRC.thrust)
    add('propulsion', 'full_throttle', 'Full throttle', 'total_thrust', a.maxThrust.totalThrustN, 'N', SRC.thrust)
    add('propulsion', 'full_throttle', 'Full throttle', 'pack_voltage', a.maxThrust.packVoltageV, 'V', SRC.thrust)
    add('propulsion', 'full_throttle', 'Full throttle', 'pack_current', a.maxThrust.packCurrentA, 'A', SRC.thrust)
  }
  for (const m of a.motorDensities) add('propulsion', m.partId, m.name, 'reference_density', m.density?.kgM3 ?? null, 'kg/m^3', m.density?.source ?? 'not stated')
  if (a.mass.hover) {
    add('propulsion', 'hover', 'Hover balance', 'feasible', a.mass.hover.feasible)
    if (a.mass.hover.feasible) a.mass.hover.share.forEach((v, i) => add('propulsion', 'hover', 'Hover balance', `share_motor_${i + 1}`, v, '', SRC.hover))
    else add('propulsion', 'hover', 'Hover balance', 'reason', a.mass.hover.reason)
  }

  // ---- Electrical
  const e = a.electrical
  if (e.battery) {
    const calc = (q: string, c: { value: number | null; reason?: string }, unit: string) => add('electrical', 'battery', e.battery!.name, q, c.value, unit, c.value === null ? c.reason : SRC.electrical)
    calc('open_circuit_voltage', e.battery.openCircuit, 'V')
    calc('current', e.battery.current, 'A')
    calc('terminal_voltage', e.battery.terminal, 'V')
    calc('total_loss', e.totalLoss, 'W')
  } else add('electrical', 'battery', 'Battery', 'problem', e.problem ?? 'no battery in the wiring')
  e.ratings.forEach((x, i) => {
    add('electrical', `rating_${i + 1}`, `${x.name} · ${x.what}`, 'current', x.current.value, 'A')
    add('electrical', `rating_${i + 1}`, `${x.name} · ${x.what}`, 'rated', x.rated.value, 'A')
    add('electrical', `rating_${i + 1}`, `${x.name} · ${x.what}`, 'within', x.within)
  })

  // ---- Vibration
  if (ctx.vibration) {
    const v = ctx.vibration
    add('vibration', 'material', v.material.label, 'modulus', v.material.modulusPa.value, 'Pa', `range ${v.material.modulusPa.low}–${v.material.modulusPa.high}`)
    add('vibration', 'material', v.material.label, 'density', v.material.densityKgM3, 'kg/m^3')
    add('vibration', 'material', v.material.label, 'strength', v.material.strengthPa.value, 'Pa', `range ${v.material.strengthPa.low}–${v.material.strengthPa.high}`)
    add('vibration', 'overall', 'Overall', 'rating', v.overall, '', SRC.vibration)
    for (const arm of v.arms) {
      add('vibration', arm.id, arm.name, 'free_length', arm.input.lengthM, 'm')
      add('vibration', arm.id, arm.name, 'tip_mass', arm.input.tipMassKg, 'kg')
      add('vibration', arm.id, arm.name, 'arm_mass', arm.armMassKg, 'kg')
      add('vibration', arm.id, arm.name, 'stiffness_vertical', arm.stiffness.verticalNPerM, 'N/m')
      add('vibration', arm.id, arm.name, 'stiffness_lateral', arm.stiffness.lateralNPerM, 'N/m')
      add('vibration', arm.id, arm.name, 'hover_1p', arm.excitation.hover1PHz, 'Hz')
      add('vibration', arm.id, arm.name, 'max_1p', arm.excitation.max1PHz, 'Hz')
      add('vibration', arm.id, arm.name, 'hover_blade_pass', arm.excitation.hoverBPHz, 'Hz')
      add('vibration', arm.id, arm.name, 'max_blade_pass', arm.excitation.maxBPHz, 'Hz')
      for (const m of arm.modes) {
        add('vibration', arm.id, arm.name, `${m.mode}_frequency`, m.frequencyHz.value, 'Hz', `range ${m.frequencyHz.low.toFixed(1)}–${m.frequencyHz.high.toFixed(1)}`)
        add('vibration', arm.id, arm.name, `${m.mode}_rating`, m.rating, '', m.why)
      }
      add('vibration', arm.id, arm.name, 'hover_tip_deflection', arm.static.hoverDeflectionMm, 'mm')
      add('vibration', arm.id, arm.name, 'max_tip_deflection', arm.static.maxDeflectionMm, 'mm')
      add('vibration', arm.id, arm.name, 'max_root_stress', arm.static.maxStressMPa, 'MPa')
      add('vibration', arm.id, arm.name, 'safety_factor', arm.static.safetyFactor?.value ?? null)
    }
  }

  // ---- Findings and readiness
  for (const x of [...a.hoverFindings, ...a.wiringFindings, ...a.assemblyFindings]) add('finding', x.id, x.rule, x.severity, x.message)
  for (const r of a.ready) add('readiness', r.id, r.label, 'missing', r.detail)
  for (const r of a.conditionBlockers) add('readiness', r.id, r.label, 'missing', r.detail)
  return rows
}

export const analysisCsv = (a: Analysis, ctx: CsvContext) => toCsv(analysisRows(a, ctx))
