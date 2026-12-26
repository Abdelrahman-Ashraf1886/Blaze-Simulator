import type { EnvironmentDoc, ObstacleDoc } from '../../electron/ipc/contract'

import { alameinSource, alameinEntityIds } from './alamein-registered'
import pineForestSource from './pine-forest-terrain.json'
import carlaColliders from './carla-town10-colliders.json'
import carlaTerrainSource from './carla-town10-terrain.json'
import campusV9Colliders from './campus-v9-colliders.json'
import warehouseColliders from './warehouse-colliders.json'
import { terrainHeightAt, type TerrainGrid } from './terrain'

export const TWIN_WORLD_IDS = ['warehouse', 'forest', 'city-street', 'alamein', 'alamein-v9'] as const
export type TwinWorldId = typeof TWIN_WORLD_IDS[number]
type Vec3 = [number, number, number]
type Kind = 'wall' | 'rack' | 'crate' | 'trunk' | 'canopy' | 'rock' | 'building' | 'post' | 'vehicle'
type Prop = {
  kind: Kind
  obstacle: ObstacleDoc
  center: Vec3
  color: string
  size: Vec3
}
type Marking = { id: string; center: [number, number]; size: [number, number]; color: string }
type TwinWorld = {
  name: string
  description: string
  groundColor: string
  skyColor: string
  props: Prop[]
  spawnXYM?: [number, number]
  markings: Marking[]
  environment: EnvironmentDoc
  terrain?: { id: string; grid: TerrainGrid }
}

const surface = { friction: 0.65, restitution: 0.05 }

function box(id: string, kind: Kind, x: number, y: number, baseZ: number, size: Vec3, color: string): Prop {
  const center: Vec3 = [x, y, baseZ + size[2] / 2]
  return { kind, center, size, color, obstacle: { ...surface, id, name: id, center, size, yaw: 0, type: 'box' } }
}

function cylinder(id: string, kind: Kind, x: number, y: number, baseZ: number, radius: number, height: number, color: string): Prop {
  const center: Vec3 = [x, y, baseZ + height / 2]
  return {
    kind, center, size: [radius * 2, radius * 2, height], color,
    obstacle: { ...surface, id, name: id, center, radius, height, yaw: 0, type: 'cylinder' },
  }
}

const marking = (id: string, x: number, y: number, width: number, length: number, color: string): Marking =>
  ({ id, center: [x, y], size: [width, length], color })

function world(name: string, description: string, groundColor: string, skyColor: string, props: Prop[], markings: Marking[]): TwinWorld {
  return { name, description, groundColor, skyColor, props, markings, environment: { ground: { ...surface }, obstacles: props.map((prop) => prop.obstacle) } }
}

const warehouse = world('Warehouse', 'Loading bays, stocked racks and a clear central aisle.', '#a1a9aa', '#a7b4b8',
  warehouseColliders.map(({ id, center: [x, y, z], size: [width, depth, height] }) =>
    box(id, 'wall', x!, y!, z! - height! / 2, [width!, depth!, height!],
      id.includes('carton') || id.includes('crate') ? '#a56f42' : '#607b82')), [
  marking('warehouse-floor', 0, 0, 65, 45, '#899392'),
  marking('warehouse-aisle', 0, 0, 64, 7, '#687679'),
  ...[-3.65, 3.65].map((y, i) => marking(`warehouse-stripe-${i}`, 0, y, 63, 0.16, '#ebbe51')),
  ...Array.from({ length: 12 }, (_, i) => marking(`warehouse-dash-${i}`, (i - 5.5) * 5, 0, 1.7, 0.13, '#e4e8df')),
])

function bundledTerrain(id: string, source: {
  rows: number; columns: number; cellSizeM: number; cornerM: number[]; heightsM: number[]
}): { id: string; grid: TerrainGrid } {
  return { id, grid: {
    rows: source.rows,
    columns: source.columns,
    cellSizeM: source.cellSizeM,
    cornerM: [source.cornerM[0]!, source.cornerM[1]!],
    heightsM: Float64Array.from(source.heightsM),
  } }
}

const forestTerrain = bundledTerrain('blaze-builtin-forest-terrain', pineForestSource)
const forestWorld = world('Forest', 'Poly Haven pine and fir woodland with uneven terrain and a clear launch area.',
  '#61734a', '#b5c8bb', pineForestSource.trunks.map(({ base: [x, y, z], radius, height }, index) =>
    cylinder(`tree-trunk-${index}`, 'trunk', x!, y!,
      (terrainHeightAt(forestTerrain.grid, x!, y!) ?? z!) - 0.12, radius, height, '#6c4e36')), [])
const forest: TwinWorld = {
  ...forestWorld,
  terrain: forestTerrain,
  environment: { ...forestWorld.environment, terrain: { ...surface, assetId: forestTerrain.id } },
}

const carlaTerrain = bundledTerrain('blaze-builtin-carla-town10-terrain', carlaTerrainSource)
const city = world('City streets', 'CARLA Town10HD streets, fa?ades, street furniture and layered road markings.',
  '#a0a29b', '#a9c1d4', carlaColliders.map(({ kind, center: [x, y, z], size: [width, depth, height], yaw }, index) => {
    const id = `town10-${kind}-${index}`
    const shape: Kind = kind === 'streetlight' ? 'post' : kind === 'building' ? 'building' : 'vehicle'
    const prop = box(id, shape, x!, y!, z! - height! / 2, [width!, depth!, height!], '#767d82')
    return { ...prop, obstacle: { ...prop.obstacle, yaw } }
  }), [])
const streets: TwinWorld = {
  ...city,
  terrain: carlaTerrain,
  environment: { ...city.environment, terrain: { ...surface, assetId: carlaTerrain.id } },
}

if (alameinEntityIds.length !== alameinSource.length) {
  throw new Error('Alamein entity ID count does not match collider count')
}
// Read the exported geometry in Blaze metres, preserving the yaw of every box.
const alameinProps: Prop[] = alameinSource.map((row, index) => {
  const id = alameinEntityIds[index]!
  const [x, y, z] = row.center
  if (row.type === 'cylinder' && row.radius !== undefined && row.height !== undefined) {
    const prop = cylinder(id, 'post', x!, y!, z! - row.height / 2, row.radius, row.height, '#7a8083')
    return { ...prop, obstacle: { ...prop.obstacle, name: row.id } }
  }
  if (row.type !== 'box' || !row.size || row.yaw === undefined) {
    throw new Error('Invalid Alamein obstacle ' + row.id)
  }
  const [w, d, h] = row.size
  const kind: Kind = row.kind === 'vehicle' ? 'vehicle' : 'wall'
  const prop = box(id, kind, x!, y!, z! - h! / 2, [w!, d!, h!], kind === 'vehicle' ? '#256481' : row.zone.startsWith('B1') ? '#eee7d8' : '#b0a999')
  return { ...prop, obstacle: { ...prop.obstacle, name: row.id, yaw: row.yaw } }
})
const alamein = world('AAST New Alamein', 'Engineering atrium and surrounding campus · registered V8 flight geometry',
  '#bfae94', '#aabecb', alameinProps, [])
// 10 m outward from the first Engineering step along the V8 façade normal.
alamein.spawnXYM = [437.76407, 99.96612]

// The campus as it stands today, made by scripts/alamein/world/v9/colliders.py from the files that place its meshes.
const V9_LOOK: Record<string, [Kind, string]> = {
  building: ['wall', '#d3c8b6'], frame: ['wall', '#a19c93'], wall: ['wall', '#d3c8b6'], roof: ['wall', '#8c9196'], furniture: ['wall', '#7a6a58'],
  vehicle: ['vehicle', '#a9aeb4'], post: ['post', '#7a8083'], tree: ['canopy', '#5f7548'], kerb: ['wall', '#a9a69c'],
}
const alameinV9 = world('AAST New Alamein V9', 'The whole campus as it stands today, with its V9 buildings, gardens and parked cars. Positions and heights are estimates.',
  '#c9b592', '#aabecb', (campusV9Colliders as { id: string; kind: string; type: string; center: number[]; size?: number[]; yaw?: number; radius?: number; height?: number }[]).map((row) => {
    const look = V9_LOOK[row.kind]
    const [x, y, z] = row.center as Vec3
    if (look && row.type === 'cylinder' && row.radius !== undefined && row.height !== undefined) {
      return cylinder(row.id, look[0], x, y, z - row.height / 2, row.radius, row.height, look[1])
    }
    if (!look || row.type !== 'box' || !row.size || row.yaw === undefined) throw new Error('Invalid V9 campus obstacle ' + row.id)
    const prop = box(row.id, look[0], x, y, z - row.size[2]! / 2, row.size as Vec3, look[1])
    return { ...prop, obstacle: { ...prop.obstacle, yaw: row.yaw } }
  }), [])
alameinV9.spawnXYM = alamein.spawnXYM

export const TWIN_WORLDS: Record<TwinWorldId, TwinWorld> = { warehouse, forest, 'city-street': streets, alamein, 'alamein-v9': alameinV9 }

/** Worlds the Unreal viewer can show. It has no matching collision check for the V9 campus yet, so that one uses the app's own view. */
export const unrealHasWorld = (id: TwinWorldId | undefined) => id !== 'alamein-v9'

export function isTwinWorldId(value: unknown): value is TwinWorldId {
  return TWIN_WORLD_IDS.some((id) => id === value)
}
