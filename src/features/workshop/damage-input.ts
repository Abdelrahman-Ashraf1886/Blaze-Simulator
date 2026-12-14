/**
 * Builds the engine's `DamageConfig` block and a human-readable list of every estimate
 * it relied on, from the assembly, frame geometry and linked library components.
 *
 * Geometry and part placement come from `mass-input.ts` (`massBodies`, `frameBoxes`,
 * `motorInputs`), and fallback material, fastener and ESC numbers come from
 * `src/domain/damage-materials.ts` (`documentation/validation/damage-sources.md`).
 * Pure: no React, no DOM, no randomness.
 */
import type {
  Component,
  Provenance,
  QuantityValue,
  SpecSource,
  SpecValue,
  TableValue,
} from '../../../electron/ipc/component-fields'
import type {
  ArmDamage,
  AssemblyDocument,
  AssemblyPart,
  BladeStation,
  DamageConfig,
  EscDamage,
  PartDamage,
  PropellerDamage,
  Sourced,
  ValueSource,
} from '../../../electron/ipc/contract'
import {
  AM32_DESYNC_DECEL_RAD_PER_S2,
  AM32_DESYNC_THROTTLE_FACTOR,
  AM32_STALL_BOOST_MAX,
  AM32_STALL_SPEED_FRACTION,
  BLADE_HUB_RADIUS_FRACTION,
  CATALOG_BLADE_TABLES,
  CFRP_LAMINATE_DENSITY_KG_M3,
  CFRP_PLATE_FLEXURAL_MODULUS_PA,
  CFRP_PLATE_FLEXURAL_STRENGTH_PA,
  CFRP_PROPELLER_FLEXURAL_STRENGTH_PA,
  FOAM_TAPE_SHEAR_STRENGTH_PA,
  KIND_DEFAULT_ATTACHMENT,
  LIPO_CONTACT_STIFFNESS_N_PER_M,
  LIPO_CRUSH_FORCE_N,
  NYLON_SCREW_HOLDING_FORCE_N,
  PA6_GF30_DENSITY_KG_M3,
  PA6_GF30_FLEXURAL_MODULUS_PA,
  PA6_GF30_FLEXURAL_STRENGTH_PA,
  PCB_STACK_CONTACT_STIFFNESS_N_PER_M,
  STEEL_SCREW_HOLDING_FORCE_N,
  STRAP_SHEAR_STRENGTH_PA,
  UNCONFIRMED_NYLON_PROP_MATERIAL,
  nearestBladeTable,
  scaleBladeStations,
  type MountedPartKind,
  type ScrewSize,
} from '../../domain/damage-materials'
import { dimensionOf, isUnit, toSI, type Dimension, type Unit } from '../../domain/units'
import { otherEnd, portsOf, wireIndex } from '../../domain/wiring'
import type { FrameGeometry } from '../../three/frame-geometry'
import { shapeExtent, type AssetBounds } from './assembly-ops'
import { effectiveShape, linkedComponent, type ComponentIndex } from './links'
import { FRAME_BODY_ID, frameBoxes, massBodies, motorInputs } from './mass-input'
import { wiringParts } from './wiring-input'

const DEFAULT_STRAP_WIDTH_M = 0.02 // 20 mm battery strap (src/features/projects/preset-definitions.ts)
const FALLBACK_CONTACT_AREA_M2 = 1e-4 // 1 cm² fallback when an imported model asset's bounds are unavailable

function specToValueSource(source: SpecSource): ValueSource {
  return source === 'measured' ? 'measured' : 'stated'
}

function specNote(label: string, ownerName: string, spec: Provenance): string {
  const ref = spec.reference?.url ?? spec.reference?.document
  return [`${ownerName} ${label} (${spec.source})`, ref, spec.reference?.locator, spec.condition].filter(Boolean).join(' · ')
}

function quantityOf(spec: SpecValue | undefined, dimension: Dimension): QuantityValue | null {
  if (!spec || typeof spec.value !== 'number' || !('unit' in spec) || typeof spec.unit !== 'string') return null
  if (!isUnit(spec.unit) || dimensionOf(spec.unit) !== dimension || !Number.isFinite(spec.value)) return null
  return spec as QuantityValue
}

function tableOf(spec: SpecValue | undefined): TableValue | null {
  return spec && typeof spec.value === 'object' && spec.value !== null && 'rows' in spec.value ? (spec as TableValue) : null
}

function parseBladeStations(spec: SpecValue | undefined): BladeStation[] | null {
  const table = tableOf(spec)
  if (!table) return null
  const rUnit = table.value.units.r
  const areaUnit = table.value.units.area
  if (!rUnit || !isUnit(rUnit) || dimensionOf(rUnit) !== 'length') return null
  if (!areaUnit || !isUnit(areaUnit) || dimensionOf(areaUnit) !== 'area') return null
  const parsed: BladeStation[] = []
  for (const row of table.value.rows) {
    const r = row.r
    const area = row.area
    const iMm4 = row.secondMomentMm4
    const zMm3 = row.sectionModulusMm3
    if (typeof r !== 'number' || typeof area !== 'number' || typeof iMm4 !== 'number' || typeof zMm3 !== 'number') continue
    const rM = toSI(r, rUnit)
    const areaM2 = toSI(area, areaUnit)
    const secondMomentM4 = iMm4 * 1e-12
    const sectionModulusM3 = zMm3 * 1e-9
    if (rM > 0 && areaM2 > 0 && secondMomentM4 > 0 && sectionModulusM3 > 0) {
      parsed.push({ rM, areaM2, secondMomentM4, sectionModulusM3 })
    }
  }
  parsed.sort((a, b) => a.rM - b.rM)
  const strictlyIncreasing = parsed.filter((st, idx) => idx === 0 || st.rM > parsed[idx - 1]!.rM)
  return strictlyIncreasing.length > 0 ? strictlyIncreasing : null
}

function propellerMaterials(prop: AssemblyPart, c: Component | null, estimates: string[]): {
  densityKgM3: Sourced
  modulusPa: Sourced
  strengthPa: Sourced
} {
  const materialText = typeof c?.specs.material?.value === 'string' ? c.specs.material.value : ''
  let densityKgM3: Sourced
  let modulusPa: Sourced
  let strengthPa: Sourced

  if (/\bcf\b|carbon/i.test(materialText)) {
    densityKgM3 = { ...CFRP_LAMINATE_DENSITY_KG_M3 }
    modulusPa = { ...CFRP_PLATE_FLEXURAL_MODULUS_PA }
    strengthPa = { ...CFRP_PROPELLER_FLEXURAL_STRENGTH_PA }
  } else if (/pa6|pa66|gf30|glass.*nylon|nylon.*glass/i.test(materialText)) {
    densityKgM3 = { ...PA6_GF30_DENSITY_KG_M3 }
    modulusPa = { ...PA6_GF30_FLEXURAL_MODULUS_PA }
    strengthPa = { ...PA6_GF30_FLEXURAL_STRENGTH_PA }
  } else {
    densityKgM3 = { ...UNCONFIRMED_NYLON_PROP_MATERIAL.densityKgM3 }
    modulusPa = { ...UNCONFIRMED_NYLON_PROP_MATERIAL.modulusPa }
    strengthPa = { ...UNCONFIRMED_NYLON_PROP_MATERIAL.strengthPa }
  }

  const modSpec = quantityOf(c?.specs.elasticModulus, 'pressure')
  if (modSpec) {
    const v = toSI(modSpec.value, modSpec.unit)
    if (v > 0) modulusPa = { value: v, source: specToValueSource(modSpec.source), note: specNote('elastic modulus', c?.name ?? prop.name, modSpec) }
  }

  const strSpec = quantityOf(c?.specs.flexuralStrength, 'pressure')
  if (strSpec) {
    const v = toSI(strSpec.value, strSpec.unit)
    if (v > 0) strengthPa = { value: v, source: specToValueSource(strSpec.source), note: specNote('flexural strength', c?.name ?? prop.name, strSpec) }
  }

  const label = c?.name ?? prop.name
  if (densityKgM3.source === 'estimate') estimates.push(`${label}: blade density ${densityKgM3.value} kg/m³ (PA6-GF30 stand-in, estimate)`)
  if (modulusPa.source === 'estimate') estimates.push(`${label}: blade flexural modulus ${modulusPa.value / 1e9} GPa (estimate)`)
  if (strengthPa.source === 'estimate') estimates.push(`${label}: blade flexural strength ${strengthPa.value / 1e6} MPa (estimate)`)

  return { densityKgM3, modulusPa, strengthPa }
}

function buildPropellerDamage(
  prop: AssemblyPart,
  motorIndex: number,
  c: Component | null,
  tipRadiusM: number,
  estimates: string[],
): PropellerDamage {
  const bladesSpec = c?.specs.blades
  let blades = 2
  if (bladesSpec && typeof bladesSpec.value === 'number' && Number.isFinite(bladesSpec.value) && bladesSpec.value >= 1) {
    blades = Math.round(bladesSpec.value)
  } else if (!c || !Object.hasOwn(CATALOG_BLADE_TABLES, c.id)) {
    estimates.push(`${prop.name}: blade count not stated, assumed 2 blades (estimate)`)
  }

  const { densityKgM3, modulusPa, strengthPa } = propellerMaterials(prop, c, estimates)

  let stations = parseBladeStations(c?.specs.bladeStations)
  if (!stations) {
    const catalog = c ? CATALOG_BLADE_TABLES[c.id] : undefined
    if (catalog && Math.abs(tipRadiusM - catalog.tipRadiusM) <= 1e-6) {
      stations = catalog.stations.map((st) => ({ ...st }))
    } else {
      const ref = catalog ?? nearestBladeTable(tipRadiusM)
      const scale = tipRadiusM / ref.tipRadiusM
      stations = scaleBladeStations(ref.stations, scale)
      const dMm = Math.round(tipRadiusM * 2000 * 10) / 10
      const refDMm = Math.round(ref.tipRadiusM * 2000 * 10) / 10
      const scaleMsg = `blade stations scaled by diameter (${dMm} mm / ${refDMm} mm) from ${ref.name} (${ref.note})`
      estimates.push(`${prop.name}: ${scaleMsg}`)
      strengthPa.note = `${strengthPa.note}; ${scaleMsg}`
      modulusPa.note = `${modulusPa.note}; ${scaleMsg}`
    }
  }

  const hubRadiusM = Math.min(BLADE_HUB_RADIUS_FRACTION * tipRadiusM, stations[0]!.rM * 0.9, tipRadiusM * 0.5)

  return {
    partId: prop.id,
    motorIndex,
    blades,
    hubRadiusM,
    tipRadiusM,
    densityKgM3,
    modulusPa,
    strengthPa,
    stations,
  }
}

function screwSizeOf(c: Component | null): ScrewSize {
  const pattern = typeof c?.specs.mountPattern?.value === 'string' ? c.specs.mountPattern.value : ''
  if (/\bM2\.5\b/i.test(pattern)) return 'M2.5'
  if (/\bM2\b/i.test(pattern)) return 'M2'
  return 'M3'
}

function buildPartDamage(
  part: AssemblyPart,
  kind: MountedPartKind,
  c: Component | null,
  components: ComponentIndex,
  assets: AssetBounds,
  estimates: string[],
): PartDamage {
  const defaults = KIND_DEFAULT_ATTACHMENT[kind]
  const usedDefaultAttachment = part.attachment === undefined
  const attachment = part.attachment ?? defaults.attachment
  const fasteners = part.fasteners ?? defaults.fasteners
  const shape = effectiveShape(part, components)
  const extent = shapeExtent(shape, assets)
  const defaultSuffix = usedDefaultAttachment ? `; kind '${kind}' default attachment '${attachment}'` : ''

  let holdingForceN: Sourced
  switch (attachment) {
    case 'screws': {
      const size = screwSizeOf(c)
      const per = STEEL_SCREW_HOLDING_FORCE_N[size]
      holdingForceN = {
        value: per.value * fasteners,
        low: per.low! * fasteners,
        high: per.high! * fasteners,
        source: 'estimate',
        note: `${per.note} × ${fasteners} fastener(s)${defaultSuffix}`,
      }
      break
    }
    case 'standoffs': {
      const size = screwSizeOf(c)
      const per = NYLON_SCREW_HOLDING_FORCE_N[size]
      holdingForceN = {
        value: per.value * fasteners,
        low: per.low! * fasteners,
        high: per.high! * fasteners,
        source: 'estimate',
        note: `${per.note} × ${fasteners} standoff(s)${defaultSuffix}`,
      }
      break
    }
    case 'strap': {
      const areaM2 =
        extent && extent[0] > 0 && extent[1] > 0
          ? Math.min(DEFAULT_STRAP_WIDTH_M, Math.max(extent[0], extent[1])) * Math.min(extent[0], extent[1]) * fasteners
          : FALLBACK_CONTACT_AREA_M2 * fasteners
      holdingForceN = {
        value: STRAP_SHEAR_STRENGTH_PA.value * areaM2,
        low: STRAP_SHEAR_STRENGTH_PA.low! * areaM2,
        high: STRAP_SHEAR_STRENGTH_PA.high! * areaM2,
        source: 'estimate',
        note: `${STRAP_SHEAR_STRENGTH_PA.note} × ${(areaM2 * 1e4).toFixed(2)} cm² overlap (${fasteners} strap(s))${defaultSuffix}`,
      }
      break
    }
    case 'tape': {
      const baseAreaM2 =
        shape.type === 'cylinder' && shape.radius > 0
          ? Math.PI * shape.radius * shape.radius
          : extent && extent[0] > 0 && extent[1] > 0
            ? extent[0] * extent[1]
            : FALLBACK_CONTACT_AREA_M2
      holdingForceN = {
        value: FOAM_TAPE_SHEAR_STRENGTH_PA.value * baseAreaM2,
        low: FOAM_TAPE_SHEAR_STRENGTH_PA.low! * baseAreaM2,
        high: FOAM_TAPE_SHEAR_STRENGTH_PA.high! * baseAreaM2,
        source: 'estimate',
        note: `${FOAM_TAPE_SHEAR_STRENGTH_PA.note} × ${(baseAreaM2 * 1e4).toFixed(2)} cm² footprint${defaultSuffix}`,
      }
      break
    }
    case 'pressFit': {
      const count = part.fasteners ?? 1
      const per = NYLON_SCREW_HOLDING_FORCE_N.M2
      holdingForceN = {
        value: per.value * count,
        low: per.low! * count,
        high: per.high! * count,
        source: 'estimate',
        note: `Press-fit stand-in using ${per.note} × ${count}${defaultSuffix}`,
      }
      break
    }
  }

  if (usedDefaultAttachment) {
    estimates.push(`${part.name} (${part.id}): attachment not set, using ${kind} default '${attachment}' (${Math.round(holdingForceN.value)} N, estimate)`)
  } else {
    estimates.push(`${part.name} (${part.id}): '${attachment}' holding force ${Math.round(holdingForceN.value)} N (estimate)`)
  }

  const isBattery = kind === 'battery' || c?.category === 'battery'
  const contactStiffnessNPerM = isBattery
    ? { ...LIPO_CONTACT_STIFFNESS_N_PER_M }
    : { ...PCB_STACK_CONTACT_STIFFNESS_N_PER_M }
  estimates.push(
    isBattery
      ? 'Battery contact stiffness 50 N/mm and crush hazard 2000 N (estimates)'
      : 'Mounted part PCB/standoff contact stiffness 300 N/mm (estimate)',
  )

  return {
    partId: part.id,
    holdingForceN,
    contactStiffnessNPerM,
    ...(isBattery ? { hazardForceN: { ...LIPO_CRUSH_FORCE_N } } : {}),
  }
}

function supplyVoltageV(doc: AssemblyDocument, components: ComponentIndex): number | null {
  const battery = doc.parts.find((p) => p.kind === 'battery')
  const c = battery ? linkedComponent(battery, components) : null
  if (!c) return null
  const packV = quantityOf(c.specs.packVoltageNominal, 'voltage')
  if (packV) {
    const v = toSI(packV.value, packV.unit)
    if (v > 0) return v
  }
  const series = c.specs.series && typeof c.specs.series.value === 'number' ? c.specs.series.value : null
  const cellV = quantityOf(c.specs.cellVoltageNominal, 'voltage')
  if (series && series > 0 && cellV) {
    const v = series * toSI(cellV.value, cellV.unit)
    if (v > 0) return v
  }
  return null
}

function tableMaxOmegaRadPerS(c: Component | null, key: 'thrustTable' | 'performanceTable'): number | null {
  const table = tableOf(c?.specs[key])
  const unit = table?.value.units.rpm as Unit | undefined
  if (!table || !unit || !isUnit(unit) || dimensionOf(unit) !== 'angularSpeed') return null
  let max = 0
  for (const row of table.value.rows) {
    if (typeof row.rpm === 'number' && Number.isFinite(row.rpm)) {
      max = Math.max(max, toSI(row.rpm, unit))
    }
  }
  return max > 0 ? max : null
}

function slotMaxOmegaRadPerS(motorComp: Component | null, propComp: Component | null, voltageV: number | null): number {
  const kv = quantityOf(motorComp?.specs.kv, 'kv')
  if (kv && voltageV !== null && voltageV > 0) {
    const omega = toSI(kv.value, kv.unit) * voltageV
    if (omega > 0) return omega
  }
  return tableMaxOmegaRadPerS(motorComp, 'thrustTable') ?? tableMaxOmegaRadPerS(propComp, 'performanceTable') ?? 0
}

function buildEscDamage(
  motorIndex: number,
  escComp: Component | null,
  escLabel: string,
  maxOmegaRadPerS: number,
  estimates: string[],
): EscDamage {
  const stallSpec = quantityOf(escComp?.specs.stallSpeed, 'angularSpeed')
  let stallSpeedRadPerS: Sourced
  if (stallSpec) {
    stallSpeedRadPerS = {
      value: toSI(stallSpec.value, stallSpec.unit),
      source: specToValueSource(stallSpec.source),
      note: specNote('stall protection speed', escLabel, stallSpec),
    }
  } else {
    stallSpeedRadPerS = {
      value: maxOmegaRadPerS * AM32_STALL_SPEED_FRACTION.value,
      low: maxOmegaRadPerS * AM32_STALL_SPEED_FRACTION.low!,
      high: maxOmegaRadPerS * AM32_STALL_SPEED_FRACTION.high!,
      source: 'estimate',
      note: `${AM32_STALL_SPEED_FRACTION.note}; max slot speed ${Math.round(maxOmegaRadPerS * 10) / 10} rad/s`,
    }
    estimates.push(`${escLabel}: AM32 stall protection speed 10 % of max speed (estimate)`)
  }

  const boostSpec = quantityOf(escComp?.specs.stallBoostMax, 'dimensionless')
  const boostVal = boostSpec ? toSI(boostSpec.value, boostSpec.unit) : null
  let stallBoostMax: Sourced
  if (boostSpec && boostVal !== null && boostVal >= 0 && boostVal <= 1) {
    stallBoostMax = {
      value: boostVal,
      source: specToValueSource(boostSpec.source),
      note: specNote('stall boost max', escLabel, boostSpec),
    }
  } else {
    stallBoostMax = { ...AM32_STALL_BOOST_MAX }
    estimates.push(`${escLabel}: AM32 stall duty boost ${AM32_STALL_BOOST_MAX.value} (estimate)`)
  }

  const decelSpec = quantityOf(escComp?.specs.desyncDecelRadPerS2, 'dimensionless')
  const decelVal = decelSpec ? toSI(decelSpec.value, decelSpec.unit) : null
  let desyncDecelRadPerS2: Sourced
  if (decelSpec && decelVal !== null && decelVal > 0) {
    desyncDecelRadPerS2 = {
      value: decelVal,
      source: specToValueSource(decelSpec.source),
      note: specNote('desync deceleration', escLabel, decelSpec),
    }
  } else {
    desyncDecelRadPerS2 = { ...AM32_DESYNC_DECEL_RAD_PER_S2 }
    estimates.push(`${escLabel}: desync deceleration ${AM32_DESYNC_DECEL_RAD_PER_S2.value} rad/s² (estimate)`)
  }

  const factorSpec = quantityOf(escComp?.specs.desyncThrottleFactor, 'dimensionless')
  const factorVal = factorSpec ? toSI(factorSpec.value, factorSpec.unit) : null
  let desyncThrottleFactor: Sourced
  if (factorSpec && factorVal !== null && factorVal >= 0 && factorVal <= 1) {
    desyncThrottleFactor = {
      value: factorVal,
      source: specToValueSource(factorSpec.source),
      note: specNote('desync throttle factor', escLabel, factorSpec),
    }
  } else {
    desyncThrottleFactor = { ...AM32_DESYNC_THROTTLE_FACTOR }
    estimates.push(`${escLabel}: AM32 desync throttle factor ${AM32_DESYNC_THROTTLE_FACTOR.value} (estimate)`)
  }

  return {
    motorIndex,
    firmware: 'am32',
    stallSpeedRadPerS,
    stallBoostMax,
    desyncDecelRadPerS2,
    desyncThrottleFactor,
  }
}

export function damageConfig(
  doc: AssemblyDocument,
  geo: FrameGeometry,
  components: ComponentIndex,
  assets: AssetBounds = {},
): { config: DamageConfig; estimates: string[] } {
  const estimates: string[] = []
  const bodies = massBodies(doc, geo, components, assets)
  const bodyById = new Map(bodies.map((b) => [b.id, b]))
  const boxes = frameBoxes(geo, doc.frame.plateSize, doc.frame.armWidth, doc.frame.armThickness, doc.frame.plateThickness ?? 0)
  const motors = motorInputs(doc, geo, components, assets)
  const voltageV = supplyVoltageV(doc, components)

  const escParts = doc.parts.filter((p) => (linkedComponent(p, components)?.category ?? p.kind) === 'esc')
  const escPartById = new Map(escParts.map((p) => [p.id, p]))
  const escPhasePorts = new Map(
    wiringParts(doc, geo, components)
      .filter((p) => (p.component?.category ?? p.kind) === 'esc')
      .map((p) => [p.id, new Set(portsOf(p).filter((port) => port.kind === 'phases').map((port) => port.id))]),
  )
  const wiresAt = wireIndex(doc.wires ?? [])

  const propellers: PropellerDamage[] = []
  const escs: EscDamage[] = []

  geo.motors.forEach((mount, motorIndex) => {
    const motorPartId = motors[motorIndex]?.partId
    const motor = motorPartId ? doc.parts.find((p) => p.id === motorPartId && p.kind === 'motor') : undefined
    const prop =
      (motor && doc.parts.find((p) => p.kind === 'propeller' && p.parentId === motor.id))
      ?? doc.parts.find((p) => p.kind === 'propeller' && p.parentId === null && p.mountId === mount.id)
    const motorComp = motor ? linkedComponent(motor, components) : null
    const propComp = prop ? linkedComponent(prop, components) : null

    if (prop) {
      const bodyShape = bodyById.get(prop.id)?.shape
      const extent = shapeExtent(effectiveShape(prop, components), assets)
      const tipRadiusM =
        bodyShape?.type === 'cylinder' && bodyShape.radius > 0
          ? bodyShape.radius
          : extent && extent[0] > 0
            ? extent[0] / 2
            : 0.127
      propellers.push(buildPropellerDamage(prop, motorIndex, propComp, tipRadiusM, estimates))
    }

    let escPart: AssemblyPart | undefined
    if (motor) {
      for (const w of wiresAt({ partId: motor.id, port: 'phases' })) {
        const end = otherEnd(w, { partId: motor.id, port: 'phases' })
        if (escPhasePorts.get(end.partId)?.has(end.port)) {
          escPart = escPartById.get(end.partId)
          break
        }
      }
    }
    escPart ??=
      escParts.find((p) => p.mountId === `arm-${mount.number}`)
      ?? escParts.find((p) => linkedComponent(p, components)?.specs.format?.value === '4-in-1')
      ?? escParts[0]

    if (motor || escPart) {
      const escComp = escPart ? linkedComponent(escPart, components) : null
      const escLabel = escComp?.name ?? escPart?.name ?? `Motor ${mount.number} ESC`
      const maxOmega = slotMaxOmegaRadPerS(motorComp, propComp, voltageV)
      escs.push(buildEscDamage(motorIndex, escComp, escLabel, maxOmega, estimates))
    }
  })

  const armPrefix = `${FRAME_BODY_ID}:arm-`
  const arms: ArmDamage[] = []
  for (const box of boxes) {
    if (!box.id.startsWith(armPrefix)) continue
    const armNumber = Number(box.id.slice(armPrefix.length))
    const motorIndex = armNumber - 1
    const mount = geo.motors[motorIndex]
    if (!mount || box.size[0] <= 0 || box.size[1] <= 0 || box.size[2] <= 0) continue
    const dir = mount.armDirection
    const halfLen = box.size[0] / 2
    const rootM: [number, number, number] = [
      box.center[0] - dir[0] * halfLen,
      box.center[1] - dir[1] * halfLen,
      box.center[2],
    ]
    const tipM: [number, number, number] = [
      box.center[0] + dir[0] * halfLen,
      box.center[1] + dir[1] * halfLen,
      box.center[2],
    ]
    const b = box.size[1]
    const h = box.size[2]
    const secondMomentM4 = (b * h ** 3) / 12
    const sectionModulusM3 = (b * h ** 2) / 6
    const bodyMass = bodyById.get(box.id)?.massKg ?? null
    let massKg: number
    if (bodyMass !== null && bodyMass > 0) {
      massKg = bodyMass
    } else {
      massKg = box.size[0] * b * h * CFRP_LAMINATE_DENSITY_KG_M3.value
      estimates.push('Frame arm mass estimated from box volume and CFRP laminate density 1550 kg/m³')
    }
    arms.push({
      partId: box.id,
      motorIndex,
      rootM,
      tipM,
      secondMomentM4,
      sectionModulusM3,
      massKg,
      modulusPa: { ...CFRP_PLATE_FLEXURAL_MODULUS_PA },
      strengthPa: { ...CFRP_PLATE_FLEXURAL_STRENGTH_PA },
    })
  }
  if (arms.length > 0) {
    estimates.push(
      `Frame arms: CFRP laminate flexural strength ${CFRP_PLATE_FLEXURAL_STRENGTH_PA.value / 1e6} MPa and modulus ${CFRP_PLATE_FLEXURAL_MODULUS_PA.value / 1e9} GPa (estimates)`,
    )
  }

  const parts: PartDamage[] = []
  for (const part of doc.parts) {
    if (part.kind === 'motor' || part.kind === 'propeller') continue
    const c = linkedComponent(part, components)
    parts.push(buildPartDamage(part, part.kind, c, components, assets, estimates))
  }

  return {
    config: { propellers, arms, parts, escs },
    estimates: [...new Set(estimates)],
  }
}
