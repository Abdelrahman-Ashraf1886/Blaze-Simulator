import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { here, out, segments } from './media.mjs'
const root = resolve(here, '../../..')
export async function prepareSlides() {
await mkdir(out,{recursive:true})
const css = await readFile(join(root, 'src/styles/globals.css'), 'utf8');
    const tokens = [...css.matchAll(/(--(?:color|font)-[\w-]+):\s*([^;]+);/g)].map(m => `${m[1]}:${m[2]};`).join('\n');
    const font = (await readFile(join(root, 'node_modules/@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2'))).toString('base64');
    const style = `@font-face{font-family:'IBM Plex Sans Variable';src:url(data:font/woff2;base64,${font})} :root{${tokens}} *{box-sizing:border-box} body{margin:0;background:var(--color-bg);color:var(--color-fg);font-family:var(--font-sans)} main{height:1080px;padding:115px 140px;display:flex;flex-direction:column;border-top:8px solid var(--color-accent)} .label{font-size:25px;letter-spacing:4px;color:var(--color-accent);text-transform:uppercase} h1{font-size:76px;font-weight:550;line-height:1.12;margin:62px 0 38px;max-width:1500px} ul{margin:0;padding:0;list-style:none} li{font-size:38px;line-height:1.5;margin:20px 0;padding-left:30px;border-left:3px solid var(--color-line-strong)} footer{margin-top:auto;display:flex;justify-content:space-between;font-size:24px;color:var(--color-fg-muted);border-top:1px solid var(--color-line);padding-top:24px}`;
    await writeFile(join(here, 'slides.css'), style);

const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
for (const [index,s] of segments.entries()) {
if(s.kind !== 'slide') continue
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escape(s.title)}</title><link rel="stylesheet" href="../slides.css"><main><div class="label">Blaze UAV / ${escape(s.chapter)}</div><h1>${escape(s.title)}</h1><ul>${s.bullets.map(b=>`<li>${escape(b)}</li>`).join('')}</ul><footer><span>${escape(s.caption)}</span><span>${String(index+1).padStart(2,'0')} / ${segments.length}</span></footer></main></html>`
await writeFile(join(out,s.id+'.html'),html)
}
}
