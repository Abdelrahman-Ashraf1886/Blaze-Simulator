// Creates the aerodynamics analyser's own Python environment (.venv next to this file) and installs
// requirements.txt into it. The app's Analysis > Aerodynamics report runs blaze_aero.py with it.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const venv = join(here, '.venv')
const candidates = process.platform === 'win32' ? [['py', '-3'], ['python'], ['python3']] : [['python3'], ['python']]
const python = candidates.find(([exe, ...args]) =>
  spawnSync(exe, [...args, '-c', 'import sys; sys.exit(sys.version_info < (3, 10))'], { windowsHide: true }).status === 0)
if (!python) throw new Error('Install Python 3.10 or newer and put it on PATH, then run npm run aero:setup again.')

const run = (exe, args) => {
  const r = spawnSync(exe, args, { stdio: 'inherit', windowsHide: true })
  if (r.error) throw r.error
  if (r.status !== 0) process.exit(r.status ?? 1)
}
if (!existsSync(venv)) run(python[0], [...python.slice(1), '-m', 'venv', venv])
const own = process.platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python')
run(own, ['-m', 'pip', 'install', '--disable-pip-version-check', '-q', '-r', join(here, 'requirements.txt')])
run(own, ['-c', 'import numpy, scipy, trimesh, manifold3d, PIL, networkx; print("Aerodynamics analyser ready:", __import__("sys").executable)'])
