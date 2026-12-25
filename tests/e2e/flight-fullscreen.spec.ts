import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, commit, followBlocker, launchApp, openFlight, openFlightDebug, trackErrors } from './helpers'

let userData: string
const running: ElectronApplication[] = []
test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'blazeuav-flight-fullscreen-'))
})
test.afterEach(async () => {
  await Promise.all(running.splice(0).map((a) => a.close().catch(() => {})))
  rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const sticks = (page: Page) => page.getByLabel(/Keyboard sticks/)
const panel = (page: Page) => page.locator('aside[aria-label="Flight panel"]')
const inFullScreen = (page: Page) => page.evaluate(() => !!document.fullscreenElement)
/** Simulated time, read from the debug panel even while the panel is hidden. */
const simTime = async (page: Page) => Number.parseFloat(await page.getByTestId('flight-debug')
  .locator('dt', { hasText: /^Time$/ }).locator('xpath=following-sibling::dd').evaluate((e) => e.textContent ?? ''))

async function expectChrome(page: Page, shown: boolean) {
  const count = shown ? 'visible' : 'hidden'
  await page.locator('#sidebar').waitFor({ state: count })
  await page.getByText('Engine connected').waitFor({ state: count })
  expect(await page.evaluate(() => document.documentElement.hasAttribute('data-flight-fullscreen'))).toBe(!shown)
}

test('flight full screen keeps the run, the view and the commands', async () => {
  test.setTimeout(180_000)
  const { app, page } = await launchApp(userData)
  running.push(app)
  const errors = trackErrors(page)
  await buildQuad(page, 'Wide quad', { environment: true })
  await openFlight(page, 'Wide quad')
  await page.setViewportSize({ width: 880, height: 560 })
  await expectChrome(page, true)

  // Stopped: the missing values move above the view, and a link opens the panel at its field.
  await page.getByRole('tab', { name: 'Autopilot', exact: true }).click()
  await page.getByPlaceholder('Version or commit').fill('v1.17-test')
  await expect(page.getByTestId('flight-blockers')).toHaveCount(1)
  await button(page, 'Full screen').click()
  await expect.poll(() => inFullScreen(page)).toBe(true)
  await expectChrome(page, false)
  await expect(panel(page)).toBeHidden()
  await expect(page.getByTestId('flight-blockers')).toHaveCount(1)
  await expect(page.getByTestId('flight-blockers')).toBeVisible()
  await button(page, 'Show panel').click()
  await expect(page.getByPlaceholder('Version or commit')).toHaveValue('v1.17-test')
  await expect(page.getByTestId('flight-blockers')).toHaveCount(1)
  await button(page, 'Hide panel').click()
  // Leaving with focus on a message above the view does not lose the focus.
  await page.getByTestId('flight-blocker').first().getByRole('button').focus()
  await page.evaluate(() => document.exitFullscreen())
  await expectChrome(page, true)
  await expect(sticks(page)).toBeFocused()
  await button(page, 'Full screen').click()
  await expectChrome(page, false)
  await followBlocker(page, 'flight-altitude')
  await expect(panel(page)).toBeVisible()
  await expect(page.getByTestId('flight-altitude')).toBeFocused()
  await commit(page, 'flight-altitude', '0')
  await commit(page, 'flight-cutoff-value', '12')
  await button(page, 'Exit full screen').click()
  await expect.poll(() => inFullScreen(page)).toBe(false)
  await expectChrome(page, true)

  // Running: nothing restarts, and the sticks work without a click on the view.
  await page.getByTestId('flight-mode').selectOption('position')
  await openFlightDebug(page)
  await page.getByTestId('flight-start').click()
  await expect(page.getByTestId('flight-status')).toHaveText('Running')
  await expect.poll(() => simTime(page), { timeout: 10_000 }).toBeGreaterThan(0.3)
  const canvas = await sticks(page).locator('canvas').first().elementHandle()
  const sameCanvas = () => sticks(page).locator('canvas').first().evaluate((now, before) => now === before, canvas)
  const before = await simTime(page)

  await button(page, 'Full screen').click()
  await expect.poll(() => inFullScreen(page)).toBe(true)
  await expectChrome(page, false)
  await expect(sticks(page)).toBeFocused()
  for (const name of ['Stop', 'Pause', 'Takeoff', 'Land']) await expect(button(page, name)).toBeInViewport({ ratio: 1 })
  await expect(page.getByText(/^Stick preview/)).toBeInViewport({ ratio: 1 })
  await page.keyboard.down('d')
  await expect(page.getByText(/^Stick preview/)).toContainText('yaw right 1')
  await page.keyboard.up('d')
  await expect(page.getByText(/^Stick preview/)).toContainText('yaw right 0')
  await expect.poll(() => simTime(page)).toBeGreaterThan(before)
  expect(await sameCanvas()).toBe(true)
  await page.screenshot({ path: join(__dirname, '../../test-results/flight-fullscreen.png') })

  await button(page, 'Show panel').click()
  await expect(panel(page)).toBeVisible()
  await expect(sticks(page)).toBeFocused()
  await button(page, 'Hide panel').click()
  await expect(panel(page)).toBeHidden()
  await expect(sticks(page)).toBeFocused()

  // The browser handles Esc itself, so leave the way it does.
  const inside = await simTime(page)
  await page.evaluate(() => document.exitFullscreen())
  await expectChrome(page, true)
  await expect(panel(page)).toBeVisible()
  await expect(button(page, 'Full screen')).toBeVisible()
  await expect(sticks(page)).toBeFocused()
  await expect.poll(() => simTime(page)).toBeGreaterThan(inside)
  await expect(page.getByTestId('flight-status')).toHaveText('Running')
  expect(await sameCanvas()).toBe(true)

  await page.getByRole('link', { name: 'Dashboard', exact: true }).click()
  await page.getByRole('button', { name: 'Stop and leave' }).click()
  const row = page.getByTestId('simulation-history').getByTestId('simulation-run').filter({ hasText: 'Wide quad' }).first()
  await expect(row).toContainText('completed')
  await openFlight(page, 'Wide quad')

  // Another page never inherits the hidden sidebar, also when the window was already full screen.
  await page.locator('body').click({ position: { x: 1, y: 1 } })
  await page.evaluate(() => document.documentElement.requestFullscreen())
  await expect(page.locator('#sidebar')).toBeVisible()
  await button(page, 'Full screen').click()
  await expectChrome(page, false)
  await page.evaluate(() => { location.hash = '#/' })
  await expect.poll(() => inFullScreen(page)).toBe(false)
  await expectChrome(page, true)
  expect(errors).toEqual([])
})
