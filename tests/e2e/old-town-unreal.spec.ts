import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, commit, launchApp, openFlight, root } from './helpers'

const shots = join(root, 'release', 'old-town-flight')
const viewerLog = join(root, 'release/blaze-unreal/Windows/BlazeUnreal/Saved/Logs/BlazeUnreal.log')

for (const view of ['follow', 'onboard']) test(`a local flight in Old Town shows in the cooked viewer, ${view}`, async () => {
  test.skip(process.platform !== 'win32' || !process.env.BLAZE_TEST_WINDOWS_ALAMEIN,
    'Requires the cooked Windows viewer, the Old Town level and a graphics device')
  test.setTimeout(300_000)
  mkdirSync(shots, { recursive: true })
  const profile = await mkdtemp(join(tmpdir(), 'blaze-town-'))
  const { app, page } = await launchApp(profile)
  try {
    await buildQuad(page, 'Town quad', { environment: true })
    await openFlight(page, 'Town quad')
    await page.getByRole('tab', { name: 'Setup', exact: true }).click()
    await page.locator('#flight-world').selectOption('old-town')
    if (view === 'follow') {
      await page.locator('#campus-renderer').selectOption('preview')
      await page.getByRole('button', { name: 'World overview' }).click()
      await page.waitForTimeout(3000)
      await page.screenshot({ path: join(shots, 'simple-model.png') })
    }
    await page.locator('#campus-renderer').selectOption(view)
    await expect(page.locator('#campus-traffic')).toHaveValue('town')
    await page.getByTestId('flight-mode').selectOption('position')
    await commit(page, 'flight-altitude', '0')
    await commit(page, 'flight-cutoff-value', '12')
    const preview = page.getByAltText('Unreal flight view')
    const read = async (id: string) => (await page.getByTestId(`flight-instrument-${id}`).innerText()).replace(/\s+/g, ' ')
    const track: string[] = []
    const shoot = async (name: string) => {
      const src = await preview.getAttribute('src')
      writeFileSync(join(shots, `${view}-${name}.jpg`), Buffer.from(src!.split(',')[1]!, 'base64'))
      if (name !== '1-ground') track.push([name, await read('altitude'), await read('speed')].join(' | ')) // no instruments before the start
    }
    await expect(preview).toBeVisible({ timeout: 120_000 })
    await shoot('1-ground')
    await page.getByTestId('flight-start').click()
    await expect(page.getByTestId('flight-status')).toHaveText('Running', { timeout: 60_000 })
    await page.getByTestId('flight-takeoff-altitude').fill('6')
    await page.getByRole('button', { name: 'Takeoff', exact: true }).click()
    await page.waitForTimeout(8000)
    await shoot('2-hover')
    await page.screenshot({ path: join(shots, `${view}-app.png`) })
    await page.getByRole('button', { name: 'Manual', exact: true }).click()
    await page.getByLabel(/Keyboard sticks/).focus()
    await page.keyboard.down('ArrowUp')
    try {
      await page.waitForTimeout(6000)
      await shoot('3-forward')
      await page.waitForTimeout(5000)
      await shoot('4-forward')
    } finally { await page.keyboard.up('ArrowUp') }
    const memory = execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).trim()
    await page.getByRole('button', { name: 'Land', exact: true }).click()
    await page.waitForTimeout(15_000)
    await shoot('5-landed')
    const log = readFileSync(viewerLog, 'utf8')
    const frames = log.split('\n').filter((line) => line.includes('Frame rate')).map((line) => line.split('Display: ').at(-1)!.trim())
    const result = { view, cardMemoryMiB: Number(memory), viewer: frames, track }
    writeFileSync(join(shots, `${view}.json`), JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result, null, 2))
    expect(log).toContain('Loaded authored level /Game/Blaze/Worlds/OldTown.')
    expect(frames.length).toBeGreaterThan(0)
    await expect(page.getByTestId('flight-status')).toHaveText('Running')
    await expect(preview).toBeVisible()
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 8 })
  }
})
