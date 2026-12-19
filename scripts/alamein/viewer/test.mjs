import { chromium } from '@playwright/test'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
const browser=await chromium.launch({
  executablePath:process.env.CHROMIUM_PATH||undefined,
  args:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']
})
try{
  const p=await browser.newPage({viewport:{width:1440,height:900},offline:true})
  const issues=[]
  p.on('console',m=>{if(m.type()==='error')issues.push(m.text())})
  p.on('pageerror',e=>issues.push(e.message))
  p.on('request',r=>{if(/^https?:/.test(r.url())) issues.push(r.url())})
  await p.goto(pathToFileURL(resolve(process.argv[2]||'Blaze_Alamein_3D.html')).href)
  await p.locator('canvas').waitFor({timeout:5000})
  assert.equal(await p.locator('#route button').count(),7)
  for(const view of ['campus','building','inside']){
    await p.locator('[data-view="'+view+'"]').click()
    assert.equal(await p.locator('[data-view="'+view+'"]').getAttribute('aria-pressed'),'true')
    assert.ok(await p.locator('canvas').evaluate(c=>c.getContext('webgl2')!==null))
    if(process.argv[3] && (process.argv[4]||'inside')===view)await p.screenshot({path:process.argv[3]})
  }
  await p.locator('#route button').last().click()
  assert.match(await p.locator('#readout').innerText(),/404.33.*115.39.*1.79/)
  await p.locator('#reset').click()
  assert.match(await p.locator('#readout').innerText(),/437.76.*99.97/)
  await p.setViewportSize({width:390,height:844})
  await p.locator('[data-view="campus"]').click()
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),390)
  assert.deepEqual(issues,[])
  console.log('PASS offline WebGL2 · 3 views · 7 stations · hall and spawn · mobile layout')
}finally{await browser.close()}
