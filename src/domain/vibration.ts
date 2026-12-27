/**
 * Arm vibration and modal analysis. Pure (ADR 0008): no React, three.js or IPC.
 *
 * Model
 * - Each arm is a cantilever of solid rectangular section (width w across the arm, thickness t
 *   vertical), clamped where it leaves the centre plate and carrying its motor and propeller as a
 *   tip mass M. Free length L = motor axis distance − plate reach along the arm.
 * - First bending mode, Rayleigh with the static deflection shape (the standard tip-mass result):
 *     k = 3 E I / L³,   m_eff = M + (33/140) m_arm,   f₁ = (1 / 2π) √(k / m_eff)
 *   Vertical (flap) bending uses I = w t³ / 12, in-plane (lead-lag) bending I = t w³ / 12.
 * - Second vertical mode of the arm alone (no tip mass), Euler–Bernoulli, β₂L = 4.694:
 *     f₂ = (β₂L)² / (2π L²) √(E I / (ρ A))   — an upper bound once a tip mass is fitted.
 * - Excitation: each rotor's once-per-revolution frequency 1P = ω / 2π (mass and aerodynamic
 *   imbalance) and its blade-pass frequency BP = blades × 1P, from hover to full throttle.
 * - Static checks at hover and full-throttle thrust: tip deflection δ = F L³ / (3 E I) and root
 *   bending stress σ = F L (t / 2) / I against the laminate's flexural strength.
 *
 * The frame has no material field, so the laminate's modulus, density and strength are the
 * researched CFRP frame-plate values in damage-materials.ts (with their low–high range); the
 * caller can pass its own. Every result carries the range the modulus range gives.
 */
import {
  CFRP_LAMINATE_DENSITY_KG_M3,
  CFRP_PLATE_FLEXURAL_MODULUS_PA,
  CFRP_PLATE_FLEXURAL_STRENGTH_PA,
} from './damage-materials'

export interface ArmMaterial {
  /** Flexural modulus, Pa, with its range. */
  modulusPa: { value: number; low: number; high: number }
  densityKgM3: number
  /** Flexural strength, Pa, with its range. */
  strengthPa: { value: number; low: number; high: number }
  label: string
}

export const DEFAULT_ARM_MATERIAL: ArmMaterial = {
  modulusPa: {
    value: CFRP_PLATE_FLEXURAL_MODULUS_PA.value,
    low: CFRP_PLATE_FLEXURAL_MODULUS_PA.low ?? CFRP_PLATE_FLEXURAL_MODULUS_PA.value,
    high: CFRP_PLATE_FLEXURAL_MODULUS_PA.high ?? CFRP_PLATE_FLEXURAL_MODULUS_PA.value,
  },
  densityKgM3: CFRP_LAMINATE_DENSITY_KG_M3.value,
  strengthPa: {
    value: CFRP_PLATE_FLEXURAL_STRENGTH_PA.value,
    low: CFRP_PLATE_FLEXURAL_STRENGTH_PA.low ?? CFRP_PLATE_FLEXURAL_STRENGTH_PA.value,
    high: CFRP_PLATE_FLEXURAL_STRENGTH_PA.high ?? CFRP_PLATE_FLEXURAL_STRENGTH_PA.value,
  },
  label: 'CFRP frame-plate laminate (woven or 0/90), researched estimate',
}

export interface ArmInput {
  id: string
  name: string
  /** Free (cantilevered) length, m. */
  lengthM: number
  widthM: number
  thicknessM: number
  /** Motor + propeller (+ anything else on the tip), kg; null when a mass is missing. */
  tipMassKg: number | null
  /** Rotor speeds, rad/s; null when the propulsion data is incomplete. */
  hoverOmegaRadS: number | null
  maxOmegaRadS: number | null
  /** Thrust of this rotor at hover and at full throttle, N. */
  hoverThrustN: number | null
  maxThrustN: number | null
  blades: number | null
}

export interface Ranged {
  value: number
  low: number
  high: number
}

export type ModeRating = 'good' | 'average' | 'poor' | 'unknown'

export interface ModeResult {
  /** 'vertical-1' (flap), 'lateral-1' (lead-lag) or 'vertical-2'. */
  mode: 'vertical-1' | 'lateral-1' | 'vertical-2'
  label: string
  frequencyHz: Ranged
  /** Nearest excitation at hover and its distance from this mode, as a share of the excitation. */
  nearest: { source: '1P' | 'BP'; frequencyHz: number; marginPct: number } | null
  /** True when a throttle sweep from hover to full crosses this mode (±10 %). */
  crossedInBand: boolean
  rating: ModeRating
  why: string
}

export interface ArmResult {
  id: string
  name: string
  input: ArmInput
  armMassKg: number
  stiffness: { verticalNPerM: number; lateralNPerM: number }
  modes: ModeResult[]
  excitation: {
    hover1PHz: number | null
    max1PHz: number | null
    hoverBPHz: number | null
    maxBPHz: number | null
  }
  static: {
    hoverDeflectionMm: number | null
    maxDeflectionMm: number | null
    /** Root bending stress at full throttle, MPa. */
    maxStressMPa: number | null
    /** Flexural strength / root stress at full throttle (range from the strength range). */
    safetyFactor: Ranged | null
  }
  missing: string[]
}

export interface Suggestion {
  id: string
  change: string
  from: string
  to: string
  effect: string
  tradeOff: string
}

export interface VibrationReport {
  material: ArmMaterial
  arms: ArmResult[]
  overall: ModeRating
  summary: string
  suggestions: Suggestion[]
  notes: string[]
}

/** Margin that counts as clear of an excitation: a common structural rule of thumb. */
export const CLEAR_MARGIN = 0.15
const TWO_PI = 2 * Math.PI
const B2L = 4.694

const hz = (omega: number | null) => (omega === null ? null : omega / TWO_PI)

function firstMode(E: number, I: number, L: number, tipKg: number, armKg: number) {
  const k = (3 * E * I) / L ** 3
  return Math.sqrt(k / (tipKg + (33 / 140) * armKg)) / TWO_PI
}

function rate(f: number, a: ArmResult['excitation']): Pick<ModeResult, 'nearest' | 'crossedInBand' | 'rating' | 'why'> {
  const candidates: { source: '1P' | 'BP'; frequencyHz: number }[] = []
  if (a.hover1PHz !== null) candidates.push({ source: '1P', frequencyHz: a.hover1PHz })
  if (a.hoverBPHz !== null) candidates.push({ source: 'BP', frequencyHz: a.hoverBPHz })
  if (candidates.length === 0) {
    return { nearest: null, crossedInBand: false, rating: 'unknown', why: 'The hover rotor speed is not known, so the excitation cannot be compared.' }
  }
  const scored = candidates.map((c) => ({ ...c, marginPct: (100 * Math.abs(f - c.frequencyHz)) / c.frequencyHz }))
  const nearest = scored.reduce((x, y) => (y.marginPct < x.marginPct ? y : x))
  const inBand = (lo: number | null, hi: number | null) => lo !== null && hi !== null && f >= lo * 0.9 && f <= hi * 1.1
  const crossedInBand = inBand(a.hover1PHz, a.max1PHz) || inBand(a.hoverBPHz, a.maxBPHz)
  if (nearest.marginPct < CLEAR_MARGIN * 100) {
    return { nearest, crossedInBand, rating: 'poor', why: `Within ${nearest.marginPct.toFixed(0)} % of the hover ${nearest.source === '1P' ? 'once-per-revolution' : 'blade-pass'} frequency (${nearest.frequencyHz.toFixed(0)} Hz): the arm will resonate in hover.` }
  }
  if (crossedInBand) {
    return { nearest, crossedInBand, rating: 'average', why: `Clear of hover by ${nearest.marginPct.toFixed(0)} %, but a throttle sweep to full crosses it: expect a vibration peak during climbs.` }
  }
  return { nearest, crossedInBand, rating: 'good', why: `Clear of every rotor excitation from hover to full throttle (nearest ${nearest.marginPct.toFixed(0)} % away).` }
}

export function analyseArm(arm: ArmInput, material: ArmMaterial = DEFAULT_ARM_MATERIAL): ArmResult {
  const { lengthM: L, widthM: w, thicknessM: t } = arm
  const area = w * t
  const armKg = material.densityKgM3 * area * L
  const Iv = (w * t ** 3) / 12
  const Ih = (t * w ** 3) / 12
  const E = material.modulusPa
  const missing: string[] = []
  if (arm.tipMassKg === null) missing.push('motor or propeller mass')
  if (arm.hoverOmegaRadS === null) missing.push('hover rotor speed (complete the propulsion data and the flight conditions)')
  if (arm.blades === null) missing.push('propeller blade count')
  const blades = arm.blades ?? 2
  const excitation = {
    hover1PHz: hz(arm.hoverOmegaRadS),
    max1PHz: hz(arm.maxOmegaRadS),
    hoverBPHz: arm.hoverOmegaRadS === null ? null : (blades * arm.hoverOmegaRadS) / TWO_PI,
    maxBPHz: arm.maxOmegaRadS === null ? null : (blades * arm.maxOmegaRadS) / TWO_PI,
  }
  const tip = arm.tipMassKg ?? 0
  const ranged = (fn: (e: number) => number): Ranged => ({ value: fn(E.value), low: fn(E.low), high: fn(E.high) })
  const v1 = ranged((e) => firstMode(e, Iv, L, tip, armKg))
  const h1 = ranged((e) => firstMode(e, Ih, L, tip, armKg))
  const v2 = ranged((e) => ((B2L ** 2) / (TWO_PI * L ** 2)) * Math.sqrt((e * Iv) / (material.densityKgM3 * area)))
  const modes: ModeResult[] = [
    { mode: 'vertical-1', label: 'First vertical (flap) bending', frequencyHz: v1, ...rate(v1.value, excitation) },
    { mode: 'lateral-1', label: 'First in-plane (lead-lag) bending', frequencyHz: h1, ...rate(h1.value, excitation) },
    { mode: 'vertical-2', label: 'Second vertical bending (arm alone)', frequencyHz: v2, ...rate(v2.value, excitation) },
  ]
  const deflect = (F: number | null) => (F === null ? null : ((F * L ** 3) / (3 * E.value * Iv)) * 1000)
  const stress = arm.maxThrustN === null ? null : (arm.maxThrustN * L * (t / 2)) / Iv
  return {
    id: arm.id,
    name: arm.name,
    input: arm,
    armMassKg: armKg,
    stiffness: { verticalNPerM: (3 * E.value * Iv) / L ** 3, lateralNPerM: (3 * E.value * Ih) / L ** 3 },
    modes,
    excitation,
    static: {
      hoverDeflectionMm: deflect(arm.hoverThrustN),
      maxDeflectionMm: deflect(arm.maxThrustN),
      maxStressMPa: stress === null ? null : stress / 1e6,
      safetyFactor: stress === null || stress <= 0 ? null : {
        value: material.strengthPa.value / stress, low: material.strengthPa.low / stress, high: material.strengthPa.high / stress,
      },
    },
    missing,
  }
}

const ORDER: Record<ModeRating, number> = { unknown: 0, good: 1, average: 2, poor: 3 }

/**
 * The section size at which a first mode reaches `targetHz` (bisection; null when not reachable below 4×):
 * the thickness for the vertical mode, the width for the in-plane mode.
 */
function sizeFor(arm: ArmInput, material: ArmMaterial, targetHz: number, plane: 'vertical' | 'lateral'): number | null {
  const f = (s: number) => {
    const w = plane === 'vertical' ? arm.widthM : s
    const t = plane === 'vertical' ? s : arm.thicknessM
    const I = plane === 'vertical' ? (w * t ** 3) / 12 : (t * w ** 3) / 12
    return firstMode(material.modulusPa.value, I, arm.lengthM, arm.tipMassKg ?? 0, material.densityKgM3 * w * t * arm.lengthM)
  }
  const start = plane === 'vertical' ? arm.thicknessM : arm.widthM
  let lo = start
  let hi = start * 4
  if (f(hi) < targetHz) return null
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    if (f(mid) < targetHz) lo = mid
    else hi = mid
  }
  return hi
}

/** The free length at which the first vertical mode reaches `targetHz`, or null. */
function lengthFor(arm: ArmInput, material: ArmMaterial, targetHz: number, plane: 'vertical' | 'lateral'): number | null {
  const Iv = plane === 'vertical' ? (arm.widthM * arm.thicknessM ** 3) / 12 : (arm.thicknessM * arm.widthM ** 3) / 12
  const f = (L: number) => firstMode(material.modulusPa.value, Iv, L, arm.tipMassKg ?? 0, material.densityKgM3 * arm.widthM * arm.thicknessM * L)
  let lo = arm.lengthM * 0.3
  let hi = arm.lengthM
  if (f(lo) < targetHz) return null
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    if (f(mid) >= targetHz) lo = mid
    else hi = mid
  }
  return lo
}

export function vibrationReport(arms: readonly ArmInput[], material: ArmMaterial = DEFAULT_ARM_MATERIAL): VibrationReport {
  const results = arms.filter((a) => a.lengthM > 0 && a.widthM > 0 && a.thicknessM > 0).map((a) => analyseArm(a, material))
  const ratings = results.flatMap((r) => r.modes.filter((m) => m.mode !== 'vertical-2').map((m) => m.rating))
  const overall = ratings.reduce<ModeRating>((w, r) => (ORDER[r] > ORDER[w] ? r : w), 'unknown')
  const suggestions: Suggestion[] = []
  const mm = (m: number) => `${(m * 1000).toFixed(1)} mm`
  // The worst arm drives the suggestions (all arms share the frame's section and length).
  const worst = results.reduce<ArmResult | null>((w, r) => {
    const score = (x: ArmResult) => Math.max(...x.modes.filter((m) => m.mode !== 'vertical-2').map((m) => ORDER[m.rating]))
    return !w || score(r) > score(w) ? r : w
  }, null)
  const flagged = worst?.modes.filter((m) => (m.mode === 'vertical-1' || m.mode === 'lateral-1') && (m.rating === 'poor' || m.rating === 'average')) ?? []
  for (const mode of flagged) {
    const arm = worst!
    const plane = mode.mode === 'vertical-1' ? 'vertical' : 'lateral'
    // Move the mode above every excitation it is near: the band's top 1P, or past the nearest hover excitation.
    const f = mode.frequencyHz.value
    // Best: above the whole blade-pass band (never crossed); else above full-throttle 1P; else past the hover excitation.
    const goals = [arm.excitation.maxBPHz, arm.excitation.max1PHz, arm.excitation.hoverBPHz, mode.nearest?.frequencyHz ?? null]
      .filter((x): x is number => x !== null && x * (1 + CLEAR_MARGIN) > f)
      .map((x) => x * (1 + CLEAR_MARGIN))
    let target = 0
    let size: number | null = null
    for (const g of goals) {
      size = sizeFor(arm.input, material, g, plane)
      if (size !== null) { target = g; break }
    }
    if (size !== null) {
      const was = plane === 'vertical' ? arm.input.thicknessM : arm.input.widthM
      const other = plane === 'vertical' ? arm.input.widthM : arm.input.thicknessM
      suggestions.push({
        id: plane === 'vertical' ? 'arm-thickness' : 'arm-width',
        change: plane === 'vertical' ? 'Make the arms thicker' : 'Make the arms wider',
        from: mm(was),
        to: mm(size),
        effect: `Raises the ${mode.label.toLowerCase()} mode from ${f.toFixed(0)} Hz to about ${target.toFixed(0)} Hz, ${(CLEAR_MARGIN * 100).toFixed(0)} % above the rotor excitation it sat near.`,
        tradeOff: `Adds about ${((material.densityKgM3 * other * (size - was) * arm.input.lengthM) * 1000 * results.length).toFixed(0)} g of arm mass${plane === 'vertical' ? ' and a little frontal area (drag)' : ' and catches more downwash in hover (check the Aerodynamics report)'}.`,
      })
    }
    const L = target > 0 ? lengthFor(arm.input, material, target, plane) : null
    if (L !== null && !suggestions.some((s) => s.id === 'arm-length')) {
      suggestions.push({
        id: 'arm-length',
        change: 'Shorten the free length of the arms (larger centre plate or shorter arms)',
        from: mm(arm.input.lengthM),
        to: mm(L),
        effect: `Raises the ${mode.label.toLowerCase()} mode to about ${target.toFixed(0)} Hz without changing the arm section.`,
        tradeOff: 'Brings the rotors closer together: check propeller spacing and rotor interference in the Aerodynamics report.',
      })
    }
  }
  if (flagged.length > 0) {
    suggestions.push({
      id: 'isolate-fc',
      change: 'Soft-mount the flight controller',
      from: 'hard-mounted (assumed)',
      to: 'gel or O-ring dampers',
      effect: 'Keeps the remaining arm vibration out of the gyro and accelerometer readings.',
      tradeOff: 'Dampers that are too soft let the board wobble at low frequency; pick them for the board mass.',
    })
  }
  if (results.some((r) => r.modes.some((m) => m.nearest?.source === '1P' && m.nearest.marginPct < CLEAR_MARGIN * 100))) {
    suggestions.push({
      id: 'balance',
      change: 'Balance the propellers and motor bells',
      from: 'unbalanced (assumed)',
      to: 'balanced',
      effect: 'Once-per-revolution forcing comes from imbalance; balancing reduces it directly.',
      tradeOff: 'Needs a prop balancer and repeating after a crash.',
    })
  }
  const lowSf = results.find((r) => r.static.safetyFactor && r.static.safetyFactor.low < 2)
  if (lowSf?.static.safetyFactor) {
    suggestions.push({
      id: 'arm-strength',
      change: 'Strengthen the arm root',
      from: `safety factor ${lowSf.static.safetyFactor.value.toFixed(1)} (${lowSf.static.safetyFactor.low.toFixed(1)}–${lowSf.static.safetyFactor.high.toFixed(1)}) at full throttle`,
      to: 'at least 2 at the low end of the strength range',
      effect: 'Avoids fatigue cracks at the clamp under repeated full-throttle loads.',
      tradeOff: 'A thicker or wider arm adds mass and drag.',
    })
  }
  const count = (q: ModeRating) => ratings.filter((r) => r === q).length
  const summary = results.length === 0
    ? 'No arm could be analysed: the frame has no arm length, width or thickness.'
    : overall === 'unknown'
      ? 'Arm natural frequencies are calculated, but the rotor speeds are not known yet, so resonance cannot be rated.'
      : `${count('good')} arm mode${count('good') === 1 ? ' is' : 's are'} clear of the rotor excitation, ${count('average')} ${count('average') === 1 ? 'is' : 'are'} crossed during throttle changes and ${count('poor')} ${count('poor') === 1 ? 'sits' : 'sit'} near a hover excitation.`
  return {
    material,
    arms: results,
    overall,
    summary,
    suggestions,
    notes: [
      'Arms are treated as uniform solid rectangular cantilevers clamped at the plate edge; tubes, cut-outs and clamp flexibility change the frequencies.',
      `The laminate's modulus is a researched estimate (${(material.modulusPa.low / 1e9).toFixed(0)}–${(material.modulusPa.high / 1e9).toFixed(0)} GPa); each frequency's range comes from it.`,
      'Excitation is the rotors only (once per revolution and blade pass). Motor electrical and ESC switching frequencies are much higher and are not included.',
      'Every number is a calculation, not a measurement. A tap test or a flight log spectrum confirms the modes.',
    ],
  }
}
