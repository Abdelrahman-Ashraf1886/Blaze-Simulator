import { useLoader } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { Matrix4, Mesh, type BufferGeometry, type InstancedMesh, type Material } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import layout from '../../../unreal-renderer/campus_v9/layout.json'
import { groundOrder, placementMatrix } from './campus-v9-layout'

// The meshes the Unreal campus is built from. Inlined, because a page opened from disk may not fetch files.
const files = import.meta.glob<string>('../../../unreal-renderer/campus_v9/meshes/*.glb', { query: '?url&inline', import: 'default', eager: true })
const meshes = layout.meshes as Record<string, { label: string }>
const parts = Object.entries(layout.placements as Record<string, number[][]>).map(([name, rows]) => {
  const url = files[`../../../unreal-renderer/campus_v9/meshes/${name}.glb`]
  if (!url) throw new Error(`Campus mesh ${name} is missing`)
  return { name, rows, url, ground: meshes[name]!.label === 'ground' && name !== 'kerb' }
})
const order = groundOrder(parts.filter((part) => part.ground).map(({ name }) => name))

function Copies({ geometry, material, matrices, layer }: { geometry: BufferGeometry; material: Material | Material[]; matrices: Matrix4[]; layer?: number }) {
  const ref = useRef<InstancedMesh>(null)
  // The engine's ground is one flat plane, so roads and lawns are painted on it in order instead of being stacked up to 12 cm high.
  const paint = useMemo(() => {
    if (layer === undefined) return material
    const flat = (Array.isArray(material) ? material[0]! : material).clone()
    flat.depthWrite = false
    flat.polygonOffset = true
    flat.polygonOffsetFactor = -1
    flat.polygonOffsetUnits = -4
    return flat
  }, [material, layer])
  useLayoutEffect(() => () => { if (paint !== material) (paint as Material).dispose() }, [paint, material])
  useLayoutEffect(() => {
    const mesh = ref.current!
    matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix))
    mesh.instanceMatrix.needsUpdate = true
    mesh.computeBoundingSphere()
  }, [matrices])
  // The loader keeps the geometry and materials for the next visit, so they are not disposed here.
  return <instancedMesh ref={ref} args={[geometry, paint, matrices.length]} renderOrder={layer ?? 0} dispose={null} />
}

/** The V9 campus from its real meshes: 109 parts, each drawn once for all its copies. */
export default function CampusV9Scene() {
  const loaded = useLoader(GLTFLoader, parts.map((part) => part.url))
  const drawn = useMemo(() => parts.flatMap(({ name, rows, ground }, i) => {
    const pieces: Mesh[] = []
    loaded[i]!.scene.traverse((object) => { if (object instanceof Mesh) pieces.push(object) })
    const matrices = rows.map((row) => placementMatrix(row, ground))
    return pieces.map((piece, k) => ({ key: `${name}-${k}`, geometry: piece.geometry as BufferGeometry, material: piece.material as Material, matrices, layer: ground ? order.get(name) : undefined }))
  }), [loaded])
  return drawn.map(({ key, ...copies }) => <Copies key={key} {...copies} />)
}
