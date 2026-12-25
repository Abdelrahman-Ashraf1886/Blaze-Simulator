import '@/three/setup'
import { OrbitControls } from '@react-three/drei'
import { Canvas, useLoader, useThree } from '@react-three/fiber'
import { Component, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { assetUrl, type AssetInfo } from '../../../electron/ipc/contract'
import { Loading } from '@/components/loading'
import { Button } from '@/components/ui/button'
import { placeModel } from '@/three/model-units'
import { SceneEnvironment } from '@/three/scene-environment'

const unavailable = (
  <p role="status" data-testid="board-preview-error" className="p-3 text-warn">
    Unable to display the 3D model. Check WebGL and the imported file. Copper routes are still available.
  </p>
)

class PreviewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? unavailable : this.props.children }
}

type Face = { bottom: boolean }

function BoardModel({ asset, face, onReady }: { asset: AssetInfo; face: Face; onReady: (ready: boolean) => void }) {
  const { scene } = useLoader(GLTFLoader, assetUrl(asset.id))
  // Blender emits static meshes. Keep the cached scene available for the Workshop.
  const model = useMemo(() => scene.clone(), [scene])
  const { rotation, offset, extent: [width, height, depth] } = placeModel(asset.bounds, 'm', 'y')
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null)
  const { width: w, height: h } = useThree((s) => s.size)
  const get = useThree((s) => s.get)
  const zoom = .9 * Math.min(w / width, h / height)
  const distance = Math.hypot(width, height, depth)

  useLayoutEffect(() => {
    const { camera, invalidate } = get()
    camera.position.set(0, 0, distance)
    camera.zoom = zoom
    camera.updateProjectionMatrix()
    controls.current?.target.set(0, 0, 0)
    controls.current?.update()
    invalidate()
  }, [face, get, distance, zoom])
  useEffect(() => onReady(true), [onReady])

  return (
    <>
      <OrbitControls ref={controls} rotateSpeed={0.55} enableDamping={false} minZoom={zoom / 4} maxZoom={zoom * 80} />
      {/* Flip about X to read the underside annotations in their native orientation. */}
      <group rotation-x={face.bottom ? Math.PI : 0} dispose={null}>
        <group quaternion={rotation}>
          <primitive object={model} position={offset} />
        </group>
      </group>
    </>
  )
}

function Preview({ asset }: { asset: AssetInfo }) {
  const [face, setFace] = useState<Face>({ bottom: false })
  const [ready, setReady] = useState(false)
  const distance = Math.hypot(...placeModel(asset.bounds, 'm', 'y').extent)
  return (
    <div data-testid="board-preview" data-ready={ready} className="min-w-0">
      <div className="relative h-44 overflow-hidden rounded-sm bg-chrome">
        <Canvas flat orthographic camera={{ position: [0, 0, distance], up: [0, 1, 0], near: distance / 1000, far: distance * 3 }}
          frameloop="demand" dpr={[1, 2]} gl={{ antialias: true }} fallback={unavailable}>
          <SceneEnvironment />
          <ambientLight intensity={0.65} />
          <directionalLight position={[2, -1, 4]} intensity={1.6} />
          <directionalLight position={[-2, 1, -4]} intensity={1.6} />
          <Suspense fallback={null}>
            <BoardModel asset={asset} face={face} onReady={setReady} />
          </Suspense>
        </Canvas>
        {!ready && <div className="absolute inset-0 grid place-items-center text-fg-muted"><Loading>Loading 3D model…</Loading></div>}
      </div>
      <div className="mt-1 flex items-center gap-1">
        <Button size="sm" data-testid="board-top" onClick={() => setFace({ bottom: false })}>Top</Button>
        <Button size="sm" data-testid="board-bottom" onClick={() => setFace({ bottom: true })}>Bottom</Button>
        <span className="ml-auto text-caption text-fg-muted">Drag to orbit · Scroll to zoom</span>
      </div>
    </div>
  )
}

export function BoardPreview({ asset }: { asset: AssetInfo }) {
  return <PreviewBoundary key={asset.id}><Preview asset={asset} /></PreviewBoundary>
}
