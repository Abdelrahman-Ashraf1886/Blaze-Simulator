// Pure geometry, mass/inertia, hashing and rule checks for Sculta catalog models.
import { createHash } from 'node:crypto'

const GLB_MAGIC = 0x46546c67 // "glTF"
const CHUNK_JSON = 0x4e4f534a // "JSON"
const CHUNK_BIN = 0x004e4942 // "BIN\0"
const MAX_TRIANGLES = 15_000
const MAX_BYTES = 500_000
const MASS_TOLERANCE = 0.1
const CALC_REL_TOL = 1e-6

const cleanZero = (v) => (v === 0 ? 0 : v)
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v)
const nonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0

/** SHA-256 hex digest of text with CRLF normalised to LF. */
export function textHash(text) {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex')
}

/** SHA-256 hex digest of raw bytes. */
export function bytesHash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** SHA-256 hex digest of a physics JSON object without its `calculated` block. */
export function physicsHash(physics) {
  const rest = { ...physics }
  delete rest.calculated
  return textHash(JSON.stringify(rest))
}

/** Round a finite number to the given count of significant digits. */
export function roundSig(value, digits = 6) {
  if (value === 0 || !Number.isFinite(value)) return value === 0 ? 0 : value
  return Number(value.toPrecision(digits))
}

/** Parse a GLB container into its JSON object and binary chunk slice. */
export function readGlb(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 20) {
    throw new Error('GLB is truncated or not a byte array')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new Error('Not a GLB file: missing glTF signature')
  const version = view.getUint32(4, true)
  if (version !== 2) throw new Error(`Unsupported GLB version ${version}; expected 2`)
  const length = view.getUint32(8, true)
  if (length !== bytes.byteLength) throw new Error(`GLB length header (${length}) does not match byte length (${bytes.byteLength})`)
  const jsonLength = view.getUint32(12, true)
  if (view.getUint32(16, true) !== CHUNK_JSON || 20 + jsonLength > length) {
    throw new Error('GLB has no valid JSON chunk')
  }
  let json
  try {
    json = JSON.parse(new TextDecoder('utf-8').decode(bytes.subarray(20, 20 + jsonLength)))
  } catch (error) {
    throw new Error(`GLB JSON chunk could not be parsed: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('GLB JSON chunk is not an object')

  let bin = new Uint8Array(0)
  const next = 20 + jsonLength
  if (next < length) {
    if (next + 8 > length) throw new Error('GLB binary chunk header is truncated')
    const binLength = view.getUint32(next, true)
    if (view.getUint32(next + 4, true) !== CHUNK_BIN) throw new Error('Expected BIN chunk after JSON chunk')
    if (next + 8 + binLength > length) throw new Error('GLB binary chunk is truncated')
    bin = bytes.subarray(next + 8, next + 8 + binLength)
  }
  return { json, bin }
}

/**
 * Map from root node name to its triangles (mm, Z up) and `extras.sculta`.
 * Expects Sculta's flat export: one untransformed, childless root node per piece,
 * indexed triangles with float32 VEC3 POSITION.
 */
export function glbPieces(bytes) {
  const { json, bin } = readGlb(bytes)
  const binView = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const nodes = Array.isArray(json.nodes) ? json.nodes : []
  const scene = Array.isArray(json.scenes) ? json.scenes[json.scene ?? 0] : undefined
  const rootIndices = Array.isArray(scene?.nodes) ? scene.nodes : nodes.map((_, i) => i)
  const pieces = new Map()

  for (const nodeIndex of rootIndices) {
    const node = nodes[nodeIndex]
    if (!node || typeof node !== 'object') throw new Error(`Scene refers to invalid node ${nodeIndex}`)
    const name = node.name
    if (!nonEmptyString(name)) throw new Error(`Root node ${nodeIndex} has no name`)
    if (pieces.has(name)) throw new Error(`Duplicate root node name "${name}"`)
    if (node.matrix !== undefined || node.translation !== undefined || node.rotation !== undefined || node.scale !== undefined) {
      throw new Error(`Node "${name}" has a transform; expected untransformed root nodes`)
    }
    if (node.children !== undefined && node.children.length > 0) {
      throw new Error(`Node "${name}" has children; expected one flat root node per piece`)
    }
    if (!Number.isInteger(node.mesh) || !json.meshes?.[node.mesh]) {
      throw new Error(`Node "${name}" does not reference a valid mesh`)
    }
    const primitives = json.meshes[node.mesh].primitives
    if (!Array.isArray(primitives) || primitives.length === 0) {
      throw new Error(`Node "${name}" mesh has no primitives`)
    }

    const triangles = []
    for (const prim of primitives) {
      const mode = prim.mode ?? 4
      if (mode !== 4) throw new Error(`Node "${name}" primitive mode is ${mode}; expected triangles (4)`)
      if (prim.indices === undefined) throw new Error(`Node "${name}" primitive is not indexed`)
      const posIndex = prim.attributes?.POSITION
      if (posIndex === undefined) throw new Error(`Node "${name}" primitive has no POSITION attribute`)

      const posAcc = json.accessors?.[posIndex]
      if (!posAcc || posAcc.type !== 'VEC3' || posAcc.componentType !== 5126 || !Number.isInteger(posAcc.count) || posAcc.count < 0) {
        throw new Error(`Node "${name}" POSITION accessor must be float32 VEC3`)
      }
      if (posAcc.sparse) throw new Error(`Node "${name}" sparse POSITION accessors are not supported`)
      const posBv = json.bufferViews?.[posAcc.bufferView]
      if (!posBv || posBv.buffer !== 0) throw new Error(`Node "${name}" POSITION bufferView is invalid`)
      const posBvOffset = posBv.byteOffset ?? 0
      const posAccOffset = posAcc.byteOffset ?? 0
      const posStride = posBv.byteStride ?? 12
      if (posStride < 12) throw new Error(`Node "${name}" POSITION byteStride (${posStride}) is less than 12`)
      if (posAcc.count > 0) {
        const endInView = posAccOffset + (posAcc.count - 1) * posStride + 12
        if (endInView > posBv.byteLength || posBvOffset + posBv.byteLength > bin.byteLength) {
          throw new Error(`Node "${name}" POSITION data runs past the binary chunk`)
        }
      }
      const verts = new Array(posAcc.count)
      for (let i = 0; i < posAcc.count; i++) {
        const off = posBvOffset + posAccOffset + i * posStride
        const x = binView.getFloat32(off, true)
        const y = binView.getFloat32(off + 4, true)
        const z = binView.getFloat32(off + 8, true)
        // GLB is metres and +Y up; convert to millimetres and +Z up.
        verts[i] = [cleanZero(x * 1000), cleanZero(-z * 1000), cleanZero(y * 1000)]
      }

      const idxAcc = json.accessors?.[prim.indices]
      if (!idxAcc || idxAcc.type !== 'SCALAR' || (idxAcc.componentType !== 5123 && idxAcc.componentType !== 5125) || !Number.isInteger(idxAcc.count) || idxAcc.count < 0) {
        throw new Error(`Node "${name}" index accessor must be 16- or 32-bit unsigned SCALAR`)
      }
      if (idxAcc.sparse) throw new Error(`Node "${name}" sparse index accessors are not supported`)
      if (idxAcc.count % 3 !== 0) throw new Error(`Node "${name}" index count (${idxAcc.count}) is not a multiple of 3`)
      const idxSize = idxAcc.componentType === 5123 ? 2 : 4
      const idxBv = json.bufferViews?.[idxAcc.bufferView]
      if (!idxBv || idxBv.buffer !== 0) throw new Error(`Node "${name}" index bufferView is invalid`)
      const idxBvOffset = idxBv.byteOffset ?? 0
      const idxAccOffset = idxAcc.byteOffset ?? 0
      if (idxAcc.count > 0) {
        const endInView = idxAccOffset + idxAcc.count * idxSize
        if (endInView > idxBv.byteLength || idxBvOffset + idxBv.byteLength > bin.byteLength) {
          throw new Error(`Node "${name}" index data runs past the binary chunk`)
        }
      }
      const base = idxBvOffset + idxAccOffset
      for (let i = 0; i < idxAcc.count; i += 3) {
        const o0 = base + i * idxSize
        const i0 = idxSize === 2 ? binView.getUint16(o0, true) : binView.getUint32(o0, true)
        const i1 = idxSize === 2 ? binView.getUint16(o0 + idxSize, true) : binView.getUint32(o0 + idxSize, true)
        const i2 = idxSize === 2 ? binView.getUint16(o0 + 2 * idxSize, true) : binView.getUint32(o0 + 2 * idxSize, true)
        if (i0 >= verts.length || i1 >= verts.length || i2 >= verts.length) {
          throw new Error(`Node "${name}" triangle index is out of range`)
        }
        triangles.push([verts[i0], verts[i1], verts[i2]])
      }
    }
    pieces.set(name, { triangles, sculta: node.extras?.sculta })
  }
  return pieces
}

/**
 * Signed volume (mm^3), centroid (mm) and second moments (mm^5) about the origin,
 * summed over signed tetrahedra from the origin to each triangle.
 */
export function solidMoments(triangles) {
  let dSum = 0
  let mx = 0
  let my = 0
  let mz = 0
  let sxx = 0
  let syy = 0
  let szz = 0
  for (const [a, b, c] of triangles) {
    const [ax, ay, az] = a
    const [bx, by, bz] = b
    const [cx, cy, cz] = c
    const d = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
    dSum += d
    const sx = ax + bx + cx
    const sy = ay + by + cy
    const sz = az + bz + cz
    mx += d * sx
    my += d * sy
    mz += d * sz
    sxx += d * (ax * ax + bx * bx + cx * cx + sx * sx)
    syy += d * (ay * ay + by * by + cy * cy + sy * sy)
    szz += d * (az * az + bz * bz + cz * cz + sz * sz)
  }
  const volume = cleanZero(dSum / 6)
  const centroid = dSum !== 0
    ? [cleanZero(mx / (4 * dSum)), cleanZero(my / (4 * dSum)), cleanZero(mz / (4 * dSum))]
    : [0, 0, 0]
  return {
    volume,
    centroid,
    xx: cleanZero(sxx / 120),
    yy: cleanZero(syy / 120),
    zz: cleanZero(szz / 120),
  }
}

function addRange(target, part) {
  target.value += part.value
  target.low += part.low
  target.high += part.high
}

/** Mass (g) and Z-axis inertia (g·cm^2), per piece and in total, from GLB geometry and physics JSON. */
export function catalogPhysics(bytes, physics) {
  const glbMap = glbPieces(bytes)
  const jsonPieces = physics?.pieces && typeof physics.pieces === 'object' && !Array.isArray(physics.pieces) ? physics.pieces : null
  if (!jsonPieces) throw new Error('Physics JSON has no pieces object')

  const glbNames = [...glbMap.keys()]
  const jsonNames = Object.keys(jsonPieces)
  const onlyGlb = glbNames.filter((n) => !Object.hasOwn(jsonPieces, n))
  const onlyJson = jsonNames.filter((n) => !glbMap.has(n))
  if (onlyGlb.length || onlyJson.length) {
    const details = []
    if (onlyGlb.length) details.push(`only in GLB: ${onlyGlb.join(', ')}`)
    if (onlyJson.length) details.push(`only in physics JSON: ${onlyJson.join(', ')}`)
    throw new Error(`Piece names in GLB and physics JSON differ (${details.join('; ')})`)
  }

  const massG = { value: 0, low: 0, high: 0 }
  const comparisonMassG = { value: 0, low: 0, high: 0 }
  const rotatingMassG = { value: 0, low: 0, high: 0 }
  const fixedMassG = { value: 0, low: 0, high: 0 }
  const rotorInertiaGcm2 = { value: 0, low: 0, high: 0 }
  const pieces = {}

  for (const [name, piece] of glbMap) {
    const spec = jsonPieces[name]
    const moments = solidMoments(piece.triangles)
    const pieceMass = {
      value: (moments.volume * spec.density.value * spec.fill.value) / 1000,
      low: (moments.volume * spec.extent.low * spec.density.low * spec.fill.low) / 1000,
      high: (moments.volume * spec.extent.high * spec.density.high * spec.fill.high) / 1000,
    }
    const polar = moments.xx + moments.yy
    const pieceInertia = {
      value: (polar * spec.density.value * spec.fill.value) / 100000,
      low: (polar * spec.extent.low * spec.density.low * spec.fill.low) / 100000,
      high: (polar * spec.extent.high * spec.density.high * spec.fill.high) / 100000,
    }
    addRange(massG, pieceMass)
    if (spec.inStatedMass !== false) addRange(comparisonMassG, pieceMass)
    if (spec.rotating) {
      addRange(rotatingMassG, pieceMass)
      addRange(rotorInertiaGcm2, pieceInertia)
    } else {
      addRange(fixedMassG, pieceMass)
    }
    pieces[name] = {
      rotating: spec.rotating,
      volumeMm3: moments.volume,
      centroidMm: moments.centroid,
      triangles: piece.triangles.length,
      sculta: piece.sculta,
      massG: pieceMass,
      inertiaZGcm2: pieceInertia,
    }
  }
  return { pieces, massG, comparisonMassG, rotatingMassG, fixedMassG, rotorInertiaGcm2 }
}

function matchesCalculatedNumber(actual, expected) {
  if (!isFiniteNum(actual)) return false
  if (expected === 0) return actual === 0
  if (Math.abs(actual - expected) <= CALC_REL_TOL * Math.abs(expected)) return true
  // Rounding to 6 significant digits can differ by up to 5e-6 when the leading digit is 1..4.
  return actual === roundSig(expected, 6)
}

/** Return plain-English descriptions of every rule violation for a catalog model. */
export function modelProblems(input) {
  return validateModel(input).problems
}

/** Report rule violations and allowed mass misses for a catalog model. */
export function validateModel({ source, bytes, physics }) {
  const problems = []
  const notes = []

  // Source rules.
  if (typeof source !== 'string') {
    problems.push('Source text is missing.')
  } else {
    const lines = source.replace(/\r\n/g, '\n').split('\n')
    if (!lines.some((line) => line.trim() === 'units("mm")')) {
      problems.push('Source is missing a units("mm") line.')
    }
    const statedIdx = lines.findIndex((line) => line.startsWith('# Stated'))
    const estimatedIdx = lines.findIndex((line) => line.startsWith('# Estimated'))
    const leftOutIdx = lines.findIndex((line) => line.startsWith('# Left out'))
    if (statedIdx === -1) problems.push('Source is missing a "# Stated" comment line.')
    if (estimatedIdx === -1) problems.push('Source is missing an "# Estimated" comment line.')
    if (leftOutIdx === -1) problems.push('Source is missing a "# Left out" comment line.')
    if (statedIdx !== -1) {
      if (estimatedIdx !== -1 && estimatedIdx < statedIdx) {
        problems.push('Source "# Stated" section must appear before "# Estimated".')
      } else {
        const endIdx = estimatedIdx !== -1 ? estimatedIdx : (leftOutIdx > statedIdx ? leftOutIdx : lines.length)
        const statedBlock = lines.slice(statedIdx, endIdx).join('\n')
        if (!/https:\/\/\S+/.test(statedBlock)) {
          problems.push('Source "# Stated" block is missing an https link.')
        }
        if (!/\b\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/.test(statedBlock)) {
          problems.push('Source "# Stated" block is missing a YYYY-MM-DD date.')
        }
      }
    }
  }

  // GLB byte size, parsing, triangles and piece geometry.
  let glbMap = null
  let glbJson = null
  if (!(bytes instanceof Uint8Array)) {
    problems.push('GLB bytes are missing.')
  } else {
    if (bytes.byteLength > MAX_BYTES) {
      problems.push(`GLB is ${bytes.byteLength} bytes (limit ${MAX_BYTES}).`)
    }
    try {
      glbJson = readGlb(bytes).json
      glbMap = glbPieces(bytes)
    } catch (error) {
      problems.push(`GLB could not be parsed: ${error instanceof Error ? error.message : String(error)}.`)
    }
  }

  if (glbMap) {
    let totalTriangles = 0
    for (const [name, piece] of glbMap) {
      totalTriangles += piece.triangles.length
      if (piece.sculta?.watertight !== true) {
        problems.push(`Piece "${name}" is not watertight.`)
      }
      if (typeof piece.sculta?.non_manifold_edges !== 'number' || piece.sculta.non_manifold_edges !== 0) {
        problems.push(`Piece "${name}" has non-manifold edges (${piece.sculta?.non_manifold_edges ?? 'missing'}).`)
      }
      const moments = solidMoments(piece.triangles)
      if (!(moments.volume > 0)) {
        problems.push(`Piece "${name}" does not have positive volume (${moments.volume}).`)
      }
    }
    if (totalTriangles > MAX_TRIANGLES) {
      problems.push(`GLB has ${totalTriangles} triangles (limit ${MAX_TRIANGLES}).`)
    }
  }

  // Physics JSON structure and piece rules.
  if (!physics || typeof physics !== 'object' || Array.isArray(physics)) {
    problems.push('Physics JSON is missing or not an object.')
    return { problems, notes }
  }
  const looksOnly = physics.looksOnly
  const validLooksOnly = looksOnly !== null && typeof looksOnly === 'object' && !Array.isArray(looksOnly) && nonEmptyString(looksOnly.reason)
  if (Object.hasOwn(physics, 'looksOnly') && !validLooksOnly) {
    problems.push('Physics JSON looksOnly must be an object with a non-empty reason string.')
  }
  const statedG = physics.statedMass?.g
  if (!isFiniteNum(statedG) || statedG <= 0) {
    problems.push('Physics JSON statedMass.g must be a positive number.')
  }

  const jsonPieces = physics.pieces && typeof physics.pieces === 'object' && !Array.isArray(physics.pieces) ? physics.pieces : null
  let canCalculate = glbMap !== null && jsonPieces !== null
  if (!jsonPieces) {
    problems.push('Physics JSON is missing a pieces object.')
  } else {
    if (glbMap) {
      const onlyGlb = [...glbMap.keys()].filter((n) => !Object.hasOwn(jsonPieces, n))
      const onlyJson = Object.keys(jsonPieces).filter((n) => !glbMap.has(n))
      if (onlyGlb.length) {
        problems.push(`Pieces in GLB missing from physics JSON: ${onlyGlb.join(', ')}.`)
        canCalculate = false
      }
      if (onlyJson.length) {
        problems.push(`Pieces in physics JSON missing from GLB: ${onlyJson.join(', ')}.`)
        canCalculate = false
      }
    }
    for (const [name, spec] of Object.entries(jsonPieces)) {
      if (!spec || typeof spec !== 'object') {
        problems.push(`Piece "${name}" specification is missing.`)
        canCalculate = false
        continue
      }
      if (!nonEmptyString(spec.material)) problems.push(`Piece "${name}" is missing a non-empty material.`)
      if (typeof spec.rotating !== 'boolean') {
        problems.push(`Piece "${name}" must have a boolean rotating flag.`)
        canCalculate = false
      }
      if (Object.hasOwn(spec, 'inStatedMass') && typeof spec.inStatedMass !== 'boolean') {
        problems.push(`Piece "${name}" must have a boolean inStatedMass flag when specified.`)
      }
      const d = spec.density
      if (!d || !isFiniteNum(d.low) || !isFiniteNum(d.value) || !isFiniteNum(d.high) || !(d.low > 0) || d.low > d.value || d.value > d.high) {
        problems.push(`Piece "${name}" density must satisfy 0 < low <= value <= high.`)
        if (!d || !isFiniteNum(d.low) || !isFiniteNum(d.value) || !isFiniteNum(d.high)) canCalculate = false
      }
      if (!nonEmptyString(d?.source)) problems.push(`Piece "${name}" density is missing a non-empty source.`)

      const f = spec.fill
      if (!f || !isFiniteNum(f.low) || !isFiniteNum(f.value) || !isFiniteNum(f.high) || f.low < 0 || f.low > f.value || f.value > f.high || f.high > 1) {
        problems.push(`Piece "${name}" fill must satisfy 0 <= low <= value <= high <= 1.`)
        if (!f || !isFiniteNum(f.low) || !isFiniteNum(f.value) || !isFiniteNum(f.high)) canCalculate = false
      }
      if (!nonEmptyString(f?.note)) problems.push(`Piece "${name}" fill is missing a non-empty note.`)

      const e = spec.extent
      if (!e || !isFiniteNum(e.low) || !isFiniteNum(e.high) || !(e.low > 0) || e.low > 1 || e.high < 1) {
        problems.push(`Piece "${name}" extent must satisfy 0 < low <= 1 <= high.`)
        if (!e || !isFiniteNum(e.low) || !isFiniteNum(e.high)) canCalculate = false
      }
      if (!nonEmptyString(e?.note)) problems.push(`Piece "${name}" extent is missing a non-empty note.`)
    }
  }

  let fresh = null
  if (canCalculate) {
    fresh = catalogPhysics(bytes, physics)
    if (isFiniteNum(statedG) && statedG > 0) {
      const relError = Math.abs(fresh.comparisonMassG.value - statedG) / statedG
      if (relError > MASS_TOLERANCE) {
        const massMiss = `Calculated mass ${fresh.comparisonMassG.value.toFixed(2)} g differs from statedMass ${statedG} g by ${(relError * 100).toFixed(1)}% (limit 10%).`
        if (validLooksOnly) notes.push(`${massMiss} Looks-only model. ${looksOnly.reason}`)
        else problems.push(massMiss)
      }
    }
  }

  // Calculated block presence, hashes and agreement with fresh calculation.
  const calc = physics.calculated
  if (!calc || typeof calc !== 'object' || Array.isArray(calc)) {
    problems.push('physics.calculated is missing.')
  } else {
    const assetVersion = glbJson?.asset?.extras?.sculta_version
    if (!nonEmptyString(calc.scultaVersion)) {
      problems.push('physics.calculated.scultaVersion is missing.')
    } else if (nonEmptyString(assetVersion) && calc.scultaVersion !== assetVersion) {
      problems.push(`physics.calculated.scultaVersion (${calc.scultaVersion}) does not match GLB (${assetVersion}).`)
    }
    if (typeof source === 'string' && calc.sourceSha256 !== textHash(source)) {
      problems.push('physics.calculated.sourceSha256 does not match the source file.')
    }
    if (calc.physicsSha256 !== physicsHash(physics)) {
      problems.push('physics.calculated.physicsSha256 does not match the physics JSON.')
    }
    if (bytes instanceof Uint8Array && calc.glbSha256 !== bytesHash(bytes)) {
      problems.push('physics.calculated.glbSha256 does not match the GLB file.')
    }
    if (fresh) {
      for (const metric of ['massG', 'rotatingMassG', 'fixedMassG', 'rotorInertiaGcm2']) {
        for (const field of ['value', 'low', 'high']) {
          const actual = calc[metric]?.[field]
          const expected = fresh[metric][field]
          if (!matchesCalculatedNumber(actual, expected)) {
            problems.push(`physics.calculated.${metric}.${field} (${actual}) does not match fresh calculation (${roundSig(expected, 6)}).`)
          }
        }
      }
    }
  }

  return { problems, notes }
}
