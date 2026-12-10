import { describe, expect, it } from 'vitest'
import {
  bytesHash,
  catalogPhysics,
  glbPieces,
  modelProblems,
  physicsHash,
  solidMoments,
  textHash,
  type CatalogPhysicsInput,
  type ScultaExtras,
  type Triangle3,
  type Vec3,
} from '../../scripts/catalog-physics.mjs'
import { packGlb } from '../fixtures/gltf'

function expectRelClose(actual: number, expected: number, relTol: number): void {
  if (expected === 0) {
    expect(Math.abs(actual)).toBeLessThanOrEqual(relTol)
  } else {
    expect(Math.abs(actual - expected) / Math.abs(expected)).toBeLessThanOrEqual(relTol)
  }
}

/** Outward-wound triangles of an axis-aligned box in millimetres (Z up). */
function boxTriangles([sx, sy, sz]: Vec3, [cx, cy, cz]: Vec3): Triangle3[] {
  const x0 = cx - sx / 2
  const x1 = cx + sx / 2
  const y0 = cy - sy / 2
  const y1 = cy + sy / 2
  const z0 = cz - sz / 2
  const z1 = cz + sz / 2
  return [
    // +X, -X
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1]],
    [[x1, y0, z0], [x1, y1, z1], [x1, y0, z1]],
    [[x0, y0, z0], [x0, y1, z1], [x0, y1, z0]],
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1]],
    // +Y, -Y
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1]],
    [[x0, y1, z0], [x1, y1, z1], [x1, y1, z0]],
    [[x0, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1]],
    // +Z, -Z
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1]],
    [[x0, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    [[x0, y0, z0], [x1, y1, z0], [x1, y0, z0]],
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0]],
  ]
}

/** Regular n-sided prism centred at the origin along Z (outward winding). */
function cylinderTriangles(r: number, h: number, n: number): Triangle3[] {
  const z0 = -h / 2
  const z1 = h / 2
  const tris: Triangle3[] = []
  for (let i = 0; i < n; i++) {
    const a0 = (2 * Math.PI * i) / n
    const a1 = (2 * Math.PI * ((i + 1) % n)) / n
    const p0b: Vec3 = [r * Math.cos(a0), r * Math.sin(a0), z0]
    const p1b: Vec3 = [r * Math.cos(a1), r * Math.sin(a1), z0]
    const p0t: Vec3 = [r * Math.cos(a0), r * Math.sin(a0), z1]
    const p1t: Vec3 = [r * Math.cos(a1), r * Math.sin(a1), z1]
    tris.push([[0, 0, z1], p0t, p1t])
    tris.push([[0, 0, z0], p1b, p0b])
    tris.push([p0b, p1b, p1t], [p0b, p1t, p0t])
  }
  return tris
}

/** Regular n-sided hollow tube centred at the origin along Z (outward winding). */
function tubeTriangles(rOut: number, rIn: number, h: number, n: number): Triangle3[] {
  const z0 = -h / 2
  const z1 = h / 2
  const tris: Triangle3[] = []
  for (let i = 0; i < n; i++) {
    const a0 = (2 * Math.PI * i) / n
    const a1 = (2 * Math.PI * ((i + 1) % n)) / n
    const c0 = Math.cos(a0)
    const s0 = Math.sin(a0)
    const c1 = Math.cos(a1)
    const s1 = Math.sin(a1)
    const o0b: Vec3 = [rOut * c0, rOut * s0, z0]
    const o1b: Vec3 = [rOut * c1, rOut * s1, z0]
    const o0t: Vec3 = [rOut * c0, rOut * s0, z1]
    const o1t: Vec3 = [rOut * c1, rOut * s1, z1]
    const i0b: Vec3 = [rIn * c0, rIn * s0, z0]
    const i1b: Vec3 = [rIn * c1, rIn * s1, z0]
    const i0t: Vec3 = [rIn * c0, rIn * s0, z1]
    const i1t: Vec3 = [rIn * c1, rIn * s1, z1]
    // Outer wall (+r), inner wall (-r), top annulus (+Z), bottom annulus (-Z).
    tris.push([o0b, o1b, o1t], [o0b, o1t, o0t])
    tris.push([i0b, i1t, i1b], [i0b, i0t, i1t])
    tris.push([i0t, o0t, o1t], [i0t, o1t, i1t])
    tris.push([i0b, o1b, o0b], [i0b, i1b, o1b])
  }
  return tris
}

interface TestPieceDef {
  name: string
  /** Positions in GLB metres, Y up. */
  positions: Vec3[]
  indices: number[]
  indexType?: 5123 | 5125
  accessorOffset?: number
  sculta?: ScultaExtras
  nodeExtra?: Record<string, unknown>
}

/** Build a small GLB in memory with optional 16/32-bit indices and byteOffset. */
function buildTestGlb(pieces: TestPieceDef[]): Buffer {
  const chunks: Uint8Array[] = []
  let cursor = 0
  const bufferViews: Record<string, unknown>[] = []
  const accessors: Record<string, unknown>[] = []
  const meshes: Record<string, unknown>[] = []
  const nodes: Record<string, unknown>[] = []

  const append = (bytes: Uint8Array) => {
    const pad = (4 - (cursor % 4)) % 4
    if (pad) {
      chunks.push(new Uint8Array(pad))
      cursor += pad
    }
    const offset = cursor
    chunks.push(bytes)
    cursor += bytes.byteLength
    return offset
  }

  for (const piece of pieces) {
    const lead = piece.accessorOffset ?? 0
    const posBuf = new ArrayBuffer(lead + piece.positions.length * 12)
    const posView = new DataView(posBuf)
    piece.positions.forEach(([x, y, z], i) => {
      posView.setFloat32(lead + i * 12, x, true)
      posView.setFloat32(lead + i * 12 + 4, y, true)
      posView.setFloat32(lead + i * 12 + 8, z, true)
    })
    const posBvOffset = append(new Uint8Array(posBuf))
    const posBvIdx = bufferViews.length
    bufferViews.push({ buffer: 0, byteOffset: posBvOffset, byteLength: posBuf.byteLength })
    const posAccIdx = accessors.length
    accessors.push({
      bufferView: posBvIdx,
      ...(lead ? { byteOffset: lead } : {}),
      componentType: 5126,
      count: piece.positions.length,
      type: 'VEC3',
    })

    const idxType = piece.indexType ?? 5123
    const idxSize = idxType === 5123 ? 2 : 4
    const idxBuf = new ArrayBuffer(lead + piece.indices.length * idxSize)
    const idxView = new DataView(idxBuf)
    piece.indices.forEach((v, i) => {
      if (idxType === 5123) idxView.setUint16(lead + i * 2, v, true)
      else idxView.setUint32(lead + i * 4, v, true)
    })
    const idxBvOffset = append(new Uint8Array(idxBuf))
    const idxBvIdx = bufferViews.length
    bufferViews.push({ buffer: 0, byteOffset: idxBvOffset, byteLength: idxBuf.byteLength })
    const idxAccIdx = accessors.length
    accessors.push({
      bufferView: idxBvIdx,
      ...(lead ? { byteOffset: lead } : {}),
      componentType: idxType,
      count: piece.indices.length,
      type: 'SCALAR',
    })

    const meshIdx = meshes.length
    meshes.push({ primitives: [{ attributes: { POSITION: posAccIdx }, indices: idxAccIdx, mode: 4 }] })
    nodes.push({
      name: piece.name,
      mesh: meshIdx,
      ...(piece.sculta ? { extras: { sculta: piece.sculta } } : {}),
      ...piece.nodeExtra,
    })
  }

  const bin = Buffer.concat(chunks)
  const json = {
    asset: { version: '2.0', generator: 'test', extras: { sculta_version: '0.4.6' } },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    accessors,
    bufferViews,
    buffers: [{ byteLength: bin.byteLength }],
  }
  return packGlb(json, bin)
}

/** Convert Z-up mm triangles into GLB Y-up metres for synthetic model tests. */
function trianglesToGlb(name: string, tris: Triangle3[], sculta: ScultaExtras): Buffer {
  const positions: Vec3[] = []
  const indices: number[] = []
  for (const [a, b, c] of tris) {
    for (const [x, y, z] of [a, b, c]) {
      indices.push(positions.length)
      positions.push([x / 1000, z / 1000, -y / 1000])
    }
  }
  return buildTestGlb([{ name, positions, indices, sculta }])
}

describe('solidMoments', () => {
  it('matches exact volume, centroid and second moments of a 2 x 4 x 6 mm box centred at (10, 0, 0)', () => {
    const m = solidMoments(boxTriangles([2, 4, 6], [10, 0, 0]))
    expectRelClose(m.volume, 48, 1e-12)
    expectRelClose(m.centroid[0], 10, 1e-12)
    expectRelClose(m.centroid[1], 0, 1e-12)
    expectRelClose(m.centroid[2], 0, 1e-12)
    expectRelClose(m.xx, 48 * (2 ** 2 / 12 + 100), 1e-12)
    expectRelClose(m.yy, (48 * 4 ** 2) / 12, 1e-12)
    expectRelClose(m.zz, (48 * 6 ** 2) / 12, 1e-12)
  })

  it('matches exact polygon formulas and round formulas for a 720-sided cylinder and tube', () => {
    const n = 720
    const h = 8
    const polyArea = (r: number) => (n / 2) * r * r * Math.sin((2 * Math.PI) / n)
    const polyPolar = (r: number) => (polyArea(r) * r * r * (2 + Math.cos((2 * Math.PI) / n))) / 6

    const cyl = solidMoments(cylinderTriangles(5, h, n))
    const cylExactVol = polyArea(5) * h
    const cylExactPolar = polyPolar(5) * h
    expectRelClose(cyl.volume, cylExactVol, 1e-9)
    expectRelClose(cyl.xx + cyl.yy, cylExactPolar, 1e-9)
    const cylRoundVol = Math.PI * 5 * 5 * h
    const cylRoundPolar = 0.5 * cylRoundVol * 5 * 5
    expectRelClose(cyl.volume, cylRoundVol, 1e-4)
    expectRelClose(cyl.xx + cyl.yy, cylRoundPolar, 1e-4)

    const tube = solidMoments(tubeTriangles(5, 3, h, n))
    const tubeExactVol = (polyArea(5) - polyArea(3)) * h
    const tubeExactPolar = (polyPolar(5) - polyPolar(3)) * h
    expectRelClose(tube.volume, tubeExactVol, 1e-9)
    expectRelClose(tube.xx + tube.yy, tubeExactPolar, 1e-9)
    const tubeRoundVol = Math.PI * (5 * 5 - 3 * 3) * h
    const tubeRoundPolar = 0.5 * tubeRoundVol * (5 * 5 + 3 * 3)
    expectRelClose(tube.volume, tubeRoundVol, 1e-4)
    expectRelClose(tube.xx + tube.yy, tubeRoundPolar, 1e-4)
  })

  it('gives a negative volume for reversed winding, which modelProblems reports', () => {
    const reversed: Triangle3[] = boxTriangles([2, 4, 6], [0, 0, 0]).map(([a, b, c]) => [a, c, b])
    expect(solidMoments(reversed).volume).toBeCloseTo(-48, 12)

    const source = [
      '# Stated: https://example.com/spec, read 2026-12-10',
      '# Estimated: test box',
      '# Left out: nothing',
      'units("mm")',
    ].join('\n')
    const bytes = trianglesToGlb('block', reversed, { watertight: true, non_manifold_edges: 0 })
    const basePhysics: CatalogPhysicsInput = {
      statedMass: { g: 0.1 },
      pieces: {
        block: {
          rotating: false,
          material: 'Test',
          density: { value: 2, low: 2, high: 2, source: 'test' },
          fill: { value: 1, low: 1, high: 1, note: 'solid' },
          extent: { low: 1, high: 1, note: 'exact' },
        },
      },
    }
    const calc = catalogPhysics(bytes, basePhysics)
    const physics: CatalogPhysicsInput = {
      ...basePhysics,
      calculated: {
        scultaVersion: '0.4.6',
        sourceSha256: textHash(source),
        physicsSha256: physicsHash(basePhysics),
        glbSha256: bytesHash(bytes),
        massG: calc.massG,
        rotatingMassG: calc.rotatingMassG,
        fixedMassG: calc.fixedMassG,
        rotorInertiaGcm2: calc.rotorInertiaGcm2,
      },
    }
    const problems = modelProblems({ source, bytes, physics })
    expect(problems.some((p) => /block.*positive volume/i.test(p))).toBe(true)
  })
})

describe('glbPieces', () => {
  it('converts metres Y-up to mm Z-up and reads 16- and 32-bit indices with byteOffset', () => {
    const glb = buildTestGlb([
      {
        name: 'u16',
        positions: [[0.001, 0.002, 0.003], [0.004, 0, 0], [0, 0.005, 0]],
        indices: [0, 1, 2],
        indexType: 5123,
        accessorOffset: 4,
        sculta: { watertight: true, non_manifold_edges: 0 },
      },
      {
        name: 'u32',
        positions: [[0, 0, -0.006], [0.002, 0, 0], [0, 0.007, 0]],
        indices: [0, 1, 2],
        indexType: 5125,
        accessorOffset: 8,
        sculta: { watertight: false, non_manifold_edges: 2 },
      },
    ])
    const pieces = glbPieces(glb)
    const u16 = pieces.get('u16')
    const u32 = pieces.get('u32')
    expect(u16).toBeDefined()
    expect(u32).toBeDefined()
    // (x, y, z) -> (x, -z, y) * 1000
    const t16 = u16!.triangles[0]!
    expectRelClose(t16[0][0], 1, 1e-6)
    expectRelClose(t16[0][1], -3, 1e-6)
    expectRelClose(t16[0][2], 2, 1e-6)
    expectRelClose(t16[1][0], 4, 1e-6)
    expectRelClose(t16[2][2], 5, 1e-6)
    expect(u16!.sculta).toEqual({ watertight: true, non_manifold_edges: 0 })

    const t32 = u32!.triangles[0]!
    expectRelClose(t32[0][1], 6, 1e-6)
    expectRelClose(t32[1][0], 2, 1e-6)
    expectRelClose(t32[2][2], 7, 1e-6)
    expect(u32!.sculta).toEqual({ watertight: false, non_manifold_edges: 2 })
  })

  it('throws a clear error for a node with a transform', () => {
    const glb = buildTestGlb([
      {
        name: 'moved',
        positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
        indices: [0, 1, 2],
        nodeExtra: { translation: [0.01, 0, 0] },
      },
    ])
    expect(() => glbPieces(glb)).toThrow(/moved.*transform/i)
  })

  it('catalogPhysics throws naming pieces that differ between GLB and JSON', () => {
    const glb = trianglesToGlb('bell', boxTriangles([2, 4, 6], [0, 0, 0]), { watertight: true, non_manifold_edges: 0 })
    const physics: CatalogPhysicsInput = {
      statedMass: { g: 1 },
      pieces: {
        can: {
          rotating: true,
          material: 'Steel',
          density: { value: 7.85, low: 7.8, high: 7.9, source: 'test' },
          fill: { value: 1, low: 1, high: 1, note: 'solid' },
          extent: { low: 1, high: 1, note: 'exact' },
        },
      },
    }
    expect(() => catalogPhysics(glb, physics)).toThrow(/bell.*can|can.*bell/)
  })
})

describe('textHash', () => {
  it('produces the same digest for LF and CRLF', () => {
    const lf = 'units("mm")\n# Stated\nline 3\n'
    const crlf = 'units("mm")\r\n# Stated\r\nline 3\r\n'
    expect(textHash(lf)).toBe(textHash(crlf))
    expect(textHash(lf)).toMatch(/^[0-9a-f]{64}$/)
  })
})
