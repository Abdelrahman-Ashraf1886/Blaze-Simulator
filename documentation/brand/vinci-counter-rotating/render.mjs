// Renders the PNG icon sizes and overview.png from the SVGs. Usage: node render.mjs
import { chromium } from '@playwright/test'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const uri = (name) => 'data:image/svg+xml;base64,' + readFileSync(join(dir, `${name}.svg`)).toString('base64')
const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'msedge' }))
mkdirSync(join(dir, 'png'), { recursive: true })
const page = await browser.newPage()
for (const [size, name] of [[16, 'app-icon-16'], [24, 'app-icon-32'], [32, 'app-icon-32'], [48, 'app-icon'], [64, 'app-icon'], [128, 'app-icon'], [256, 'app-icon'], [512, 'app-icon']]) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>*{margin:0}img{display:block}</style><img src="${uri(name)}" width=${size} height=${size}>`)
  await page.screenshot({ path: join(dir, 'png', `app-icon-${size}.png`), omitBackground: true })
}
const png = (s) => 'data:image/png;base64,' + readFileSync(join(dir, 'png', `app-icon-${s}.png`)).toString('base64')

const lightColours = readFileSync(join(dir, 'mark-light.svg'), 'utf8').match(/#[0-9a-f]{6}/g)
const ink = lightColours[0], accent = lightColours.at(-1)
const spin = (x, y, ccw) => {
  const r = 74, a = (d) => [x + r * Math.cos((d * Math.PI) / 180), y + r * Math.sin((d * Math.PI) / 180)].map((v) => v.toFixed(1)).join(' ')
  const [from, to] = ccw ? [60, -210] : [120, 390]
  return `<path d="M${a(from)}A${r} ${r} 0 1 ${ccw ? 0 : 1} ${a(to)}" fill="none" stroke="${accent}" stroke-width="7" marker-end="url(#h)"/>
  <text x="${x}" y="${y + 13}" text-anchor="middle" font-size="38" fill="${ink}">${ccw ? 'CCW' : 'CW'}</text>`
}
const inner = readFileSync(join(dir, 'mark-light.svg'), 'utf8').replace(/^<svg[^>]*>|<title>.*?<\/title>|<\/svg>\s*$/g, '')
const diagram = `<svg viewBox="-700 -700 1400 1400" width=560><defs><marker id="h" viewBox="0 0 10 10" refX="4" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 10 5 0 10z" fill="${accent}"/></marker></defs>
${inner}${spin(560, -560, 1)}${spin(-560, -560, 0)}${spin(560, 560, 0)}${spin(-560, 560, 1)}<text y="-560" text-anchor="middle" font-size="38" fill="${ink}">Front</text></svg>`
await page.setViewportSize({ width: 1600, height: 1500 })
await page.setContent(`<style>*{margin:0;box-sizing:border-box}body{font:500 18px Bahnschrift,Arial;color:${ink};background:#f3f4f5}section{display:flex}section>div{display:flex;align-items:center;justify-content:center;gap:44px}.n{background:#0d0f11}.z img{image-rendering:pixelated}</style>
<section style="height:640px"><div style="width:800px">${diagram}</div><div class=n style="width:800px"><img src="${uri('mark-dark')}" width=430></div></section>
<section style="height:360px"><div style="width:800px"><img src="${uri('lockup-tagline-light')}" width=640></div><div class=n style="width:800px"><img src="${uri('lockup-dark')}" width=600></div></section>
<section style="height:300px;background:#dcdfe2" class=z><div style="width:1600px"><img src="${uri('app-icon')}" width=200><img src="${png(48)}"><img src="${png(32)}"><img src="${png(24)}"><img src="${png(16)}"><img src="${png(32)}" width=192><img src="${png(16)}" width=192></div></section>
<section style="height:200px"><div style="width:800px"><img src="${uri('lockup-ink')}" width=300><img src="${uri('mark-32-light')}" width=32><img src="${uri('mark-16-light')}" width=16></div><div style="width:800px;background:${ink}"><img src="${uri('lockup-white')}" width=300><img src="${uri('mark-32-dark')}" width=32><img src="${uri('mark-16-dark')}" width=16></div></section>`)
await page.waitForTimeout(300)
await page.screenshot({ path: join(dir, 'overview.png') })
await browser.close()
