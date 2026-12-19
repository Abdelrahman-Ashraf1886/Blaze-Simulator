import { build } from 'vite'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile } from 'node:fs/promises'
const dir = dirname(fileURLToPath(import.meta.url))
const result = await build({
  configFile: false, root: dir, publicDir: false,
  build: { write: false, lib: { entry: resolve(dir, 'viewer.js'), formats: ['iife'], name: 'BlazeViewer' }, minify: true },
})
const code = (Array.isArray(result) ? result[0] : result).output.find(o => o.type === 'chunk').code
const license = await readFile(resolve(dir, '../../../node_modules/three/LICENSE'), 'utf8')
const template = await readFile(resolve(dir, 'template.html'), 'utf8')
const html = template.replace('<!-- app -->', () => '<script>\n/* Three.js and OrbitControls\n' + license + '*/\n' + code.replace(/<\/script/gi, '<\\/script') + '\n</script>')
const file = resolve(process.argv[2] ?? 'Blaze_Alamein_3D.html')
await writeFile(file, html)
console.log(file)
