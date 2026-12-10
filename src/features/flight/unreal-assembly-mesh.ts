import { Matrix3, Vector2, Vector3, type Color, type Texture, type Group, type Material, type Mesh } from 'three'

function bytes64(data: Float32Array | Uint32Array): string {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

/** Read the same placed meshes used by Workshop in aircraft-local Z-up metres. */
function texturePng(texture: Texture): string | undefined {
  const image = texture.image
  if (typeof document === 'undefined') return undefined
  if (!(image instanceof HTMLCanvasElement || image instanceof HTMLImageElement
    || (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap))) return undefined
  if (!image.width || !image.height) return undefined
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 1024 / Math.max(image.width, image.height))
  canvas.width = Math.max(1, Math.round(image.width * scale))
  canvas.height = Math.max(1, Math.round(image.height * scale))
  try {
    const context = canvas.getContext('2d')
    if (!context) return undefined
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png').split(',')[1]
  } catch {
    return undefined
  }
}

export function encodeAssembly(root: Group): string {
  const sections = new Map<string, { color: string; roughness: number; metalness: number; opacity: number; texture?: string;
    positions: number[]; normals: number[]; uvs: number[]; indices: number[] }>()
  const point = new Vector3()
  const normal = new Vector3()
  const uv = new Vector2()
  const textures = new Map<Texture, string | undefined>()
  const normalMatrix = new Matrix3()
  root.updateMatrixWorld(true)
  root.traverseVisible((object) => {
    const mesh = object as Mesh
    if (!mesh.isMesh) return
    const geometry = mesh.geometry
    const vertices = geometry.getAttribute('position')
    const normals = geometry.getAttribute('normal')
    const uvAttribute = geometry.getAttribute('uv')
    if (!vertices || !normals) return
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    const groups = materials.length > 1 && geometry.groups.length
      ? geometry.groups : [{ start: 0, count: geometry.index?.count ?? vertices.count, materialIndex: 0 }]
    normalMatrix.getNormalMatrix(mesh.matrixWorld)
    const mirrored = mesh.matrixWorld.determinant() < 0
    for (const group of groups) {
      const material = materials[group.materialIndex ?? 0] as (Material & { color?: Color; map?: Texture | null; roughness?: number; metalness?: number }) | undefined
      if (!material || !material.visible) continue
      const map = uvAttribute ? material.map : undefined
      if (map && !textures.has(map)) textures.set(map, texturePng(map))
      if (map?.matrixAutoUpdate) map.updateMatrix()
      const texture = map ? textures.get(map) : undefined
      const color = '#' + (material.color?.getHexString() ?? 'c5c8cc')
      const roughness = material.roughness ?? 0.6
      const metalness = material.metalness ?? 0
      const opacity = material.transparent ? material.opacity : 1
      const key = JSON.stringify([color, roughness, metalness, opacity, texture ? map?.uuid : undefined])
      let section = sections.get(key)
      if (!section) {
        section = { color, roughness, metalness, opacity, texture, positions: [], normals: [], uvs: [], indices: [] }
        sections.set(key, section)
      }
      const remap = new Map<number, number>()
      for (let offset = group.start; offset + 2 < group.start + group.count; offset += 3) {
        for (const step of mirrored ? [0, 2, 1] : [0, 1, 2]) {
          const index = geometry.index ? geometry.index.getX(offset + step) : offset + step
          let next = remap.get(index)
          if (next === undefined) {
            next = section.positions.length / 3
            remap.set(index, next)
            point.fromBufferAttribute(vertices, index).applyMatrix4(mesh.matrixWorld)
            normal.fromBufferAttribute(normals, index).applyNormalMatrix(normalMatrix)
            section.positions.push(point.x, point.y, point.z)
            section.normals.push(normal.x, normal.y, normal.z)
            if (map && uvAttribute) {
              uv.set(uvAttribute.getX(index), uvAttribute.getY(index)).applyMatrix3(map.matrix)
              section.uvs.push(uv.x, map.flipY ? 1 - uv.y : uv.y)
            } else section.uvs.push(0, 0)
          }
          section.indices.push(next)
        }
      }
    }
  })
  return JSON.stringify([...sections.values()].map(({ positions, normals, uvs, indices, ...surface }) => ({
    ...surface,
    positions: bytes64(Float32Array.from(positions)),
    normals: bytes64(Float32Array.from(normals)),
    uvs: bytes64(Float32Array.from(uvs)),
    indices: bytes64(Uint32Array.from(indices)),
  })))
}
