/**
 * Pure formatting and state helpers for collision and damage UI across live flight,
 * the 3D viewport, flight reports and the workshop Crash survival readout.
 * Pure TypeScript: no React, DOM or three.js, so every helper is unit tested directly.
 */
import type {
  AssemblyDocument,
  AssemblyPart,
  ContactEvent,
  DamageConfig,
  DamageEvent,
  DamageKind,
  DetachedPose,
  Sourced,
  ValueSource,
} from '../../../electron/ipc/contract'
import { CFRP_MATRIX_CRACKING_ONSET_FRACTION, PART_DETACH_HOLDING_RATIO } from '../../domain/damage-materials'
import { contactLabel } from '../../domain/contact-label'
import { STANDARD_GRAVITY } from '../../domain/mass'

export const VALUE_SOURCE_LABELS: Record<ValueSource, string> = {
  measured: 'measured',
  stated: 'stated',
  calculated: 'calculated',
  estimate: 'estimate',
}

export type DamageSeverity = 'fault' | 'warn' | 'ok'

const FAULT_KINDS: ReadonlySet<DamageKind> = new Set([
  'bladeLost',
  'propellerDestroyed',
  'armBroken',
  'partDetached',
  'batteryHazard',
])

export function damageSeverity(kind: DamageKind): DamageSeverity {
  if (kind === 'motorRestarted') return 'ok'
  return FAULT_KINDS.has(kind) ? 'fault' : 'warn'
}

function fmt(n: number, sig = 4): string {
  if (!Number.isFinite(n)) return '—'
  if (n === 0) return '0'
  return String(Number(n.toPrecision(sig)))
}

function finiteOf(...values: (number | undefined)[]): number | null {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) return v
  }
  return null
}

function forceClause(forceN: number, limitN: number): string {
  const hasForce = Number.isFinite(forceN) && forceN > 0
  const hasLimit = Number.isFinite(limitN) && limitN > 0
  if (hasForce && hasLimit) return `at ${fmt(forceN)} N (limit ${fmt(limitN)} N)`
  if (hasForce) return `at ${fmt(forceN)} N`
  if (hasLimit) return `(limit ${fmt(limitN)} N)`
  return ''
}

function strikeClause(event: DamageEvent): string {
  const tipSpeed = finiteOf(event.detail.tipSpeedMps, event.detail.bladeSpeedMps, event.detail.speedMps)
  const limitSpeed = finiteOf(event.detail.limitSpeedMps)
  if (tipSpeed !== null) {
    if (limitSpeed !== null && limitSpeed > 0) return `at ${fmt(tipSpeed)} m/s (limit ${fmt(limitSpeed)} m/s)`
    const hasForce = Number.isFinite(event.forceN) && event.forceN > 0
    const hasLimit = Number.isFinite(event.limitN) && event.limitN > 0
    if (hasForce && hasLimit) return `at ${fmt(tipSpeed)} m/s (${fmt(event.forceN)} N, limit ${fmt(event.limitN)} N)`
    if (hasForce) return `at ${fmt(tipSpeed)} m/s (${fmt(event.forceN)} N)`
    return `at ${fmt(tipSpeed)} m/s`
  }
  return forceClause(event.forceN, event.limitN)
}

function joinParts(head: string, clause: string): string {
  return clause ? `${head} ${clause}` : head
}

/** Human-readable one-line note for a damage event in live flight and reports. */
export function damageNote(event: DamageEvent, names: ReadonlyMap<string, string>): string {
  const part = names.get(event.partId) ?? event.partId
  switch (event.kind) {
    case 'bladeChipped':
      return joinParts(`${part} chipped a blade`, strikeClause(event))
    case 'bladeLost':
      return joinParts(`${part} lost a blade`, strikeClause(event))
    case 'propellerDestroyed':
      return joinParts(`${part} destroyed`, strikeClause(event))
    case 'motorStalled': {
      const speed = finiteOf(event.detail.omegaRadps, event.detail.speedRadPerS)
      const limit = finiteOf(event.detail.stallSpeedRadPerS, event.detail.limitSpeedRadPerS)
      if (speed !== null) {
        const suffix = limit !== null && limit > 0 ? ` (limit ${fmt(limit)} rad/s)` : ''
        return `${part} stalled at ${fmt(speed)} rad/s${suffix}`
      }
      return joinParts(`${part} stalled`, forceClause(event.forceN, event.limitN))
    }
    case 'motorDesync': {
      const decel = finiteOf(event.detail.decelRadPerS2)
      const limit = finiteOf(event.detail.limitDecelRadPerS2, event.detail.desyncDecelRadPerS2)
      if (decel !== null) {
        const suffix = limit !== null && limit > 0 ? ` (limit ${fmt(limit)} rad/s²)` : ''
        return `${part} lost sync at ${fmt(decel)} rad/s²${suffix}`
      }
      return joinParts(`${part} lost sync`, forceClause(event.forceN, event.limitN))
    }
    case 'motorRestarted': {
      const speed = finiteOf(event.detail.omegaRadps, event.detail.speedRadPerS)
      return speed !== null ? `${part} restarted at ${fmt(speed)} rad/s` : `${part} restarted`
    }
    case 'armCracked':
      return joinParts(`${part} cracked`, forceClause(event.forceN, event.limitN))
    case 'armBroken':
      return joinParts(`${part} broke`, forceClause(event.forceN, event.limitN))
    case 'partLoosened':
      return joinParts(`${part} loosened`, forceClause(event.forceN, event.limitN))
    case 'partDetached':
      return joinParts(`${part} detached`, forceClause(event.forceN, event.limitN))
    case 'batteryHazard':
      return joinParts(`${part} crush hazard`, forceClause(event.forceN, event.limitN))
  }
  const exhaustive: never = event.kind
  return `${part}: ${String(exhaustive)}`
}

/** Part ID -> display name map for an assembly and its frame arms. */
export function partNameMap(doc: Pick<AssemblyDocument, 'parts'>, armCount = 0): Map<string, string> {
  const map = new Map<string, string>()
  map.set('frame', 'Frame')
  map.set('frame:plate', 'Frame plate')
  for (let i = 0; i < armCount; i++) map.set(`frame:arm-${i + 1}`, `Arm ${i + 1}`)
  for (const part of doc.parts) map.set(part.id, part.name)
  return map
}

/** Best-effort part names from a recorded vehicle definition and DamageConfig. */
export function reportPartNames(
  vehicle?: { motors?: readonly { partId: string }[]; parts?: readonly { partId: string }[] } | null,
  config?: DamageConfig | null,
): Map<string, string> {
  const map = new Map<string, string>()
  map.set('frame', 'Frame')
  map.set('frame:plate', 'Frame plate')
  vehicle?.motors?.forEach((m, i) => {
    map.set(m.partId, `Motor ${i + 1}`)
  })
  for (const part of vehicle?.parts ?? []) {
    if (part.partId.startsWith('frame:arm-')) {
      map.set(part.partId, `Arm ${part.partId.slice('frame:arm-'.length)}`)
    }
  }
  for (const prop of config?.propellers ?? []) {
    if (!map.has(prop.partId)) map.set(prop.partId, `Propeller ${prop.motorIndex + 1}`)
  }
  for (const arm of config?.arms ?? []) {
    if (!map.has(arm.partId)) map.set(arm.partId, `Arm ${arm.motorIndex + 1}`)
  }
  const batteries = (config?.parts ?? []).filter((p) => p.hazardForceN !== undefined)
  if (batteries.length === 1 && !map.has(batteries[0]!.partId)) {
    map.set(batteries[0]!.partId, 'Battery')
  }
  return map
}

export interface FormattedSourced {
  value: string
  range?: string
  source: ValueSource
  text: string
  note: string
}

export function formatSourcedValue(sourced: Sourced, unit: string, scale = 1): FormattedSourced {
  const suffix = unit ? ` ${unit}` : ''
  const value = `${fmt(sourced.value * scale)}${suffix}`
  const hasRange = sourced.low !== undefined && sourced.high !== undefined
  const range = hasRange ? `${fmt(sourced.low! * scale)}–${fmt(sourced.high! * scale)}${suffix}` : undefined
  const label = VALUE_SOURCE_LABELS[sourced.source]
  const text = range ? `${value} (${range}, ${label})` : `${value} (${label})`
  return { value, range, source: sourced.source, text, note: sourced.note }
}

function scaleSourced(base: Sourced, ratio: Sourced, notePrefix: string): Sourced {
  const baseLow = base.low ?? base.value
  const baseHigh = base.high ?? base.value
  const ratioLow = ratio.low ?? ratio.value
  const ratioHigh = ratio.high ?? ratio.value
  return {
    value: base.value * ratio.value,
    low: baseLow * ratioLow,
    high: baseHigh * ratioHigh,
    source: 'estimate',
    note: `${notePrefix}; ${base.note}; ${ratio.note}`,
  }
}

// ---- Report rows -------------------------------------------------------------------------

export interface ImpactReportRow {
  part: string
  partner: string
  time: string
  speed: string
  impulse: string
  energyLost: string
  peakG: string
  result: string
}

const CONTACT_TIME_EPS_S = 1e-6

function contactMatchesDamage(contact: ContactEvent, event: DamageEvent): boolean {
  if (event.partId !== contact.partId || event.with !== contact.with) return false
  if (event.timeS < contact.startS - CONTACT_TIME_EPS_S) return false
  return contact.endS === null || event.timeS <= contact.endS + CONTACT_TIME_EPS_S
}

/**
 * Formats recorded contacts for the report's "Collisions and damage" Impacts table.
 * Peak g uses the matched spring-mass impact force from DamageEvent (never impulse/dt).
 */
export function impactReportRows(
  contacts: readonly ContactEvent[],
  damage: readonly DamageEvent[],
  names: ReadonlyMap<string, string>,
  vehicleMassKg?: number,
): ImpactReportRow[] {
  return contacts.map((contact) => {
    const matched = damage.filter((event) => contactMatchesDamage(contact, event))
    const maxForceN = matched.reduce((max, event) => (Number.isFinite(event.forceN) && event.forceN > max ? event.forceN : max), 0)
    const peakG = maxForceN > 0 && vehicleMassKg !== undefined && Number.isFinite(vehicleMassKg) && vehicleMassKg > 0
      ? `${fmt(maxForceN / (vehicleMassKg * STANDARD_GRAVITY), 3)} g`
      : '—'
    const time = contact.endS === null
      ? `${fmt(contact.startS)} s (active)`
      : Math.abs(contact.endS - contact.startS) < CONTACT_TIME_EPS_S
        ? `${fmt(contact.startS)} s`
        : `${fmt(contact.startS)}–${fmt(contact.endS)} s`
    const speed = contact.tangentialSpeedMps > 0
      ? `${fmt(contact.normalSpeedMps)} m/s normal · ${fmt(contact.tangentialSpeedMps)} m/s tangential`
      : `${fmt(contact.normalSpeedMps)} m/s`
    return {
      part: names.get(contact.partId) ?? contact.partId,
      partner: contactLabel(contact.with) + (contact.impulseOnly ? ' · Solver impulse only' : ''),
      time,
      speed,
      impulse: `${fmt(contact.impulseNs)} N·s`,
      energyLost: `${fmt(contact.energyLostJ)} J`,
      peakG,
      result: matched.length > 0 ? matched.map((event) => damageNote(event, names)).join('; ') : 'No damage',
    }
  })
}

export interface DamageReportRow {
  time: string
  part: string
  partner: string
  note: string
  load: string
  limit: string
  limitSource: string
  limitSourceClass: ValueSource | null
  limitNote: string
}

function resolveEventLimitSource(
  event: DamageEvent,
  config: DamageConfig | null | undefined,
  motorIndexByPartId?: ReadonlyMap<string, number>,
): { sourced: Sourced; unit: string; scale: number } | null {
  if (!config) return null
  switch (event.kind) {
    case 'bladeChipped':
    case 'bladeLost':
    case 'propellerDestroyed': {
      const prop = config.propellers.find((p) => p.partId === event.partId)
      return prop ? { sourced: prop.strengthPa, unit: 'MPa', scale: 1e-6 } : null
    }
    case 'armCracked': {
      const arm = config.arms.find((a) => a.partId === event.partId)
      return arm ? { sourced: scaleSourced(arm.strengthPa, CFRP_MATRIX_CRACKING_ONSET_FRACTION, 'Matrix-cracking onset fraction'), unit: 'MPa', scale: 1e-6 } : null
    }
    case 'armBroken': {
      const arm = config.arms.find((a) => a.partId === event.partId)
      return arm ? { sourced: arm.strengthPa, unit: 'MPa', scale: 1e-6 } : null
    }
    case 'partLoosened': {
      const part = config.parts.find((p) => p.partId === event.partId)
      return part ? { sourced: part.holdingForceN, unit: 'N', scale: 1 } : null
    }
    case 'partDetached': {
      const part = config.parts.find((p) => p.partId === event.partId)
      return part ? { sourced: scaleSourced(part.holdingForceN, PART_DETACH_HOLDING_RATIO, 'Detachment tear-off ratio'), unit: 'N', scale: 1 } : null
    }
    case 'batteryHazard': {
      const part = config.parts.find((p) => p.partId === event.partId)
      return part?.hazardForceN ? { sourced: part.hazardForceN, unit: 'N', scale: 1 } : null
    }
    case 'motorStalled':
    case 'motorRestarted':
    case 'motorDesync': {
      const idx = finiteOf(event.detail.motorIndex) ?? motorIndexByPartId?.get(event.partId) ?? null
      const esc = idx !== null
        ? config.escs.find((e) => e.motorIndex === Math.round(idx))
        : config.escs.length === 1 ? config.escs[0] : undefined
      if (!esc) return null
      return event.kind === 'motorDesync'
        ? { sourced: esc.desyncDecelRadPerS2, unit: 'rad/s²', scale: 1 }
        : { sourced: esc.stallSpeedRadPerS, unit: 'rad/s', scale: 1 }
    }
  }
}

function eventLoadAndLimit(event: DamageEvent): { load: string; limit: string } {
  if (event.kind === 'motorStalled' || event.kind === 'motorRestarted') {
    const speed = finiteOf(event.detail.omegaRadps, event.detail.speedRadPerS)
    const lim = finiteOf(event.detail.stallSpeedRadPerS, event.detail.limitSpeedRadPerS)
    if (speed !== null || lim !== null) {
      return {
        load: speed !== null ? `${fmt(speed)} rad/s` : '—',
        limit: lim !== null && lim > 0 ? `${fmt(lim)} rad/s` : '—',
      }
    }
  }
  if (event.kind === 'motorDesync') {
    const decel = finiteOf(event.detail.decelRadPerS2)
    const lim = finiteOf(event.detail.limitDecelRadPerS2, event.detail.desyncDecelRadPerS2)
    if (decel !== null || lim !== null) {
      return {
        load: decel !== null ? `${fmt(decel)} rad/s²` : '—',
        limit: lim !== null && lim > 0 ? `${fmt(lim)} rad/s²` : '—',
      }
    }
  }
  return {
    load: Number.isFinite(event.forceN) && event.forceN > 0 ? `${fmt(event.forceN)} N` : '—',
    limit: Number.isFinite(event.limitN) && event.limitN > 0 ? `${fmt(event.limitN)} N` : '—',
  }
}

export function damageReportRows(
  damage: readonly DamageEvent[],
  config: DamageConfig | null | undefined,
  names: ReadonlyMap<string, string>,
  motorIndexByPartId?: ReadonlyMap<string, number>,
): DamageReportRow[] {
  return damage.map((event) => {
    const resolved = resolveEventLimitSource(event, config, motorIndexByPartId)
    const formatted = resolved ? formatSourcedValue(resolved.sourced, resolved.unit, resolved.scale) : null
    const { load, limit } = eventLoadAndLimit(event)
    const limitSource = formatted
      ? formatted.range
        ? `${VALUE_SOURCE_LABELS[formatted.source]} (${formatted.range})`
        : VALUE_SOURCE_LABELS[formatted.source]
      : 'Not recorded'
    return {
      time: `${fmt(event.timeS)} s`,
      part: names.get(event.partId) ?? event.partId,
      partner: event.with ? contactLabel(event.with) : '—',
      note: damageNote(event, names),
      load,
      limit,
      limitSource,
      limitSourceClass: formatted?.source ?? null,
      limitNote: formatted?.note ?? '',
    }
  })
}

export interface DamageLimitRow {
  part: string
  limit: string
  value: string
  range?: string
  source: ValueSource
  note: string
}

const RPM_PER_RAD_S = 60 / (2 * Math.PI)

/** Flat table of every configured threshold and its source class for the report. */
export function damageLimitRows(config: DamageConfig | null | undefined, names: ReadonlyMap<string, string>): DamageLimitRow[] {
  if (!config) return []
  const rows: DamageLimitRow[] = []
  const push = (part: string, limit: string, sourced: Sourced, unit: string, scale = 1) => {
    const f = formatSourcedValue(sourced, unit, scale)
    rows.push({ part, limit, value: f.value, range: f.range, source: f.source, note: f.note })
  }
  for (const prop of config.propellers) {
    const label = names.get(prop.partId) ?? `Propeller ${prop.motorIndex + 1}`
    push(label, 'Flexural strength', prop.strengthPa, 'MPa', 1e-6)
    push(label, 'Elastic modulus', prop.modulusPa, 'GPa', 1e-9)
    push(label, 'Blade density', prop.densityKgM3, 'kg/m³', 1)
  }
  for (const arm of config.arms) {
    const label = names.get(arm.partId) ?? `Arm ${arm.motorIndex + 1}`
    push(label, 'Flexural strength', arm.strengthPa, 'MPa', 1e-6)
    push(label, 'Elastic modulus', arm.modulusPa, 'GPa', 1e-9)
  }
  for (const part of config.parts) {
    const label = names.get(part.partId) ?? part.partId
    push(label, 'Loosen holding force', part.holdingForceN, 'N', 1)
    push(label, 'Contact stiffness', part.contactStiffnessNPerM, 'N/mm', 1e-3)
    if (part.hazardForceN) push(label, 'Crush hazard', part.hazardForceN, 'N', 1)
  }
  for (const esc of config.escs) {
    const label = `Motor ${esc.motorIndex + 1} ESC`
    push(label, 'Stall speed', esc.stallSpeedRadPerS, 'rad/s', 1)
    push(label, 'Max stall boost', esc.stallBoostMax, '%', 100)
    push(label, 'Desync deceleration', esc.desyncDecelRadPerS2, 'rad/s²', 1)
    push(label, 'Desync throttle', esc.desyncThrottleFactor, '%', 100)
  }
  return rows
}

// ---- Workshop Crash survival readout -----------------------------------------------------

export interface CrashSurvivalLimit {
  id: string
  label: string
  value: string
  range?: string
  source: ValueSource
  note: string
}

function pushLimit(out: CrashSurvivalLimit[], id: string, label: string, sourced: Sourced, unit: string, scale = 1) {
  const f = formatSourcedValue(sourced, unit, scale)
  out.push({ id, label, value: f.value, range: f.range, source: f.source, note: f.note })
}

/** Sourced crash-survival thresholds for one selected workshop part. */
export function partCrashSurvival(
  part: Pick<AssemblyPart, 'id' | 'kind'>,
  config: DamageConfig,
  options?: { motorIndex?: number; escIndex?: number },
): CrashSurvivalLimit[] {
  const limits: CrashSurvivalLimit[] = []
  if (part.kind === 'propeller') {
    const prop = config.propellers.find((p) => p.partId === part.id)
    if (prop) {
      pushLimit(limits, 'prop-strength', 'Flexural strength', prop.strengthPa, 'MPa', 1e-6)
      pushLimit(limits, 'prop-modulus', 'Elastic modulus', prop.modulusPa, 'GPa', 1e-9)
      pushLimit(limits, 'prop-density', 'Blade density', prop.densityKgM3, 'kg/m³', 1)
    }
    return limits
  }

  if (part.kind === 'motor') {
    const motorIndex = options?.motorIndex
    const arm = motorIndex !== undefined ? config.arms.find((a) => a.motorIndex === motorIndex) : undefined
    if (arm) {
      const crack = scaleSourced(arm.strengthPa, CFRP_MATRIX_CRACKING_ONSET_FRACTION, 'Arm matrix-cracking onset')
      pushLimit(limits, 'arm-crack', 'Arm crack onset', crack, 'MPa', 1e-6)
      pushLimit(limits, 'arm-strength', 'Arm flexural strength', arm.strengthPa, 'MPa', 1e-6)
      pushLimit(limits, 'arm-modulus', 'Arm elastic modulus', arm.modulusPa, 'GPa', 1e-9)
    }
    const esc = motorIndex !== undefined ? config.escs.find((e) => e.motorIndex === motorIndex) : undefined
    if (esc) {
      pushLimit(limits, 'esc-stall-speed', 'Stall speed', esc.stallSpeedRadPerS, 'rpm', RPM_PER_RAD_S)
      pushLimit(limits, 'esc-stall-boost', 'Max stall boost', esc.stallBoostMax, '%', 100)
      pushLimit(limits, 'esc-desync-decel', 'Desync deceleration', esc.desyncDecelRadPerS2, 'rad/s²', 1)
      pushLimit(limits, 'esc-desync-throttle', 'Desync throttle', esc.desyncThrottleFactor, '%', 100)
    }
    return limits
  }

  const mounted = config.parts.find((p) => p.partId === part.id)
  if (mounted) {
    pushLimit(limits, 'part-loosen', 'Loosen force', mounted.holdingForceN, 'N', 1)
    const detach = scaleSourced(mounted.holdingForceN, PART_DETACH_HOLDING_RATIO, 'Detachment tear-off ratio')
    pushLimit(limits, 'part-detach', 'Detach force', detach, 'N', 1)
    pushLimit(limits, 'part-stiffness', 'Contact stiffness', mounted.contactStiffnessNPerM, 'N/mm', 1e-3)
    if (mounted.hazardForceN) {
      pushLimit(limits, 'part-hazard', 'Crush hazard', mounted.hazardForceN, 'N', 1)
    }
  }

  if (part.kind === 'esc') {
    const escIndex = options?.escIndex
    const esc = (escIndex !== undefined ? config.escs.find((e) => e.motorIndex === escIndex) : undefined) ?? config.escs[0]
    if (esc) {
      pushLimit(limits, 'esc-stall-speed', 'Stall speed', esc.stallSpeedRadPerS, 'rpm', RPM_PER_RAD_S)
      pushLimit(limits, 'esc-stall-boost', 'Max stall boost', esc.stallBoostMax, '%', 100)
      pushLimit(limits, 'esc-desync-decel', 'Desync deceleration', esc.desyncDecelRadPerS2, 'rad/s²', 1)
      pushLimit(limits, 'esc-desync-throttle', 'Desync throttle', esc.desyncThrottleFactor, '%', 100)
    }
  }
  return limits
}

// ---- Viewport damage state ---------------------------------------------------------------

export interface PropellerClipState {
  destroyed: boolean
  clipRadiusM: number | null
  bladeIndex: number
}

export interface ViewportDamageState {
  damagedSeverity: Map<string, 'fault' | 'warn'>
  stalledPartIds: Set<string>
  stalledMotorIndices: Set<number>
  propellerClip: Map<string, PropellerClipState>
  detachedById: Map<string, DetachedPose>
}

export function viewportDamageState(
  damage?: readonly DamageEvent[],
  detached?: readonly DetachedPose[],
): ViewportDamageState {
  const damagedSeverity = new Map<string, 'fault' | 'warn'>()
  const stalledPartIds = new Set<string>()
  const stalledMotorIndices = new Set<number>()
  const propellerClip = new Map<string, PropellerClipState>()
  const detachedById = new Map<string, DetachedPose>()

  const mark = (partId: string, level: 'fault' | 'warn') => {
    if (level === 'fault' || !damagedSeverity.has(partId)) damagedSeverity.set(partId, level)
  }

  for (const event of damage ?? []) {
    const motorIdx = finiteOf(event.detail.motorIndex)
    const armMatch = /^frame:arm-(\d+)$/.exec(event.partId)
    const armMotorIdx = armMatch ? Number(armMatch[1]) - 1 : null
    switch (event.kind) {
      case 'bladeChipped':
      case 'bladeLost': {
        mark(event.partId, event.kind === 'bladeLost' ? 'fault' : 'warn')
        const rawR = finiteOf(event.detail.stationRM, event.detail.failureRadiusM, event.detail.radiusM)
        const r = rawR !== null && rawR >= 0 ? rawR : 0
        const bladeIndex = Math.max(0, Math.round(finiteOf(event.detail.bladeIndex) ?? 0))
        const prev = propellerClip.get(event.partId)
        if (!prev?.destroyed) {
          const nextR = prev?.clipRadiusM != null ? Math.min(prev.clipRadiusM, r) : r
          propellerClip.set(event.partId, { destroyed: false, clipRadiusM: nextR, bladeIndex })
        }
        break
      }
      case 'propellerDestroyed': {
        mark(event.partId, 'fault')
        propellerClip.set(event.partId, { destroyed: true, clipRadiusM: 0, bladeIndex: 0 })
        stalledPartIds.add(event.partId)
        if (motorIdx !== null) stalledMotorIndices.add(Math.round(motorIdx))
        break
      }
      case 'motorStalled':
      case 'motorDesync': {
        mark(event.partId, 'warn')
        stalledPartIds.add(event.partId)
        if (motorIdx !== null) stalledMotorIndices.add(Math.round(motorIdx))
        break
      }
      case 'motorRestarted': {
        stalledPartIds.delete(event.partId)
        if (motorIdx !== null) stalledMotorIndices.delete(Math.round(motorIdx))
        if (damagedSeverity.get(event.partId) === 'warn') damagedSeverity.delete(event.partId)
        break
      }
      case 'armBroken': {
        mark(event.partId, 'fault')
        if (armMotorIdx !== null && armMotorIdx >= 0) stalledMotorIndices.add(armMotorIdx)
        if (motorIdx !== null) stalledMotorIndices.add(Math.round(motorIdx))
        break
      }
      case 'armCracked':
      case 'partLoosened': {
        mark(event.partId, 'warn')
        break
      }
      case 'partDetached':
      case 'batteryHazard': {
        mark(event.partId, 'fault')
        break
      }
    }
  }

  for (const pose of detached ?? []) {
    detachedById.set(pose.partId, pose)
  }

  return { damagedSeverity, stalledPartIds, stalledMotorIndices, propellerClip, detachedById }
}
