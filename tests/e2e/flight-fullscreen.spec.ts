import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, commit, launchApp, openFlight, openFlightDebug, trackErrors } from './helpers'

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
const windowFullScreen = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isFullScreen())
const simTime = async (page: Page) => Number.parseFloat(await page.getByTestId('flight-debug')
  .locator('dt', { hasText: /^Time$/ }).locator('xpath=following-sibling::dd').innerText())

async function expectChrome(page: Page, shown: boolean) {
  const state = shown ? 'visible' : 'hidden'
  await page.locator('#sidebar').waitFor({ state })
  await page.getByText('Engine connected').waitFor({ state })
}

test('a flight shows only the world; keys bring up the data, the menu and the cameras', async () => {
  test.setTimeout(180_000)
  const { app, page } = await launchApp(userData)
  running.push(app)
  const errors = trackErrors(page)
  await buildQuad(page, 'Wide quad', { environment: true })
  await openFlight(page, 'Wide quad')
  await page.setViewportSize({ width: 880, height: 560 })
  await expectChrome(page, true)
  await commit(page, 'flight-altitude', '0')
  await commit(page, 'flight-cutoff-value', '12')
  await page.getByTestId('flight-mode').selectOption('position')

  await page.getByTestId('flight-start').click()
  await expect(page.locator('[data-phase=flight]')).toBeVisible()
  await expectChrome(page, false)
  await expect(sticks(page)).toBeFocused()
  await expect(page.getByText('F: flight data · Esc: menu · Space: pause')).toBeVisible()
  await expect(page.getByTestId('flight-data')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: /Flight Simulator/ })).toBeHidden()
  await expect(page.getByRole('combobox', { name: 'Camera view' })).toBeHidden()
  const canvas = await sticks(page).locator('canvas').first().elementHandle()
  const sameCanvas = () => sticks(page).locator('canvas').first().evaluate((now, before) => now === before, canvas)
  // The hint leaves by itself.
  await expect(page.getByText('F: flight data · Esc: menu · Space: pause')).toHaveCount(0, { timeout: 10_000 })
  await page.screenshot({ path: join(__dirname, '../../test-results/flight-clean.png') })

  // F: the data comes and goes over the world, and the sticks keep working.
  await page.keyboard.press('f')
  await expect(page.getByTestId('flight-status')).toHaveText('Running')
  await openFlightDebug(page)
  for (const name of ['Pause', 'Takeoff', 'Land']) await expect(button(page, name)).toBeInViewport({ ratio: 1 })
  await sticks(page).focus()
  await page.keyboard.down('d')
  await expect(page.getByText(/^Stick preview/)).toContainText('yaw right 1')
  await page.keyboard.up('d')
  await expect(page.getByText(/^Stick preview/)).toContainText('yaw right 0')
  await page.screenshot({ path: join(__dirname, '../../test-results/flight-data.png') })

  // Letters typed in a field are not shortcuts.
  await page.getByTestId('flight-takeoff-altitude').focus()
  await page.keyboard.press('f')
  await expect(page.getByTestId('flight-data')).toBeVisible()
  await sticks(page).focus()
  await page.keyboard.press('f')
  await expect(page.getByTestId('flight-data')).toHaveCount(0)
  await expect(sticks(page)).toBeFocused()

  // C: a camera the mouse moves, then back. This build has no camera of its own.
  const view = page.getByTestId('flight-viewport')
  await page.keyboard.press('c')
  await expect(view).toHaveAttribute('data-camera', 'Orbit')
  await page.keyboard.press('c')
  await expect(view).toHaveAttribute('data-camera', 'Follow')

  // T takes off. Space pauses and resumes.
  await page.keyboard.press('f')
  await page.keyboard.press('t')
  await expect(page.getByTestId('flight-auto-status')).toContainText(/Takeoff|Hold/)
  await page.keyboard.press('Space')
  await expect(page.getByTestId('flight-status')).toContainText('Paused manually')
  await page.keyboard.press('Space')
  await expect(page.getByTestId('flight-status')).toHaveText('Running')

  // The menu pauses. Closing it goes on, and reload does not end the flight.
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('flight-menu')).toBeVisible()
  await expect(page.getByTestId('flight-status')).toContainText('Paused manually')
  await page.screenshot({ path: join(__dirname, '../../test-results/flight-menu.png') })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('flight-status')).toHaveText('Running')
  await expect(sticks(page)).toBeFocused()
  await page.keyboard.press('Control+r')
  const before = await simTime(page)
  await expect.poll(() => simTime(page)).toBeGreaterThan(before)
  expect(await sameCanvas()).toBe(true)

  // Restart begins again without the setup window.
  await page.keyboard.press('Escape')
  await page.getByTestId('flight-restart').click()
  await expect(page.getByTestId('flight-status')).toHaveText('Running')
  expect(await simTime(page)).toBeLessThan(before)

  // F1 lists the keys.
  await page.keyboard.press('F1')
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toContainText('Next camera')
  await page.keyboard.press('Escape')

  await page.keyboard.press('Control+1')
  await page.getByRole('button', { name: 'Stop and leave' }).click()
  await expectChrome(page, true)
  await expect(page.getByTestId('simulation-history').getByTestId('simulation-run').filter({ hasText: 'Wide quad' }).first()).toContainText('completed')
  expect(errors).toEqual([])
})

test('the app window keeps the full screen choice, and Esc never leaves it', async () => {
  const first = await launchApp(userData)
  running.push(first.app)
  await expect(button(first.page, 'Minimize')).toHaveCount(0)
  await button(first.page, 'Full screen (F11)').click()
  await expect.poll(() => windowFullScreen(first.app)).toBe(true)
  for (const name of ['Minimize', 'Exit full screen (F11)', 'Close Blaze UAV']) await expect(button(first.page, name)).toBeVisible()
  await first.page.keyboard.press('Escape')
  expect(await windowFullScreen(first.app)).toBe(true)
  await first.app.close()

  const second = await launchApp(userData)
  running.push(second.app)
  await expect.poll(() => windowFullScreen(second.app)).toBe(true)
  await button(second.page, 'Exit full screen (F11)').click()
  await expect.poll(() => windowFullScreen(second.app)).toBe(false)
  await expect(button(second.page, 'Minimize')).toHaveCount(0)
})
