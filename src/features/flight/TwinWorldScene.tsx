import { lazy, memo, Suspense, useLayoutEffect, useRef } from 'react'
import { Color, Matrix4, Quaternion, Vector3, type InstancedMesh } from 'three'
import { TWIN_WORLDS, type TwinWorldId } from '@/domain/twin-worlds'

import { moverPose, type SimMover } from '@/domain/movers'

import { TerrainMesh } from '../workshop/environment/EnvironmentMeshes'
import { AlameinActor, AlameinScene } from './AlameinScene'

// Its meshes are 4 MB of the bundle, so they load only when that world is opened.
const CampusV9Scene = lazy(() => import('./CampusV9Scene'))

/** Movers at the displayed frame's simulation time, so pause and reset stay in step. */
export function MovingActors({ movers, timeS }: { movers: SimMover[]; timeS: number }) {
  return movers.map((mover) => {
    if ((mover.type === 'box' && /^(moving-bus|bus-\d+)$/.test(mover.id) && mover.halfExtents[0] === 5.975 &&
      mover.halfExtents[1] === 1.25 && mover.halfExtents[2] === 1.455) ||
      (mover.type === 'cylinder' && /^(walker|student)-\d+$/.test(mover.id) && mover.radius < 0.35 && mover.height > 1.4 && mover.height < 2)) {
      return <AlameinActor key={mover.id} mover={mover} timeS={timeS} />
    }
    const { positionM, yawRad } = moverPose(mover, timeS * 1000)
    return <group key={mover.id} position={positionM} rotation-z={yawRad}>
      {mover.type === 'box' ? <mesh>
        <boxGeometry args={[mover.halfExtents[0] * 2, mover.halfExtents[1] * 2, mover.halfExtents[2] * 2]} />
        <meshStandardMaterial color="#256481" roughness={0.85} />
      </mesh> : <mesh rotation-x={Math.PI / 2}>
        <cylinderGeometry args={[mover.radius, mover.radius, mover.height, 16]} />
        <meshStandardMaterial color="#6f7479" roughness={0.85} />
      </mesh>}
    </group>
  })
}

/** Thousands of solids of one shape, drawn together. */
function Solids({ worldId, type }: { worldId: TwinWorldId; type: 'box' | 'cylinder' }) {
  const ref = useRef<InstancedMesh>(null)
  const rows = TWIN_WORLDS[worldId].props.filter(({ obstacle }) => obstacle.type === type)
  const count = rows.length
  useLayoutEffect(() => {
    const [matrix, turn, up] = [new Matrix4(), new Quaternion(), new Vector3(0, 0, 1)]
    TWIN_WORLDS[worldId].props.filter(({ obstacle }) => obstacle.type === type).forEach(({ center, size, color, obstacle }, i) => {
      ref.current!.setMatrixAt(i, matrix.compose(new Vector3(...center), turn.setFromAxisAngle(up, obstacle.yaw ?? 0), new Vector3(...size)))
      ref.current!.setColorAt(i, new Color(color))
    })
    ref.current!.instanceMatrix.needsUpdate = true
    ref.current!.computeBoundingSphere()
  }, [worldId, type])
  return <instancedMesh ref={ref} args={[undefined, undefined, count]}>
    {type === 'box' ? <boxGeometry /> : <cylinderGeometry args={[0.5, 0.5, 1, 8]} onUpdate={(geometry) => {
      if (!geometry.userData.upright) { geometry.rotateX(Math.PI / 2); geometry.userData.upright = true }
    }} />}
    <meshStandardMaterial roughness={0.9} />
  </instancedMesh>
}

export const TwinWorldScene = memo(function TwinWorldScene({ worldId, movers }: { worldId: TwinWorldId; movers?: SimMover[] }) {
  const world = TWIN_WORLDS[worldId]
  if (worldId === 'alamein-v9') return <Suspense fallback={null}><CampusV9Scene /></Suspense>
  if (worldId === 'pine-valley') return <>
    <TerrainMesh grid={world.terrain!.grid} color={world.groundColor} />
    <Solids worldId={worldId} type="cylinder" />
    <Solids worldId={worldId} type="box" />
  </>
  if (worldId === 'old-town') return <>
    <mesh position-z={-0.004}>
      <planeGeometry args={[420, 420]} />
      <meshStandardMaterial color={world.groundColor} roughness={0.95} />
    </mesh>
    <Solids worldId={worldId} type="cylinder" />
    <Solids worldId={worldId} type="box" />
  </>
  return <>
    {world.terrain ? <TerrainMesh grid={world.terrain.grid} color={world.groundColor} /> : <mesh position-z={-0.004}>
      <planeGeometry args={worldId === 'alamein' ? [1400, 1400] : [260, 260]} />
      <meshStandardMaterial color={world.groundColor} roughness={0.95} />
    </mesh>}
    {world.markings.map((mark, i) => <mesh key={mark.id} position={[...mark.center, 0]} renderOrder={i + 1}>
      <planeGeometry args={mark.size} />
      <meshStandardMaterial color={mark.color} roughness={0.9} depthWrite={false}
        polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-4} />
    </mesh>)}
    {worldId === 'alamein' ? <AlameinScene movers={movers} /> : world.props.map(({ obstacle, kind, center, color, size }) => {
      if (movers?.some((mover) => mover.replaces?.includes(obstacle.id))) return null
      const [width, depth, height] = size
      const round = obstacle.type === 'cylinder'
      return <group key={obstacle.id} position={center} rotation-z={obstacle.yaw ?? 0}>
        {kind === 'canopy' ? [
          { position: [0, 0, -height * 0.08] as const, scale: [width * 0.48, width * 0.44, height * 0.38] as const },
          { position: [width * 0.14, -width * 0.13, height * 0.12] as const, scale: [width * 0.31, width * 0.32, height * 0.31] as const },
          { position: [-width * 0.13, width * 0.08, height * 0.19] as const, scale: [width * 0.29, width * 0.34, height * 0.29] as const },
        ].map(({ position, scale }, index) => <mesh key={index} position={position} scale={scale}>
          <icosahedronGeometry args={[1, 1]} />
          <meshStandardMaterial color={color} roughness={1} flatShading />
        </mesh>) : <mesh rotation-x={round ? Math.PI / 2 : 0}>
          {round ? <cylinderGeometry args={[width / 2, width / 2, height, 16]} /> : <boxGeometry args={size} />}
          <meshStandardMaterial color={color} roughness={0.85} />
        </mesh>}
        {kind === 'building' && worldId !== 'city-street' && Array.from({ length: Math.floor(height / 3) }, (_, floor) => {
          const z = -height / 2 + 1.8 + floor * 3
          return <group key={floor} position-z={z}>
            {[-1, 1].map((side) => <group key={side}>
              <mesh position-y={side * (depth / 2 + 0.014)}>
                <boxGeometry args={[width * 0.82, 0.025, 1.05]} />
                <meshStandardMaterial color="#354956" roughness={0.43} metalness={0.3} />
              </mesh>
              <mesh position-x={side * (width / 2 + 0.014)}>
                <boxGeometry args={[0.025, depth * 0.82, 1.05]} />
                <meshStandardMaterial color="#405664" roughness={0.43} metalness={0.3} />
              </mesh>
            </group>)}
          </group>
        })}
        {kind === 'rack' && [-1, 1].flatMap((side) => [-1.4, 0, 1.4].map((z) =>
          <mesh key={`${side}-${z}`} position={[0, side * (depth / 2 + 0.015), z]}>
            <boxGeometry args={[width * 0.96, 0.03, 0.16]} />
            <meshStandardMaterial color="#d69a49" />
          </mesh>))}
        {kind === 'post' && worldId !== 'city-street' && <mesh position-z={height / 2 - 0.14}>
          <sphereGeometry args={[width * 0.47, 10, 8]} />
          <meshStandardMaterial color="#f0e7c6" emissive="#715b30" />
        </mesh>}
      </group>
    })}
  </>
})
