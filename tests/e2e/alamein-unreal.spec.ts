import { expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, commit, launchApp, openFlight } from './helpers'

test('cooked Alamein streams before local launch with movers and both camera choices', async () => {
  test.skip(process.platform !== 'win32' || !process.env.BLAZE_TEST_WINDOWS_ALAMEIN,
    'Requires the cooked Windows viewer, Alamein map and a graphics device')
  test.setTimeout(300_000)
  const profile = await mkdtemp(join(tmpdir(), 'blaze-alamein-'))
  const { app, page } = await launchApp(profile)
  try {
    await buildQuad(page, 'Campus quad', { environment: true })
    await openFlight(page, 'Campus quad')
    await page.getByRole('tab', { name: 'Setup', exact: true }).click()
    await page.locator('#flight-world').selectOption('alamein')
    const choice = page.locator('#campus-renderer')
    await expect(choice).toHaveValue('follow')
    await page.getByRole('checkbox', { name: 'Moving bus and people' }).check()
    await commit(page, 'flight-altitude', '0')
    await commit(page, 'flight-cutoff-value', '12')
    const preview = page.getByAltText('Unreal flight view')
    const record = async (name: string) => {
      await expect(preview).toBeVisible({ timeout: 75_000 })
      await expect(page.getByText('Alamein · Unreal Engine')).toBeVisible()
      await expect(page.getByText(/Unreal is showing an authored level/)).toBeVisible()
      await expect.poll(() => preview.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThanOrEqual(960)
      await test.info().attach(name, { body: await preview.screenshot(), contentType: 'image/png' })
      return preview.getAttribute('src')
    }
    const follow = await record('Engineering entrance')
    await choice.selectOption('preview')
    await expect(preview).toHaveCount(0)
    await expect(page.getByText('Alamein · Lightweight preview')).toBeVisible()
    await choice.selectOption('onboard')
    await expect.poll(async () => {
      if (!await preview.isVisible()) return false
      const current = await preview.getAttribute('src')
      return Boolean(current && current !== follow)
    }, { timeout: 75_000 }).toBe(true)
    const onboard = await record('Onboard')
    expect(onboard).not.toBe(follow)
    await page.getByTestId('flight-start').click()
    await expect(page.getByTestId('flight-status')).toHaveText('Running')
    await expect(preview).toBeVisible()
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 8 })
  }
})
