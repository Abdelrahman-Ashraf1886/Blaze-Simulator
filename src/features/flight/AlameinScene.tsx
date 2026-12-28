import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import { Color, InstancedMesh, Matrix4, Object3D } from 'three'
import { alameinLook, coach, HIP_Z, pitch, walkerParts, walkerStep, type Part, type Placement } from '@/domain/alamein-look'
import { moverDistance, moverHeading, moverPose, type SimMover } from '@/domain/movers'

type Instance = { matrix: Matrix4; color: string }
type Group = { key: string; shape: Part['shape']; recess: number; items: Instance[] }

// Details sit millimetres off their wall. A small depth offset keeps them in front of it at campus distances.
// Engineering's floor slabs end 1 cm inside its walls, so they go further back still. Plain bodies are not moved.
const recessOf = (zone: string | undefined, { role }: Part, detailed: boolean) =>
  role === 'window' ? 1.5 : role !== 'body' ? 0 : zone === 'B1_Interior' ? 10 : detailed ? 3 : 0

function batches(placements: Placement[]) {
  const groups = new Map<string, Group>()
  const parent = new Matrix4()
  const local = new Object3D()
  for (const { center, yaw, parts, zone } of placements) {
    parent.makeRotationZ(yaw).setPosition(...center)
    for (const part of parts) {
      const { shape, at, size, color } = part
      local.position.set(...at)
      local.rotation.x = shape === 'column' ? Math.PI / 2 : 0
      if (shape === 'column') local.scale.set(size[0], size[2], size[1])
      else local.scale.set(...size)
      local.updateMatrix()
      const recess = recessOf(zone, part, parts.length > 1)
      const key = `${shape}-${recess}`
      const group = groups.get(key) ?? { key, shape, recess, items: [] }
      group.items.push({ matrix: new Matrix4().multiplyMatrices(parent, local.matrix), color })
      groups.set(key, group)
    }
  }
  return [...groups.values()]
}

// R3F owns and disposes the instances, geometries and materials on unmount.
function Batch({ shape, recess, items }: Omit<Group, 'key'>) {
  const ref = useRef<InstancedMesh>(null)
  useLayoutEffect(() => {
    const mesh = ref.current!
    const tint = new Color()
    items.forEach(({ matrix, color }, i) => {
      mesh.setMatrixAt(i, matrix)
      mesh.setColorAt(i, tint.set(color))
    })
    mesh.instanceMatrix.needsUpdate = true
    mesh.instanceColor!.needsUpdate = true
    mesh.computeBoundingSphere()
  }, [items])
  return <instancedMesh ref={ref} args={[undefined, undefined, items.length]}>
    {shape === 'column' || shape === 'wheel' ? <cylinderGeometry args={[0.5, 0.5, 1, 32]} />
      : shape === 'oval' ? <sphereGeometry args={[0.5, 12, 10]} /> : <boxGeometry />}
    <meshStandardMaterial roughness={0.77} transparent={shape === 'net'} opacity={shape === 'net' ? 0.14 : 1}
      depthWrite={shape !== 'net'} polygonOffset={recess > 0} polygonOffsetUnits={recess} />
  </instancedMesh>
}

const Model = memo(function Model({ placements }: { placements: Placement[] }) {
  const groups = useMemo(() => batches(placements), [placements])
  return groups.map(({ key, ...group }) => <Batch key={key} {...group} />)
})

export const AlameinScene = memo(function AlameinScene({ movers }: { movers?: SimMover[] }) {
  const placements = useMemo(() => [
    ...alameinLook(movers?.flatMap(m => m.replaces ?? [])), pitch(),
  ], [movers])
  return <Model placements={placements} />
})

function local(parts: Part[]): Placement[] {
  return [{ center: [0, 0, 0], yaw: 0, parts }]
}

const SHIRTS = ['#b85f36', '#34718c', '#e8e4da', '#2b2d33', '#7d8f5a', '#c9a24b', '#6b4a78']

function actorModels(mover: SimMover) {
  if (mover.type === 'box') {
    return { body: local(coach(mover.halfExtents.map(v => 2 * v) as Part['size'], mover.path[0]!.positionM[2])), legs: [] }
  }
  const { torso, legs } = walkerParts(SHIRTS[(Number(mover.id.split('-').at(-1)) - 1) % SHIRTS.length]!)
  return { body: local(torso), legs: legs.map(local) }
}

export function AlameinActor({ mover, timeS }: { mover: SimMover; timeS: number }) {
  const { body, legs } = useMemo(() => actorModels(mover), [mover])
  const ms = timeS * 1000
  const { positionM, yawRad } = moverPose(mover, ms)
  // People have no heading of their own: they face where they walk, and stand still when they stop.
  const walk = mover.type === 'cylinder' ? moverHeading(mover, ms) : undefined
  const scale = mover.type === 'cylinder' ? mover.height / 1.8 : 1
  // The legs follow the distance walked, not the time, so a planted foot stays where it is at any speed.
  const step = walk?.moving ? walkerStep(moverDistance(mover, ms) / scale, Number(mover.id.split('-').at(-1)) * 0.618) : undefined
  return <group position={positionM} rotation-z={walk?.yawRad ?? yawRad} scale={scale}>
    <group position-z={-(step?.sink ?? 0)}>
      <Model placements={body} />
      {legs.map((placements, i) => <group key={i} position-z={HIP_Z} rotation-y={-(step?.legs[i]!.angle ?? 0)}>
        <group position-z={-HIP_Z - (step?.legs[i]!.longer ?? 0)}>
          <Model placements={placements} />
        </group>
      </group>)}
    </group>
  </group>
}
