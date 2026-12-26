import { expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, commit, launchApp, openFlight } from './helpers'

for (const world of ['alamein', 'alamein-v9']) test(`a local flight runs with busy campus traffic in ${world}`, async () => {
  test.setTimeout(300_000)
  const profile = await mkdtemp(join(tmpdir(), 'blaze-traffic-'))
  const { app, page } = await launchApp(profile)
  try {
    await buildQuad(page, 'Traffic quad', { environment: true })
    await openFlight(page, 'Traffic quad')
    await page.getByRole('tab', { name: 'Setup', exact: true }).click()
    await page.locator('#flight-world').selectOption(world)
    const traffic = page.getByLabel('Moving buses and students')
    await expect(traffic).toHaveValue('off')
    await traffic.selectOption('busy')
    await expect(page.getByText('They are solid and show up in range and LiDAR readings', { exact: false })).toBeVisible()
    await commit(page, 'flight-altitude', '0')
    await commit(page, 'flight-cutoff-value', '12')
    await page.getByTestId('flight-start').click()
    await expect(page.getByTestId('flight-status')).toHaveText('Running', { timeout: 60_000 })
    await expect(traffic).toBeDisabled()
    await page.waitForTimeout(3000)
    await expect(page.getByTestId('flight-status')).toHaveText('Running')
    if (process.env.BLAZE_TRAFFIC_SHOT) {
      await page.screenshot({ path: process.env.BLAZE_TRAFFIC_SHOT.replace('.png', `-${world}.png`) })
      const overview = page.getByRole('button', { name: /world overview/i })
      if (await overview.count()) { await overview.first().click(); await page.waitForTimeout(3000); await page.screenshot({ path: process.env.BLAZE_TRAFFIC_SHOT.replace('.png', `-${world}-overview.png`) }) }
    }
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 8 })
  }
})
