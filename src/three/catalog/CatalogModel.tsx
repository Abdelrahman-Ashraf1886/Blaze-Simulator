import { useLoader } from '@react-three/fiber'
import { Component, Suspense, useMemo, type ReactNode } from 'react'
import type { Mesh, MeshStandardMaterial } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { Spin } from '../../../electron/ipc/contract'
import { materials } from '../materials'
import { UP_ROTATION } from '../model-units'
import { catalogScaleX, type CatalogModelInfo } from './index'

/** A bundled library model; `fallback` is drawn while it loads, or if it cannot be. */
export function CatalogModel({ model, fallback, propellerSpin }: { model: CatalogModelInfo; fallback: ReactNode; propellerSpin?: Spin }) {
  return (
    <FallbackBoundary fallback={fallback}>
      <Suspense fallback={fallback}>
        <Loaded model={model} scaleX={catalogScaleX(propellerSpin)} />
      </Suspense>
    </FallbackBoundary>
  )
}

function Loaded({ model, scaleX }: { model: CatalogModelInfo; scaleX: number }) {
  const gltf = useLoader(GLTFLoader, model.url)
  // One copy per part: the geometry is shared, and so are the app's own materials (matched by name).
  const scene = useMemo(() => {
    const copy = gltf.scene.clone()
    const shared = materials()
    copy.traverse((o) => {
      const mesh = o as Mesh
      if (mesh.isMesh) mesh.material = shared[(mesh.material as MeshStandardMaterial).name as keyof typeof shared] ?? mesh.material
    })
    return copy
  }, [gltf])
  return (
    <group name={`catalog:${model.name}`} quaternion={UP_ROTATION.y} scale={[scaleX, 1, 1]}>
      <primitive object={scene} />
    </group>
  )
}

/** React logs the error; the part stays visible as its fallback. */
class FallbackBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}
