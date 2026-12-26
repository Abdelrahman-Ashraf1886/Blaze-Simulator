import { Matrix4, Vector3 } from 'three'

/** Parts lower than this stand on a road or plaza. Same value as ON_GROUND in scripts/alamein/world/v9/colliders.py. */
const ON_GROUND_M = 0.35
const upright = new Matrix4().makeRotationX(Math.PI / 2)

/** glTF (y up) to Blaze (z up) at one row of layout.json: x, y, z, yaw in degrees, and three scales. */
export function placementMatrix(row: readonly number[], ground = false): Matrix4 {
  const [x, y, z, yaw, sx, sy, sz] = row as [number, number, number, number, number, number, number]
  return new Matrix4().makeRotationZ(yaw * Math.PI / 180).setPosition(x, y, z < ON_GROUND_M ? 0 : z)
    .scale(new Vector3(sx, sy, ground ? 1e-4 : sz)).multiply(upright)
}

/** What is painted over what: sand, dirt track, roads and areas in the order of campus_v9.json, then lane marks. */
const LAYERS = ['sand', 'dirt-track', 'west-road', 'north-road', 'east-road', 'south-road', 'roundabout', 'roundabout-island', 'inner-west', 'inner-west-2', 'inner-cross', 'inner-cross-2',
  'inner-north', 'inner-east', 'north-gate-road', 'entry-north', 'entry-south', 'west-parking', 'hospital-parking', 'hospital-parking-2', 'garden', 'garden-path', 'garden-circle', 'garden-basin',
  'medical-plaza', 'hospital-terrace', 'S1-court', 'pitch', 'gate-garden-north', 'gate-garden-south', 'gate-inner-garden', 'mosque-garden', 'lane-marks']
export function groundOrder(names: string[]): Map<string, number> {
  const unknown = names.filter((name) => !LAYERS.includes(name))
  if (unknown.length) throw new Error(`Campus ground without a layer: ${unknown.join(', ')}`)
  return new Map(names.map((name) => [name, LAYERS.indexOf(name) + 1]))
}
