import { Suspense, use, useMemo, type ReactNode } from 'react'
import type { AssemblyPart, Spin } from '../../../electron/ipc/contract'
import { FallbackBoundary } from '../catalog/CatalogModel'
import { catalogScaleX } from '../catalog'
import { UP_ROTATION } from '../model-units'
import { libraryModelYaw, libraryModelZ } from './index'
import { loadLibraryScene } from './load-scene'

type ModelProps = { id: string; part?: AssemblyPart; spin?: Spin }

export function LibraryModel({ fallback, children, ...props }: ModelProps & { fallback: ReactNode; children?: ReactNode }) {
  return (
    <FallbackBoundary key={props.id} fallback={fallback}>
      <Suspense fallback={fallback}>
        <Loaded {...props} />
        {children}
      </Suspense>
    </FallbackBoundary>
  )
}

function Loaded({ id, part, spin }: ModelProps) {
  const { scene } = use(loadLibraryScene(id))
  const model = useMemo(() => scene.clone(), [scene])
  const yaw = libraryModelYaw(part?.kind ?? '')
  const z = part ? libraryModelZ(id, part.shape) : 0
  return (
    <group name={`library:${id}`} position-z={z} rotation-z={yaw} scale-x={catalogScaleX(spin)} dispose={null}>
      <group quaternion={UP_ROTATION.y}><primitive object={model} /></group>
    </group>
  )
}
