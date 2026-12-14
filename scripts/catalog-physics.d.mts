export type Vec3 = [number, number, number]
export type Triangle3 = [Vec3, Vec3, Vec3]

export interface ScultaExtras {
  watertight?: boolean
  non_manifold_edges?: number
  [key: string]: unknown
}

export interface GlbPiece {
  triangles: Triangle3[]
  sculta: ScultaExtras | undefined
}

export interface SolidMoments {
  volume: number
  centroid: Vec3
  xx: number
  yy: number
  zz: number
}

export interface ValueRange {
  value: number
  low: number
  high: number
}

export interface PiecePhysicsSpec {
  rotating: boolean
  inStatedMass?: boolean
  material: string
  density: ValueRange & { source: string }
  fill: ValueRange & { note: string }
  extent: { low: number; high: number; note: string }
}

export interface CalculatedPhysics {
  scultaVersion: string
  sourceSha256: string
  physicsSha256: string
  glbSha256: string
  massG: ValueRange
  rotatingMassG: ValueRange
  fixedMassG: ValueRange
  rotorInertiaGcm2: ValueRange
}

export interface CatalogPhysicsInput {
  statedMass: { g: number; note?: string }
  pieces: Record<string, PiecePhysicsSpec>
  calculated?: CalculatedPhysics
}

export interface PiecePhysicsResult {
  rotating: boolean
  volumeMm3: number
  centroidMm: Vec3
  triangles: number
  sculta: ScultaExtras | undefined
  massG: ValueRange
  inertiaZGcm2: ValueRange
}

export interface CatalogPhysicsResult {
  pieces: Record<string, PiecePhysicsResult>
  massG: ValueRange
  comparisonMassG: ValueRange
  rotatingMassG: ValueRange
  fixedMassG: ValueRange
  rotorInertiaGcm2: ValueRange
}

export function textHash(text: string): string
export function bytesHash(bytes: Uint8Array): string
export function physicsHash(physics: object): string
export function roundSig(value: number, digits?: number): number
export function readGlb(bytes: Uint8Array): { json: Record<string, unknown>; bin: Uint8Array }
export function glbPieces(bytes: Uint8Array): Map<string, GlbPiece>
export function solidMoments(triangles: readonly Triangle3[]): SolidMoments
export function catalogPhysics(bytes: Uint8Array, physics: CatalogPhysicsInput): CatalogPhysicsResult
export function modelProblems(input: { source: string; bytes: Uint8Array; physics: unknown }): string[]
