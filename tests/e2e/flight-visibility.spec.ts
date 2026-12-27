import { expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, commit, contrastShare, launchApp, openFlight, startFlight } from './helpers'

test('shows the aircraft against the project environment', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'blazeuav-flight-visibility-'))
  try {
    const { app, page } = await launchApp(userData)
    try {
      const project = 'Visibility quad'
      await page.setViewportSize({ width: 1440, height: 900 })
      await buildQuad(page, project, { environment: true })
      await page.evaluate(() => {
        const id = location.hash.split('/').at(-1)
        localStorage.setItem(`flight.world.${id}`, 'null')
      })
      await openFlight(page, project)
      await commit(page, 'flight-altitude', '0')
      await commit(page, 'flight-cutoff-value', '12')
      await startFlight(page)
      const viewport = page.getByTestId('flight-viewport')
      await expect(viewport.locator('canvas')).toBeVisible()
      await expect.poll(() => contrastShare(page, viewport), { timeout: 10_000 }).toBeGreaterThan(4)
    } finally {
      await app.close()
    }
  } finally {
    await rm(userData, { recursive: true, force: true })
  }
})
