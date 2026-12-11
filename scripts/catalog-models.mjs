// Exports .sculta catalog models in src/three/catalog to .glb, verifies piece
// clearances and physical rules, and writes the calculated block into each
// .physics.json. Sculta is licensed under GPL-3.0 and is not bundled with
// Blaze UAV; only its exported model output is checked in and shipped.
// Usage: npm run models OR npm run models -- <name>
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  bytesHash,
  catalogPhysics,
  glbPieces,
  physicsHash,
  readGlb,
  roundSig,
  textHash,
  validateModel,
} from './catalog-physics.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const catalogDir = join(root, 'src/three/catalog')
const scultaBin = process.env.SCULTA?.trim() || 'sculta'
const USAGE = 'Usage: npm run models OR npm run models -- <name>'

class ScultaStartError extends Error {}

function parseArgs(argv) {
  if (argv.length === 0) {
    const names = readdirSync(catalogDir)
      .filter((f) => f.endsWith('.sculta'))
      .map((f) => f.slice(0, -'.sculta'.length))
      .sort()
    if (names.length === 0) {
      console.error(`No .sculta models found in ${catalogDir}`)
      process.exit(1)
    }
    return names
  }
  if (argv.length === 1 && /^[a-zA-Z0-9_-]+$/.test(argv[0])) {
    const name = argv[0]
    if (!existsSync(join(catalogDir, `${name}.sculta`))) {
      console.error(`Model source not found: src/three/catalog/${name}.sculta`)
      process.exit(1)
    }
    return [name]
  }
  console.error(USAGE)
  process.exit(1)
}

function runSculta(args, cwd) {
  const result = spawnSync(scultaBin, args, {
    cwd,
    shell: false,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) throw new ScultaStartError(result.error.message)
  return result
}

function printCommandOutput(result) {
  if (result.stdout?.trim()) console.error(result.stdout.trimEnd())
  if (result.stderr?.trim()) console.error(result.stderr.trimEnd())
}

function roundRange(range) {
  return {
    value: roundSig(range.value, 6),
    low: roundSig(range.low, 6),
    high: roundSig(range.high, 6),
  }
}

function checkClearances(name, source, pieceNames, tmpDir) {
  const pairs = []
  for (let i = 0; i < pieceNames.length; i++) {
    for (let j = i + 1; j < pieceNames.length; j++) {
      pairs.push([pieceNames[i], pieceNames[j]])
    }
  }
  if (pairs.length === 0) return []

  const invalid = pieceNames.filter((n) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(n))
  if (invalid.length) return [`Invalid piece identifier(s) for clearance query: ${invalid.join(', ')}`]

  const queryLines = pairs.map(([a, b]) => `clearance(${a}, ${b})`).join('\n')
  const copyPath = join(tmpDir, `${name}-clearance.sculta`)
  writeFileSync(copyPath, `${source.replace(/\r\n/g, '\n').trimEnd()}\n\n${queryLines}\n`, 'utf8')

  const result = runSculta(['eval', copyPath], tmpDir)
  if (result.status !== 0) {
    printCommandOutput(result)
    return [`sculta eval exited with ${result.status ?? result.signal} during clearance check.`]
  }

  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
  const verdicts = new Map()
  const pattern = /^\s*query:\s*clearance\(\s*([^,\s)]+)\s*,\s*([^,\s)]+)\s*\):\s*(\S+)/
  for (const line of combined.split(/\r?\n/)) {
    const match = pattern.exec(line)
    if (match) verdicts.set(`${match[1]}\0${match[2]}`, { verdict: match[3], line: line.trim() })
  }

  const errors = []
  for (const [a, b] of pairs) {
    const entry = verdicts.get(`${a}\0${b}`)
    if (!entry) {
      errors.push(`Missing clearance result for pair (${a}, ${b}).`)
    } else if (entry.verdict !== 'CLEAR') {
      errors.push(`Pair (${a}, ${b}) is not clear: ${entry.line}`)
    }
  }
  return errors
}

function exportModel(name, tmpDir) {
  const sourcePath = join(catalogDir, `${name}.sculta`)
  const physicsPath = join(catalogDir, `${name}.physics.json`)
  const glbPath = join(catalogDir, `${name}.glb`)

  if (!existsSync(physicsPath)) {
    console.error(`${name}: missing ${physicsPath}`)
    return false
  }
  const source = readFileSync(sourcePath, 'utf8')
  const physicsText = readFileSync(physicsPath, 'utf8')
  const physics = JSON.parse(physicsText)

  // 1. Export strict GLB scene into the temporary folder.
  const tmpGlbPath = join(tmpDir, `${name}.glb`)
  const exportResult = runSculta(['eval', '--strict', '--scene', '--out', tmpGlbPath, sourcePath], tmpDir)
  if (exportResult.status !== 0) {
    console.error(`${name}: sculta export failed (status ${exportResult.status ?? exportResult.signal})`)
    printCommandOutput(exportResult)
    return false
  }
  const glbBytes = readFileSync(tmpGlbPath)

  // 2. Check pairwise clearances between all exported pieces.
  const piecesMap = glbPieces(glbBytes)
  const clearanceErrors = checkClearances(name, source, [...piecesMap.keys()], tmpDir)
  if (clearanceErrors.length > 0) {
    console.error(`${name}: clearance check failed:`)
    for (const err of clearanceErrors) console.error(`  - ${err}`)
    return false
  }

  // 3. Calculate mass/inertia and assemble the calculated block.
  const { json: glbJson } = readGlb(glbBytes)
  const scultaVersion = glbJson.asset?.extras?.sculta_version
  if (typeof scultaVersion !== 'string' || !scultaVersion.trim()) {
    console.error(`${name}: GLB is missing asset.extras.sculta_version`)
    return false
  }
  const result = catalogPhysics(glbBytes, physics)
  const calculated = {
    scultaVersion,
    sourceSha256: textHash(source),
    physicsSha256: physicsHash(physics),
    glbSha256: bytesHash(glbBytes),
    massG: roundRange(result.massG),
    rotatingMassG: roundRange(result.rotatingMassG),
    fixedMassG: roundRange(result.fixedMassG),
    rotorInertiaGcm2: roundRange(result.rotorInertiaGcm2),
  }
  const restPhysics = { ...physics }
  delete restPhysics.calculated
  const nextPhysics = { ...restPhysics, calculated }

  // 4. Verify every catalog rule before touching the repo.
  const { problems, notes } = validateModel({ source, bytes: glbBytes, physics: nextPhysics })
  for (const note of notes) console.log(`${name}: note: ${note}`)
  if (problems.length > 0) {
    console.error(`${name}: failed validation:`)
    for (const problem of problems) console.error(`  - ${problem}`)
    return false
  }

  // 5. Write the GLB and the formatted physics JSON (calculated last, trailing newline).
  const newline = physicsText.includes('\r\n') ? '\r\n' : '\n'
  const jsonText = `${JSON.stringify(nextPhysics, null, 2)}\n`.replace(/\n/g, newline)
  writeFileSync(glbPath, glbBytes)
  writeFileSync(physicsPath, jsonText, 'utf8')

  const stated = nextPhysics.statedMass.g
  const { comparisonMassG, massG } = result
  const pct = ((comparisonMassG.value - stated) / stated) * 100
  const pctText = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`
  const triangles = Object.values(result.pieces).reduce((sum, p) => sum + p.triangles, 0)
  console.log(
    `${name}: mass for comparison ${comparisonMassG.value.toFixed(2)} g vs stated ${stated} g (${pctText}, range ${comparisonMassG.low.toFixed(2)}..${comparisonMassG.high.toFixed(2)} g)`
    + ` | total mass ${massG.value.toFixed(2)} g (range ${massG.low.toFixed(2)}..${massG.high.toFixed(2)} g)`
    + ` | rotating ${result.rotatingMassG.value.toFixed(2)} g, fixed ${result.fixedMassG.value.toFixed(2)} g`
    + ` | rotor inertia ${result.rotorInertiaGcm2.value.toFixed(2)} g·cm² (range ${result.rotorInertiaGcm2.low.toFixed(2)}..${result.rotorInertiaGcm2.high.toFixed(2)} g·cm²)`
    + ` | ${triangles} triangles, ${glbBytes.byteLength} bytes`,
  )
  return true
}

const names = parseArgs(process.argv.slice(2))
const tmpDir = mkdtempSync(join(tmpdir(), 'blaze-catalog-models-'))
let failed = false
try {
  // Probe Sculta early so missing installations give clear guidance before processing models.
  runSculta(['--version'], tmpDir)
  for (const name of names) {
    try {
      if (!exportModel(name, tmpDir)) failed = true
    } catch (error) {
      if (error instanceof ScultaStartError) throw error
      console.error(`${name}: ${error instanceof Error ? error.message : String(error)}`)
      failed = true
    }
  }
} catch (error) {
  if (error instanceof ScultaStartError) {
    console.error(`Could not start Sculta ("${scultaBin}"): ${error.message}`)
    console.error('Only people changing catalog models need Sculta installed.')
    console.error('Install Sculta on PATH or set the SCULTA environment variable to its executable path.')
  } else {
    console.error(error instanceof Error ? error.message : String(error))
  }
  failed = true
} finally {
  rmSync(tmpDir, { recursive: true, force: true })
}
if (failed) process.exit(1)
