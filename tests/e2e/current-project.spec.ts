import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { createProject, expectNoWindowScroll, launchApp, setZoom } from './helpers'

test('keeps the current project across pages and restarts until it is deleted', async () => {
  const userData = test.info().outputPath('user-data')
  await mkdir(userData, { recursive: true })
  const longName = 'W'.repeat(80)
  const first = await launchApp(userData)
  let alphaId: string
  try {
    const { app, page } = first
    await page.setViewportSize({ width: 880, height: 560 })
    await createProject(page, 'Alpha')
    await createProject(page, longName)
    await page.getByTestId('recent-projects').getByRole('link', { name: 'Alpha' }).click()
    await expect(page).toHaveURL(/#\/workshop\/[^/]+$/)
    alphaId = new URL(page.url()).hash.split('/')[2]!
    await expect(page.getByRole('link', { name: 'Current project: Alpha' })).toHaveAttribute('href', '#/projects')
    await page.getByRole('button', { name: 'Expand sidebar' }).click()
    const current = page.getByLabel('Current project', { exact: true })
    await expect(current).toHaveValue(alphaId)

    const flight = page.getByTestId('nav-/flight')
    await flight.click()
    await expect(page).toHaveURL((url) => url.hash === `#/flight/${alphaId}`)
    await expect(flight).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('flight-test')).toBeVisible()
    await current.focus()
    const [otherId] = await current.selectOption({ label: longName })
    await expect(current).not.toBeFocused()
    await expect(page).toHaveURL((url) => url.hash === `#/flight/${otherId}`)
    await expect(current).toHaveValue(otherId!)
    for (const zoom of [1, 2]) {
      await setZoom(app, zoom)
      await expect(current).toBeVisible()
      await expect(page.getByTestId('flight-test')).toBeVisible()
      await expectNoWindowScroll(page)
    }
    await setZoom(app, 1)

    await page.getByTestId('nav-/settings').click()
    await expect(page).toHaveURL(/#\/settings$/)
    await current.selectOption({ label: 'Alpha' })
    await expect(page).toHaveURL((url) => url.hash === `#/workshop/${alphaId}`)
    await expect(current).toHaveValue(alphaId)
  } finally {
    await first.app.close()
  }

  const { app, page } = await launchApp(userData)
  try {
    await page.getByTestId('nav-/tuning').click()
    await expect(page).toHaveURL((url) => url.hash === `#/tuning/${alphaId}`)
    await page.getByTestId('nav-/projects').click()
    await page.getByRole('button', { name: 'Delete Alpha' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete project', exact: true }).click()
    await expect(page.getByLabel('Current project', { exact: true })).toHaveValue('')
    await page.getByTestId('nav-/flight').click()
    await expect(page).toHaveURL(/#\/flight$/)
    await expect(page.getByRole('heading', { name: /Open a project/ })).toBeVisible()
  } finally {
    await app.close()
  }
})
