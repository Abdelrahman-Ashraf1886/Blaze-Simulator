// The desktop build requires Python 3.12+ for safe, filtered archive extraction.
import { spawnSync } from 'node:child_process'

const candidates = process.platform === 'win32'
  ? [['py', '-3'], ['python'], ['python3']]
  : [['python3'], ['python']]
const interpreter = candidates.find(([exe, ...args]) =>
  spawnSync(exe, [...args, '-c', 'import sys; sys.exit(sys.version_info < (3,12))'], { windowsHide: true }).status === 0,
)
if (!interpreter) throw new Error('Install Python 3.12+ and put it on PATH to build the Blaze engine.')
const [exe, ...args] = interpreter
const result = spawnSync(exe, [...args, '-B', 'scripts/alamein/benchmarks/app_engine.py', ...process.argv.slice(2)], { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
