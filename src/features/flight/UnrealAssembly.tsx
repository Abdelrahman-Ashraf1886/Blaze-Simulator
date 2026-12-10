import { Canvas, useLoader } from '@react-three/fiber'
import { Suspense, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import type { Group } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { assetUrl, type AssemblyDocument } from '../../../electron/ipc/contract'
import type { FrameGeometry } from '@/three/frame-geometry'
import { FrameModel } from '../workshop/FrameModel'
import { PartsModel } from '../workshop/PartsModel'
import { useAssets } from '../workshop/asset-store'

import { encodeAssembly } from './unreal-assembly-mesh'

function ModelReady({ urls, index = 0, children }: { urls: string[]; index?: number; children: ReactNode }) {
  useLoader(GLTFLoader, urls[index]!)
  return index + 1 < urls.length ? <ModelReady urls={urls} index={index + 1}>{children}</ModelReady> : children
}

function Capture({ doc, geo, onCapture }: { doc: AssemblyDocument; geo: FrameGeometry; onCapture: (mesh: string) => void }) {
  const group = useRef<Group>(null)
  useLayoutEffect(() => {
    if (group.current) onCapture(encodeAssembly(group.current))
  }, [doc, geo, onCapture])
  return <group ref={group}>
    <FrameModel geo={geo} params={doc.frame} />
    <PartsModel doc={doc} geo={geo} editable={false} />
  </group>
}

export function UnrealAssembly({ doc, geo, onCapture }: { doc: AssemblyDocument; geo: FrameGeometry; onCapture: (mesh: string) => void }) {
  const assets = useAssets(state => state.assets)
  const urls = useMemo(() => [...new Set(doc.parts.flatMap(part =>
    part.shape.type === 'model' && assets[part.shape.assetId] ? [assetUrl(part.shape.assetId)] : []))], [doc.parts, assets])
  const content = <Capture doc={doc} geo={geo} onCapture={onCapture} />
  return <div aria-hidden="true" className="pointer-events-none absolute overflow-hidden opacity-0" style={{ width: 1, height: 1 }}>
    <Canvas frameloop="never" dpr={1}><Suspense fallback={null}>
      {urls.length ? <ModelReady key={urls.join('|')} urls={urls}>{content}</ModelReady> : content}
    </Suspense></Canvas>
  </div>
}
