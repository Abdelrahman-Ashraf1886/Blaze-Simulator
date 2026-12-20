// Build the actual workshop presets with deterministic IDs, as in
// tests/unit/drone-presets.test.ts. Vite resolves the same TypeScript and
// catalog imports as the app. No HTTP listener, renderer, or database.
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import seed from '../../../database/seed/components.v1.json' with { type: 'json' }

const root = fileURLToPath(new URL('../../../', import.meta.url))
const app = await createServer({
  root,
  configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
  logLevel: 'error',
})
try {
  const { DRONE_PRESETS, presetAssembly } = await app.ssrLoadModule('/src/features/projects/presets.ts')
  const { buildFrame } = await app.ssrLoadModule('/src/three/frame-geometry.ts')
  const { massState } = await app.ssrLoadModule('/src/features/workshop/mass-input.ts')
  const { vehicleDefinition } = await app.ssrLoadModule('/src/domain/mass.ts')
  const components = Object.fromEntries(seed.components.map((c) => [c.id, c]))
  const vehicles = {}
  for (const preset of DRONE_PRESETS) {
    if (preset.frameType !== 'quad-x') continue
    let n = 0
    const nextId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
    const doc = presetAssembly(preset, { frame: preset.frame, motors: {}, parts: [] }, components, nextId)
    const geo = buildFrame(preset.frameType, doc.frame, doc.motors)
    const { mp, motors } = massState(doc, geo, components)
    const vehicle = vehicleDefinition(mp, motors)
    if (!vehicle || Object.hasOwn(vehicles, preset.id)) throw new Error(`Invalid or duplicate preset ${preset.id}`)
    vehicles[preset.id] = vehicle
  }
  console.log(JSON.stringify(vehicles))
} finally {
  await app.close()
}
