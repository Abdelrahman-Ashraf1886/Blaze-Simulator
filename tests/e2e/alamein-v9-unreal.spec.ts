import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, chooseWorld, commit, launchApp, openFlight, root, startFlight } from './helpers'

const shots = join(root, 'release', 'v9-flight')
const viewerLog = join(root, 'release/blaze-unreal/Windows/BlazeUnreal/Saved/Logs/BlazeUnreal.log')

for (const time of ['day', 'night']) test(`a local flight in V9 shows in the cooked viewer by ${time}`, async () => {
  test.skip(process.platform !== 'win32' || !process.env.BLAZE_TEST_WINDOWS_ALAMEIN,
    'Requires the cooked Windows viewer, the V9 flight levels and a graphics device')
  test.setTimeout(300_000)
  mkdirSync(shots, { recursive: true })
  const profile = await mkdtemp(join(tmpdir(), 'blaze-v9-'))
  const { app, page } = await launchApp(profile)
  try {
    await buildQuad(page, 'V9 quad', { environment: true })
    await openFlight(page, 'V9 quad')
    await chooseWorld(page, 'alamein-v9')
    await page.getByRole('button', { name: 'High', exact: true }).click()
    await page.locator('#campus-traffic').selectOption('busy')
    await page.locator('#campus-renderer').selectOption('follow')
    await page.locator('#campus-time').selectOption(time)
    await expect(page.locator('#picture-height')).toHaveValue('1080')
    if (time === 'night') await page.locator('#picture-height').selectOption('720')
    await page.getByTestId('flight-mode').selectOption('position')
    await commit(page, 'flight-altitude', '0')
    await commit(page, 'flight-cutoff-value', '12')
    const preview = page.getByAltText('Unreal flight view')
    const track: string[] = []
    const note = async (name: string) => {
      const read = (id: string) => page.getByTestId(`flight-instrument-${id}`).innerText()
      const damage = page.getByTestId('flight-damage-notes')
      track.push([name, await read('altitude'), await read('speed'), await damage.count() ? await damage.innerText() : ''].join(' | ').replace(/\s+/g, ' '))
    }
    const shoot = async (name: string) => {
      const src = await preview.getAttribute('src')
      writeFileSync(join(shots, `${time}-${name}.jpg`), Buffer.from(src!.split(',')[1]!, 'base64'))
    }
    await startFlight(page)
    await expect(preview).toBeVisible()
    await expect.poll(() => preview.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(time === 'day' ? 1920 : 1280)
    await shoot('1-ground')
    await page.getByTestId('flight-takeoff-altitude').fill('6')
    await page.getByRole('button', { name: 'Takeoff', exact: true }).click()
    await page.waitForTimeout(8000)
    await shoot('2-hover')
    await note('hover')
    await page.screenshot({ path: join(shots, `${time}-app.png`) })
    await page.getByRole('button', { name: 'Manual', exact: true }).click()
    await page.getByLabel(/Keyboard sticks/).focus()
    await page.keyboard.down('ArrowUp')
    try {
      // Different pictures shown in the app, over twelve seconds of flight.
      const shown = preview.evaluate((element) => new Promise<number>((resolve) => {
        let count = 0
        const watch = new MutationObserver(() => { count++ })
        watch.observe(element, { attributes: true, attributeFilter: ['src'] })
        setTimeout(() => { watch.disconnect(); resolve(count / 12) }, 12_000)
      }))
      for (let second = 1; second <= 6; second++) { await page.waitForTimeout(1000); await note(`forward ${second} s`) }
      await shoot('3-forward')
      const memory = execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).trim()
      const appRate = await shown
      await shoot('4-forward')
      const log = readFileSync(viewerLog, 'utf8')
      const frames = log.split('\n').filter((line) => line.includes('Frame rate')).map((line) => line.trim())
      const result = { time, picturesPerSecondInApp: appRate, cardMemoryMiB: Number(memory), viewer: frames, track }
      writeFileSync(join(shots, `${time}.json`), JSON.stringify(result, null, 2))
      console.log(JSON.stringify(result, null, 2))
      expect(log).toContain(`Loaded authored level /Game/Blaze/Worlds/AlameinV9${time === 'night' ? 'Night' : ''}.`)
      expect(frames.length).toBeGreaterThan(0)
      expect(appRate).toBeGreaterThan(0)
    } finally { await page.keyboard.up('ArrowUp') }
    await note('stick released')
    await page.getByRole('button', { name: 'Land', exact: true }).click()
    await page.waitForTimeout(15_000)
    await shoot('5-landed')
    await note('landed')
    console.log(track.join('\n'))
    await expect(page.getByTestId('flight-status')).toHaveText('Running')
    await expect(preview).toBeVisible()
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 8 })
  }
})
