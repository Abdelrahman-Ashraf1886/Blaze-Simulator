import type { EnvironmentDoc, ObstacleDoc } from '../../electron/ipc/contract'

export const TWIN_WORLD_IDS = ['warehouse', 'forest', 'city-street'] as const
export type TwinWorldId = typeof TWIN_WORLD_IDS[number]
type Vec3 = [number, number, number]
type Kind = 'wall' | 'rack' | 'crate' | 'trunk' | 'canopy' | 'rock' | 'building' | 'post'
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
  markings: Marking[]
  environment: EnvironmentDoc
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

const warehouseRacks = [-14, -7, 7, 14].flatMap((y, row) => [-19, -8, 5, 17].map((x, bay) =>
  box(`rack-${row}-${bay}`, 'rack', x, y, 0, [7, 2.3, 5.1], '#607b82')))
const warehouse = world('Warehouse', 'Loading bays, storage racks and a clear central aisle.', '#a1a9aa', '#a7b4b8', [
  box('north-wall', 'wall', 0, 23, 0, [66, 0.55, 8], '#afbbc0'),
  box('south-wall', 'wall', 0, -23, 0, [66, 0.55, 8], '#afbbc0'),
  box('back-wall', 'wall', -33, 0, 0, [0.55, 46, 8], '#bac6c9'),
  ...[-16, 16].map((y, i) => box(`loading-wall-${i}`, 'wall', 33, y, 0, [0.55, 14, 8], '#bec8c9')),
  ...warehouseRacks,
  ...[-18, -12, 12, 18].map((y, i) => box(`loading-crate-${i}`, 'crate', 26, y, 0, [2.9, 2.5, i % 2 ? 2.4 : 1.4], '#a56f42')),
], [
  marking('warehouse-floor', 0, 0, 65, 45, '#899392'),
  marking('warehouse-aisle', 0, 0, 64, 7, '#687679'),
  ...[-3.65, 3.65].map((y, i) => marking(`warehouse-stripe-${i}`, 0, y, 63, 0.16, '#ebbe51')),
  ...Array.from({ length: 12 }, (_, i) => marking(`warehouse-dash-${i}`, (i - 5.5) * 5, 0, 1.7, 0.13, '#e4e8df')),
])

const treePositions: [number, number][] = [
  [-42, -14], [-36, -29], [-32, 15], [-30, 33], [-23, -12], [-22, 23], [-15, -30],
  [-13, 13], [-11, -15], [-4, 25], [2, -23], [5, 15], [12, -12], [14, 28],
  [22, -27], [22, 11], [29, 23], [33, -12], [38, 14], [42, -30], [42, 31],
]
const forest = world('Forest', 'A clearing and a trail between trees, canopies and boulders.', '#61734a', '#b5c8bb',
  [
    ...treePositions.flatMap(([x, y], index) => {
      const height = 3.2 + (index % 5) * 0.55
      return [
        cylinder(`tree-trunk-${index}`, 'trunk', x, y, 0, 0.33 + (index % 3) * 0.09, height, '#6c4e36'),
        cylinder(`tree-crown-${index}`, 'canopy', x, y, height - 0.25, 1.9 + (index % 4) * 0.33,
          3.4 + (index % 3) * 0.65, ['#3f633f', '#4b713d', '#577b47'][index % 3]!),
      ]
    }),
    ...[[-25, 8], [-7, -8], [17, 7], [31, -8]].map(([x, y], i) =>
      box(`boulder-${i}`, 'rock', x!, y!, 0, [1.8, 1.7, 0.8 + 0.17 * i], '#858578')),
  ], [
    marking('forest-trail', 0, 0, 112, 5, '#94836a'),
    marking('forest-clearing', 0, 0, 13, 12, '#9d8a68'),
  ])

const streets = world('City streets', 'A four-way intersection, marked lanes and buildings.', '#a0a29b', '#a9c1d4', [
  ...[-1, 1].flatMap((side) => [-39, -23, 23, 39].flatMap((x, index) =>
    [16, 32].map((y, row) => box(`building-${side}-${row}-${index}`, 'building', x, side * y, 0,
      [12, 12, 8.5 + ((index + row) % 4) * 3.9], ['#7b8d9a', '#ac8871', '#9e9c87', '#899e9c'][(index + row) % 4]!)))),
  ...[-1, 1].flatMap((side) => [-37, -19, 19, 37].map((x, i) =>
    cylinder(`street-post-${side}-${i}`, 'post', x, side * 7.4, 0, 0.15, 5.1, '#454e50'))),
], [
  marking('street-main', 0, 0, 115, 12, '#50575d'),
  marking('street-cross', 0, 0, 12, 103, '#50575d'),
  ...[-1, 1].flatMap((side) => Array.from({ length: 9 }, (_, i) => {
    const distance = side * (12 + i * 5)
    return [marking(`street-x-${side}-${i}`, distance, 0, 2.1, 0.14, '#f5cc5f'),
      marking(`street-y-${side}-${i}`, 0, distance, 0.14, 2.1, '#f5cc5f')]
  }).flat()),
  ...[-1, 1].flatMap((side) => Array.from({ length: 8 }, (_, i) => {
    const offset = (i - 3.5) * 1.25
    return [marking(`crosswalk-x-${side}-${i}`, side * 8, offset, 2.6, 0.42, '#dfdfd2'),
      marking(`crosswalk-y-${side}-${i}`, offset, side * 8, 0.42, 2.6, '#dfdfd2')]
  }).flat()),
])

export const TWIN_WORLDS: Record<TwinWorldId, TwinWorld> = { warehouse, forest, 'city-street': streets }

export function isTwinWorldId(value: unknown): value is TwinWorldId {
  return TWIN_WORLD_IDS.some((id) => id === value)
}
