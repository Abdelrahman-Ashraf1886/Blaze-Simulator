/**
 * Researched material strengths, fastener capacities, ESC thresholds, contact stiffnesses
 * and blade station tables for the crash-damage model, converted to SI units.
 *
 * Every number comes from `documentation/validation/damage-sources.md` (task R0, retrieved
 * 2026-12-11) with its source class and, for estimates, its low–high range and cited row.
 * Pure (ADR 0008): no React, three.js, zod or runtime IPC imports.
 */
import type { BladeStation, PartAttachment, PartKind, Sourced } from '../../electron/ipc/contract'

const SRC = 'documentation/validation/damage-sources.md'

// ---- Materials (SI: Pa, kg/m³) -----------------------------------------------------------

export const CFRP_UD_FLEXURAL_STRENGTH_PA: Sourced = {
  value: 1470e6,
  source: 'stated',
  note: `${SRC}, Materials row 1 (CFRP flexural strength, unidirectional, 60 % fibre, T700S/epoxy): 1470 MPa, Toray T700S data sheet CFA-005 (ASTM D-790)`,
}

export const CFRP_UD_FLEXURAL_MODULUS_PA: Sourced = {
  value: 120e9,
  source: 'stated',
  note: `${SRC}, Materials row 2 (CFRP flexural modulus, unidirectional): 120 GPa (17.5 Msi), Toray T700S data sheet CFA-005`,
}

export const CFRP_TRANSVERSE_TENSILE_STRENGTH_PA: Sourced = {
  value: 69e6,
  source: 'stated',
  note: `${SRC}, Materials row 3 (CFRP 90-degree tensile strength): 69 MPa (10 ksi), Toray T700S data sheet CFA-005`,
}

export const CFRP_INTERLAMINAR_SHEAR_STRENGTH_PA: Sourced = {
  value: 90e6,
  source: 'stated',
  note: `${SRC}, Materials row 4 (CFRP interlaminar shear strength): 90 MPa (13 ksi), Toray T700S data sheet CFA-005 (ASTM D-2344)`,
}

export const CFRP_PLATE_FLEXURAL_STRENGTH_PA: Sourced = {
  value: 700e6,
  low: 450e6,
  high: 900e6,
  source: 'estimate',
  note: `${SRC}, Materials row 5 (CFRP flexural strength, frame-plate laminate, woven or cross-ply 2–3 mm): 700 MPa (450–900 MPa estimate, 0.3–0.6 of UD)`,
}

export const CFRP_PLATE_FLEXURAL_MODULUS_PA: Sourced = {
  value: 55e9,
  low: 40e9,
  high: 70e9,
  source: 'estimate',
  note: `${SRC}, Materials row 6 (CFRP flexural modulus, frame-plate laminate): 55 GPa (40–70 GPa estimate, woven or 0/90 layup)`,
}

export const CFRP_LAMINATE_DENSITY_KG_M3: Sourced = {
  value: 1550,
  low: 1450,
  high: 1650,
  source: 'calculated',
  note: `${SRC}, Materials row 7 (CFRP density, laminate): 1550 kg/m³ (1.55 g/cm³, 1.45–1.65 g/cm³), rule of mixtures at 60 % T700S fibre (1.80 g/cm³, Toray CFA-005) and 1.2 g/cm³ epoxy`,
}

export const CFRP_PROPELLER_FLEXURAL_STRENGTH_PA: Sourced = {
  value: 700e6,
  low: 400e6,
  high: 1000e6,
  source: 'estimate',
  note: `${SRC}, Materials row 8 (CFRP propeller flexural strength, T-Motor CF+Epoxy): 700 MPa (400–1000 MPa estimate for moulded CF+Epoxy)`,
}

export const PA6_GF30_FLEXURAL_STRENGTH_PA: Sourced = {
  value: 270e6,
  low: 180e6,
  high: 270e6,
  source: 'stated',
  note: `${SRC}, Materials row 9 (PA6-GF30 flexural strength, glass-filled nylon): 270 MPa dry / 180 MPa conditioned, BASF Ultramid B3EG6 (ISO 178, 23 °C)`,
}

export const PA6_GF30_FLEXURAL_MODULUS_PA: Sourced = {
  value: 8600e6,
  low: 5000e6,
  high: 8600e6,
  source: 'stated',
  note: `${SRC}, Materials row 10 (PA6-GF30 flexural modulus): 8600 MPa dry / 5000 MPa conditioned, BASF Ultramid B3EG6 (ISO 178)`,
}

export const PA6_GF30_TENSILE_STRENGTH_PA: Sourced = {
  value: 185e6,
  low: 115e6,
  high: 185e6,
  source: 'stated',
  note: `${SRC}, Materials row 11 (PA6-GF30 tensile strength at break): 185 MPa dry / 115 MPa conditioned, BASF Ultramid B3EG6 (ISO 527)`,
}

export const PA6_GF30_DENSITY_KG_M3: Sourced = {
  value: 1360,
  source: 'stated',
  note: `${SRC}, Materials row 12 (PA6-GF30 density): 1360 kg/m³, BASF Ultramid B3EG6 (ISO 1183)`,
}

/** PA6-GF30 used as an unconfirmed stand-in when a propeller states no material (e.g. APC MR, Materials row 14). */
export const UNCONFIRMED_NYLON_PROP_MATERIAL: { densityKgM3: Sourced; modulusPa: Sourced; strengthPa: Sourced } = {
  densityKgM3: {
    value: 1360,
    low: 1350,
    high: 1400,
    source: 'estimate',
    note: `${SRC}, Materials rows 12–14 (APC MR / unstated propeller material stand-in): 1360 kg/m³ PA6-GF30 density within 1350–1400 kg/m³ typical glass-nylon range (Mili et al., Table I)`,
  },
  modulusPa: {
    value: 8600e6,
    low: 5000e6,
    high: 8600e6,
    source: 'estimate',
    note: `${SRC}, Materials rows 10 and 14 (APC MR / unstated propeller material stand-in): PA6-GF30 flexural modulus 8600 MPa dry / 5000 MPa conditioned (BASF Ultramid B3EG6)`,
  },
  strengthPa: {
    value: 270e6,
    low: 180e6,
    high: 270e6,
    source: 'estimate',
    note: `${SRC}, Materials rows 9 and 14 (APC MR / unstated propeller material stand-in): PA6-GF30 flexural strength 270 MPa dry / 180 MPa conditioned (BASF Ultramid B3EG6)`,
  },
}

export const CFRP_MATRIX_CRACKING_ONSET_FRACTION: Sourced = {
  value: 0.6,
  low: 0.4,
  high: 0.8,
  source: 'estimate',
  note: `${SRC}, Crash and drop tests note (CFRP matrix cracking onset under flexure): 0.6 of ultimate flexural strength (0.4–0.8 estimate)`,
}

// ---- Fasteners and attachments (SI: N, N/m²) ---------------------------------------------

export type ScrewSize = 'M2' | 'M2.5' | 'M3'

export const M3_STEEL_TENSILE_CAPACITY_N: Sourced = {
  value: 4000,
  low: 3000,
  high: 4500,
  source: 'calculated',
  note: `${SRC}, Fasteners row 1 (M3 steel screw class 8.8 tensile capacity): 4.0 kN (3.0–4.5 kN, 5.03 mm² × 800 MPa)`,
}

export const STEEL_SCREW_HOLDING_FORCE_N: Record<ScrewSize, Sourced> = {
  M2: {
    value: 150,
    low: 80,
    high: 300,
    source: 'estimate',
    note: `${SRC}, Fasteners row 2 (M2 steel screw into plastic or aluminium standoff): 150 N per fastener (80–300 N estimate)`,
  },
  'M2.5': {
    value: 250,
    low: 130,
    high: 500,
    source: 'estimate',
    note: `${SRC}, Fasteners row 2 (M2.5 steel screw into plastic or aluminium standoff): 250 N per fastener (130–500 N estimate)`,
  },
  M3: {
    value: 400,
    low: 200,
    high: 800,
    source: 'estimate',
    note: `${SRC}, Fasteners row 2 (M3 steel screw into plastic or aluminium standoff): 400 N per fastener (200–800 N estimate)`,
  },
}

export const NYLON_SCREW_HOLDING_FORCE_N: Record<ScrewSize, Sourced> = {
  M2: {
    value: 40,
    low: 20,
    high: 80,
    source: 'estimate',
    note: `${SRC}, Fasteners row 3 (M2 nylon screw tensile capacity): 40 N per fastener (20–80 N estimate)`,
  },
  'M2.5': {
    value: 70,
    low: 35,
    high: 130,
    source: 'estimate',
    note: `${SRC}, Fasteners row 3 (M2.5 nylon screw tensile capacity): 70 N per fastener (35–130 N estimate)`,
  },
  M3: {
    value: 110,
    low: 60,
    high: 200,
    source: 'estimate',
    note: `${SRC}, Fasteners row 3 (M3 nylon screw tensile capacity): 110 N per fastener (60–200 N estimate)`,
  },
}

/** 30 N/cm² = 300,000 N/m² (1 cm² = 1e-4 m²). */
export const STRAP_SHEAR_STRENGTH_PA: Sourced = {
  value: 30e4,
  low: 10e4,
  high: 60e4,
  source: 'estimate',
  note: `${SRC}, Fasteners row 4 (hook-and-loop strap, shear holding force): 30 N/cm² of overlap (10–60 N/cm² estimate)`,
}

/** 5 N/cm² = 50,000 N/m². */
export const STRAP_PEEL_STRENGTH_PA: Sourced = {
  value: 5e4,
  low: 2e4,
  high: 10e4,
  source: 'estimate',
  note: `${SRC}, Fasteners row 5 (hook-and-loop strap, peel normal holding force): 5 N/cm² (2–10 N/cm² estimate)`,
}

/** 10 N/cm² = 100,000 N/m². */
export const FOAM_TAPE_SHEAR_STRENGTH_PA: Sourced = {
  value: 10e4,
  low: 5e4,
  high: 25e4,
  source: 'estimate',
  note: `${SRC}, Fasteners row 6 (double-sided foam tape, shear): 10 N/cm² (5–25 N/cm² estimate)`,
}

export const PART_DETACH_HOLDING_RATIO: Sourced = {
  value: 2.0,
  low: 1.5,
  high: 3.0,
  source: 'estimate',
  note: `${SRC}, Fasteners row 7 (loosened-to-detached ratio of holding force): loosened at 1.0×, detached at 2.0× (1.5–3.0× estimate)`,
}

export type MountedPartKind = Exclude<PartKind, 'motor' | 'propeller'>

/** Default attachment method and fastener count when `part.attachment` is unset. */
export const KIND_DEFAULT_ATTACHMENT: Record<MountedPartKind, { attachment: PartAttachment; fasteners: number }> = {
  battery: { attachment: 'strap', fasteners: 1 },
  'flight-controller': { attachment: 'standoffs', fasteners: 4 },
  esc: { attachment: 'standoffs', fasteners: 4 },
  gps: { attachment: 'tape', fasteners: 1 },
  camera: { attachment: 'screws', fasteners: 2 },
  sensor: { attachment: 'tape', fasteners: 1 },
  'landing-gear': { attachment: 'screws', fasteners: 4 },
  payload: { attachment: 'screws', fasteners: 4 },
  custom: { attachment: 'screws', fasteners: 4 },
}

// ---- Battery (SI: N) ---------------------------------------------------------------------

export const LIPO_CRUSH_FORCE_N: Sourced = {
  value: 2000,
  low: 500,
  high: 20000,
  source: 'estimate',
  note: `${SRC}, Battery row 1 (LiPo pouch pack, crush force to internal short circuit): 2000 N (500–20000 N estimate)`,
}

export const LIPO_PUNCTURE_FORCE_N: Sourced = {
  value: 300,
  low: 100,
  high: 1000,
  source: 'estimate',
  note: `${SRC}, Battery row 2 (LiPo pack, puncture force with a sharp tip): 300 N (100–1000 N estimate)`,
}

// ---- ESC behaviour (AM32) ----------------------------------------------------------------

export const AM32_STALL_SPEED_FRACTION: Sourced = {
  value: 0.1,
  low: 0.05,
  high: 0.25,
  source: 'estimate',
  note: `${SRC}, ESC behaviour row 4 (AM32 stall-protection speed): 10 % of max speed (5–25 % estimate)`,
}

export const AM32_STALL_BOOST_MAX: Sourced = {
  value: 0.25,
  low: 0.1,
  high: 0.5,
  source: 'estimate',
  note: `${SRC}, ESC behaviour row 5 (AM32 stall boost, largest added duty): 0.25 duty fraction (0.1–0.5 estimate)`,
}

export const AM32_DESYNC_THROTTLE_FACTOR: Sourced = {
  value: 0.5,
  low: 0.25,
  high: 0.75,
  source: 'estimate',
  note: `${SRC}, ESC behaviour row 6 (AM32 desync throttle multiplier until recovered): 0.5 (0.25–0.75 estimate)`,
}

export const AM32_DESYNC_DECEL_RAD_PER_S2: Sourced = {
  value: 30000,
  low: 10000,
  high: 100000,
  source: 'estimate',
  note: `${SRC}, ESC behaviour row 7 (lost sync deceleration threshold): 30000 rad/s² (10000–100000 rad/s² estimate)`,
}

// ---- Contact stiffness (SI: N/m; 1 N/mm = 1000 N/m) --------------------------------------

export const LIPO_CONTACT_STIFFNESS_N_PER_M: Sourced = {
  value: 50e3,
  low: 10e3,
  high: 200e3,
  source: 'estimate',
  note: `${SRC}, Contact stiffness row 1 (LiPo pack under a hard part): 50 N/mm = 50 kN/m (10–200 N/mm estimate)`,
}

export const PCB_STACK_CONTACT_STIFFNESS_N_PER_M: Sourced = {
  value: 300e3,
  low: 100e3,
  high: 1500e3,
  source: 'estimate',
  note: `${SRC}, Contact stiffness row 2 (PCB stack on standoffs, normal load): 300 N/mm = 300 kN/m (100–1500 N/mm estimate)`,
}

// ---- Blade stations (SI: m, m², m⁴, m³) --------------------------------------------------

/** Blade root fraction of tip radius from R0 Blade stations ("0.14 is just outside the 0.12 R root") and p13x44.sculta ROOT_F. */
export const BLADE_HUB_RADIUS_FRACTION = 0.12

const st = (rMm: number, areaMm2: number, iMm4: number, zMm3: number): BladeStation => ({
  rM: rMm * 1e-3,
  areaM2: areaMm2 * 1e-6,
  secondMomentM4: iMm4 * 1e-12,
  sectionModulusM3: zMm3 * 1e-9,
})

export interface CatalogBladeTable {
  componentId: string
  name: string
  tipRadiusM: number
  source: 'calculated' | 'stated'
  note: string
  stations: readonly BladeStation[]
}

export const R0_BLADE_TABLES: readonly CatalogBladeTable[] = [
  {
    componentId: '0b593a6b-7366-57ee-88a6-f71140d38214',
    name: 'T-Motor P13x4.4',
    tipRadiusM: 0.1651,
    source: 'calculated',
    note: `${SRC}, Blade stations (T-Motor P13x4.4, R = 165.1 mm, integrated from src/three/catalog/p13x44.sculta)`,
    stations: [
      st(23.1, 21.99, 3.928, 4.366),
      st(38.0, 30.07, 7.055, 6.829),
      st(52.8, 35.85, 9.618, 8.686),
      st(67.7, 38.65, 10.701, 9.491),
      st(82.5, 38.28, 10.034, 9.124),
      st(97.4, 35.01, 8.001, 7.769),
      st(112.3, 29.40, 5.370, 5.816),
      st(127.1, 22.30, 2.934, 3.732),
      st(142.0, 14.73, 1.212, 1.943),
      st(156.8, 2.94, 0.046, 0.168),
    ],
  },
  {
    componentId: '5a8f99af-4271-5877-b66e-3170dbccfe98',
    name: 'T-Motor P15x5',
    tipRadiusM: 0.1905,
    source: 'calculated',
    note: `${SRC}, Blade stations (T-Motor P15x5, R = 190.5 mm, integrated from src/three/catalog/p15x5.sculta)`,
    stations: [
      st(26.7, 29.28, 6.962, 6.708),
      st(43.8, 40.03, 12.505, 10.490),
      st(61.0, 47.73, 17.048, 13.344),
      st(78.1, 51.45, 18.967, 14.579),
      st(95.2, 50.97, 17.786, 14.016),
      st(112.4, 46.61, 14.182, 11.935),
      st(129.5, 39.14, 9.518, 8.934),
      st(146.7, 29.69, 5.200, 5.734),
      st(163.8, 19.61, 2.148, 2.985),
      st(181.0, 3.92, 0.081, 0.258),
    ],
  },
  {
    componentId: 'fa9ebd61-c209-545c-94c2-ab6bbb2659a8',
    name: 'APC 10x4.5MR',
    tipRadiusM: 0.127,
    source: 'calculated',
    note: `${SRC}, Blade stations (APC 10x4.5MR, R = 127 mm, elliptical section from 10x45MR-PERF.PE0 chord and thickness)`,
    stations: [
      st(17.8, 40.66, 23.401, 15.422),
      st(29.2, 48.63, 19.966, 15.579),
      st(40.6, 51.61, 17.976, 15.229),
      st(52.1, 48.59, 14.815, 13.415),
      st(63.5, 41.67, 10.369, 10.394),
      st(74.9, 34.09, 6.730, 7.574),
      st(86.4, 26.35, 3.968, 5.113),
      st(97.8, 18.77, 2.012, 3.073),
      st(109.2, 11.87, 0.812, 1.552),
      st(120.6, 6.06, 0.214, 0.569),
    ],
  },
  {
    componentId: '6ea303fa-bca1-5543-9e3a-cc5524a8eb3d',
    name: 'APC 11x4.5MR',
    tipRadiusM: 0.1397,
    source: 'calculated',
    note: `${SRC}, Blade stations (APC 11x4.5MR, R = 139.7 mm, elliptical section from 11x45MR-PERF.PE0 chord and thickness)`,
    stations: [
      st(19.6, 47.66, 34.145, 20.169),
      st(32.1, 57.18, 29.286, 20.461),
      st(44.7, 60.68, 26.367, 20.000),
      st(57.3, 57.04, 21.665, 17.577),
      st(69.8, 48.84, 15.112, 13.584),
      st(82.4, 39.94, 9.802, 9.893),
      st(95.0, 30.87, 5.782, 6.680),
      st(107.6, 21.98, 2.926, 4.010),
      st(120.1, 13.91, 1.184, 2.029),
      st(132.7, 7.12, 0.314, 0.748),
    ],
  },
  {
    componentId: '55f67cb7-059d-5799-b653-329e351076a0',
    name: 'APC 12x4.5MR',
    tipRadiusM: 0.1524,
    source: 'calculated',
    note: `${SRC}, Blade stations (APC 12x4.5MR, R = 152.4 mm, elliptical section from 12x45MR-PERF.PE0 chord and thickness)`,
    stations: [
      st(21.3, 56.25, 47.521, 25.850),
      st(35.1, 67.91, 41.287, 26.476),
      st(48.8, 72.05, 37.140, 25.865),
      st(62.5, 67.72, 30.508, 22.728),
      st(76.2, 57.98, 21.270, 17.559),
      st(89.9, 47.45, 13.827, 12.807),
      st(103.6, 36.64, 8.129, 8.629),
      st(117.3, 26.14, 4.141, 5.202),
      st(131.1, 16.49, 1.662, 2.618),
      st(144.8, 8.44, 0.440, 0.964),
    ],
  },
]

export const CATALOG_BLADE_TABLES: Readonly<Record<string, CatalogBladeTable>> = Object.fromEntries(
  R0_BLADE_TABLES.map((t) => [t.componentId, t]),
)

/** Uniform geometric scaling of a blade station table by diameter ratio `scale = R / R_ref`. */
export function scaleBladeStations(stations: readonly BladeStation[], scale: number): BladeStation[] {
  const s2 = scale * scale
  const s3 = s2 * scale
  const s4 = s2 * s2
  return stations.map((x) => ({
    rM: x.rM * scale,
    areaM2: x.areaM2 * s2,
    secondMomentM4: x.secondMomentM4 * s4,
    sectionModulusM3: x.sectionModulusM3 * s3,
  }))
}

/** Nearest researched blade station table by tip radius (equivalently diameter). */
export function nearestBladeTable(tipRadiusM: number): CatalogBladeTable {
  let best = R0_BLADE_TABLES[0]!
  let bestDiff = Math.abs(tipRadiusM - best.tipRadiusM)
  for (let i = 1; i < R0_BLADE_TABLES.length; i++) {
    const candidate = R0_BLADE_TABLES[i]!
    const diff = Math.abs(tipRadiusM - candidate.tipRadiusM)
    if (diff < bestDiff) {
      best = candidate
      bestDiff = diff
    }
  }
  return best
}
