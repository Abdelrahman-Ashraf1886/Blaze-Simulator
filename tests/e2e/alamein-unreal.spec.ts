import { expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, chooseWorld, commit, launchApp, openFlight, startFlight, stopFlight } from './helpers'
import { unrealJpeg } from './unreal-picture'

test('cooked Alamein streams before local launch with movers and both camera choices', async () => {
  test.skip(process.platform !== 'win32' || !process.env.BLAZE_TEST_WINDOWS_ALAMEIN,
    'Requires the cooked Windows viewer, Alamein map and a graphics device')
  test.setTimeout(300_000)
  const profile = await mkdtemp(join(tmpdir(), 'blaze-alamein-'))
  const { app, page } = await launchApp(profile)
  try {
    await buildQuad(page, 'Campus quad', { environment: true })
    await openFlight(page, 'Campus quad')
    await chooseWorld(page, 'alamein')
    await page.getByRole('button', { name: 'High', exact: true }).click()
    await commit(page, 'flight-altitude', '0')
    await commit(page, 'flight-cutoff-value', '12')
    await page.getByLabel('Moving buses and students').selectOption('basic')
    const preview = page.getByRole('img', { name: 'Unreal flight view' })
    const pictures: Buffer[] = []
    for (const camera of ['follow', 'onboard']) {
      await page.locator('#campus-renderer').selectOption(camera)
      await startFlight(page)
      await expect(preview).toBeVisible()
      await expect(page.getByText('Alamein · Unreal Engine')).toBeVisible()
      await expect(page.getByText(/Unreal is showing an authored level/)).toBeVisible()
      await expect.poll(() => preview.evaluate((element) => element instanceof HTMLCanvasElement ? element.width : (element as HTMLImageElement).naturalWidth)).toBeGreaterThanOrEqual(960)
      await test.info().attach(camera, { body: await preview.screenshot(), contentType: 'image/png' })
      pictures.push(await unrealJpeg(preview))
      await stopFlight(page)
      await expect(preview).toHaveCount(0)
    }
    expect(pictures[1]).not.toEqual(pictures[0])
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 8 })
  }
})
