// Offline only. No package installation or downloads.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
const prepareOnly = process.argv.includes('--prepare-only')
const visualsOnly = process.argv.includes('--visuals-only') || prepareOnly
if (visualsOnly) process.env.BLAZE_GUIDE_VISUALS_ONLY = '1'
if (!process.argv.includes('--assemble-only')) {
  if (!visualsOnly) run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'speech.ps1')])
  run(process.execPath, [join(here, prepareOnly ? 'prepare.mjs' : 'capture.mjs')])
}
if (!visualsOnly) run(process.execPath, [join(here, 'assemble.mjs')])
else console.log('Visual preview only. WAV files and audio-based timing still require Windows System.Speech. Run npm run guide:video after repairing speech.')
