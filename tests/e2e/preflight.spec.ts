import { expect, test, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, chooseWorld, commit, launchApp, openFlight, startFlight, stopFlight, trackErrors } from './helpers'

async function withFlightSetup(name: string, run: (page: Page) => Promise<void>) {
  const profile = await mkdtemp(join(tmpdir(), 'blaze-preflight-'))
  const { app, page } = await launchApp(profile)
  try {
    const errors = trackErrors(page)
    await buildQuad(page, name, { environment: true })
    await openFlight(page, name)
    await commit(page, 'flight-altitude', '0')
    await commit(page, 'flight-cutoff-value', '12')
    await run(page)
    expect(errors).toEqual([])
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
}

test('the user sets everything up, sees the world load, and the flight begins by itself', async () => {
  test.setTimeout(180_000)
  await withFlightSetup('Preflight quad', async (page) => {
    await chooseWorld(page, 'forest')
    await page.getByTestId('flight-mode').selectOption('altitude')
    await page.getByTestId('flight-start').click()
    const loading = page.getByRole('dialog', { name: 'Loading Forest' })
    await expect(loading).toBeVisible()
    await expect(loading.getByRole('progressbar', { name: 'Loading' })).toBeVisible()
    await expect(loading.locator('img')).toHaveJSProperty('complete', true)
    await expect(page.locator('[data-phase=flight]')).toBeVisible()
    await expect(loading).toHaveCount(0)
    await expect(page.getByLabel(/Keyboard sticks/)).toBeFocused()
    await page.keyboard.press('f')
    await expect(page.getByTestId('flight-mode-actual')).toHaveText('Altitude')
    await stopFlight(page)
    await expect(page.locator('input[name="flight-world"][value="forest"]')).toBeChecked()

    // Cancelling comes back here, with nothing flying.
    await page.getByTestId('flight-start').click()
    await page.keyboard.press('Escape')
    await expect(loading).toHaveCount(0)
    await expect(page.locator('[data-phase=setup]')).toBeVisible()
    await page.waitForTimeout(1500)
    await expect(page.getByTestId('flight-status')).toHaveCount(0)

    // The next visit starts from the same choices.
    await page.reload()
    await expect(page.locator('input[name="flight-world"][value="forest"]')).toBeChecked()
    await expect(page.getByTestId('flight-mode')).toHaveValue('altitude')
  })
})

test('a world the Unreal viewer cannot open still flies, in low graphics', async () => {
  test.skip(process.platform !== 'win32', 'The Unreal viewer runs on Windows.')
  test.setTimeout(240_000)
  await withFlightSetup('Fallback quad', async (page) => {
    await page.getByRole('button', { name: 'High', exact: true }).click()
    // No viewer in this repository holds this level. Where one does, the flight shows in Unreal.
    await chooseWorld(page, 'forest')
    await startFlight(page)
    await expect(page.getByRole('img', { name: 'Unreal flight view' }).or(page.getByText(/^Showing low graphics/)).first()).toBeVisible()
  })
})

test('an autopilot that is not running yet is named, and Cancel frees its port', async () => {
  test.skip(process.platform !== 'win32', 'The app starts autopilot links on Windows.')
  test.setTimeout(180_000)
  await withFlightSetup('Autopilot quad', async (page) => {
    await page.getByRole('switch', { name: 'Use an autopilot' }).check()
    const stack = page.getByTestId('autopilot-stack')
    await stack.selectOption('betaflight')
    await expect(page.getByTestId('flight-start')).toBeDisabled()
    await expect(page.getByTestId('autopilot-blocked')).toContainText('cannot fly in the app yet')
    await page.getByRole('button', { name: 'HITL', exact: true }).click()
    await stack.selectOption('px4')
    await page.getByTestId('autopilot-port').fill('COM3')
    await page.getByRole('button', { name: /^Sensors/ }).last().click()
    for (const sensor of ['GPS', 'Compass', 'Barometer']) await page.getByRole('checkbox', { name: sensor, exact: true }).check()
    await expect(page.getByTestId('autopilot-blocked')).toContainText('propellers off')
    await page.getByRole('button', { name: 'SITL', exact: true }).click()
    await page.getByTestId('autopilot-port').fill('45617')
    await expect(page.getByTestId('autopilot-blocked')).toHaveCount(0)

    const reach = () => new Promise<Socket | null>((resolve) => {
      const socket = connect(45617, '127.0.0.1')
      socket.once('connect', () => resolve(socket)).once('error', () => resolve(null))
    })
    await page.getByTestId('flight-start').click()
    await expect(page.getByTestId('flight-loading')).toContainText('Loading…')
    await expect(page.getByTestId('flight-loading')).toContainText('Waiting for your PX4 to connect', { timeout: 20_000 })
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.locator('[data-phase=setup]')).toBeVisible()
    await expect.poll(async () => { const socket = await reach(); socket?.destroy(); return socket === null }).toBe(true)

    // The choice is kept, and the drone can fly without it again.
    await expect(stack).toHaveValue('px4')
    await page.getByRole('switch', { name: 'Use an autopilot' }).uncheck()
    await startFlight(page)
  })
})
