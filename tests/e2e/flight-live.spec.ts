import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, commit, createProject, launchApp, openFlight, openFlightDebug, setWorkshopSection, trackErrors, followBlocker } from './helpers'

let userData: string
const running: ElectronApplication[] = []
test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'blazeuav-flight-live-'))
})
test.afterEach(async () => {
  await Promise.all(running.splice(0).map((a) => a.close().catch(() => {})))
  rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

/** Screenshots for the DEVLOG go to test-results/ (not committed by the test run). */
const shot = (name: string) => join(__dirname, '../../test-results', `flight-live-${name}.png`)

/** A world-vector readout of the debug panel as numbers, e.g. "Origin (world)" → [x, y, z]. */
const readout = async (page: Page, label: string) => {
  const text = await page.getByTestId('flight-debug').locator('dt', { hasText: new RegExp(`^${label.replace(/[()]/g, '\\$&')}$`) }).locator('xpath=following-sibling::dd').innerText()
  return text.split('/').map((s) => Number.parseFloat(s))
}

test('live flight: a ready build starts, W climbs, release holds a vertical speed near 0', async () => {
  test.setTimeout(180_000)
  const { app, page } = await launchApp(userData)
  running.push(app)
  const errors = trackErrors(page)
  await buildQuad(page, 'Live quad', { environment: true })
  await openFlight(page, 'Live quad')

  // Everything the build needs is stated or entered; the flight conditions (altitude, cut-off) are the user's.
  await expect(page.getByTestId('flight-blocker')).toHaveCount(2)
  await expect(page.getByTestId('flight-blocker').first()).toHaveAttribute('data-item', 'flight-altitude')
  await expect(page.getByTestId('flight-blocker').nth(1)).toHaveAttribute('data-item', 'flight-cutoff')
  await expect(page.getByTestId('flight-start')).toBeDisabled()
  await expect(page.getByTestId('flight-pause')).toHaveCount(0)
  await expect(page.getByText('Demo data')).toHaveCount(0)
  await commit(page, 'flight-altitude', '0')
  await expect(page.getByTestId('flight-blocker')).toHaveCount(1)
  await commit(page, 'flight-cutoff-value', '12')
  await expect(page.getByTestId('flight-ready')).toBeVisible()
  await expect(page.getByTestId('flight-blockers')).toHaveCount(0)
  await expect(page.getByTestId('flight-start')).toBeEnabled()

  await page.getByTestId('flight-start').click()
  await expect(page.getByTestId('flight-status')).toHaveText('Running')
  await expect(page.getByTestId('flight-pause')).toBeVisible()
  await expect(page.getByTestId('flight-error')).toHaveCount(0)
  await openFlightDebug(page)
  const sticks = page.getByLabel(/Keyboard sticks/)
  const cue = page.getByTestId('flight-keyboard-cue')
  await expect(cue).toBeVisible()
  await cue.getByRole('button', { name: 'Resume control' }).click()
  await expect(sticks).toBeFocused()
  await expect(cue).toHaveCount(0)
  await expect.poll(async () => {
    const altitude = Number.parseFloat(await page.getByTestId('flight-instrument-altitude').innerText())
    return Math.abs(altitude - (await readout(page, 'CoM (world)'))[2]!)
  }).toBeLessThan(0.06)

  const dashboard = page.getByRole('link', { name: 'Dashboard', exact: true })
  await dashboard.click()
  const keep = page.getByRole('button', { name: 'Keep flying' })
  await expect(keep).toBeFocused()
  const before = (await readout(page, 'Time'))[0]!
  await expect.poll(async () => (await readout(page, 'Time'))[0]!).toBeGreaterThan(before)
  await keep.click()
  await expect(sticks).toBeFocused()
  await expect(cue).toHaveCount(0)
  // The live engine drives the readouts (time advances with real time); no demo labels while live.
  await expect.poll(async () => (await readout(page, 'Time'))[0]!, { timeout: 10_000 }).toBeGreaterThan(0.3)
  await expect(page.getByTestId('flight-debug')).not.toContainText('Demo telemetry')
  const z0 = (await readout(page, 'Origin (world)'))[2]!

  // Hold W for about a second: climb at up to 2 m/s. A loaded machine slows the simulation (it never
  // catches up), so wait for the climb rather than for a wall-clock second.
  await page.keyboard.down('KeyW')
  await page.waitForTimeout(1000)
  await expect.poll(async () => (await readout(page, 'Origin (world)'))[2]!, { timeout: 20_000, intervals: [250] }).toBeGreaterThan(z0 + 0.1)
  const climbing = (await readout(page, 'Linear (world)'))[2]!
  await page.screenshot({ path: shot('climb') })
  expect(climbing).toBeGreaterThan(0.2)

  // Release: the controller holds a vertical speed of 0 (it does not hold an altitude).
  await page.keyboard.up('KeyW')
  await expect.poll(async () => Math.abs((await readout(page, 'Linear (world)'))[2]!), { timeout: 10_000, intervals: [250] }).toBeLessThan(0.3)
  await page.screenshot({ path: shot('released') })
  await expect(page.getByTestId('flight-status')).toHaveText('Running')

  await page.getByTestId('flight-stop').click()
  await expect(page.getByTestId('flight-status')).toHaveText('Stopped')

  // The PX4 session can switch among manual modes in the air; Attitude hold requires a new session.
  const mode = page.getByTestId('flight-mode')
  const actualMode = page.getByTestId('flight-mode-actual')
  await mode.selectOption('stabilized')
  await page.getByTestId('flight-start').click()
  await expect(actualMode).toHaveText('Stabilized')
  await expect(mode.locator('option[value="attitudeHold"]')).toBeDisabled()
  const groundZ = (await readout(page, 'Origin (world)'))[2]!
  await page.keyboard.down('KeyW')
  await expect.poll(async () => (await readout(page, 'Origin (world)'))[2]!, { timeout: 20_000 }).toBeGreaterThan(groundZ + 0.1)
  await page.keyboard.up('KeyW')
  for (const next of ['Position', 'Altitude', 'Stabilized']) {
    await mode.selectOption({ label: next })
    await expect(actualMode).toHaveText(next)
    await expect(page.getByTestId('flight-status')).toHaveText('Running')
  }
  await page.getByTestId('flight-stop').click()
  await mode.selectOption('attitudeHold')

  await page.getByRole('tab', { name: 'Setup', exact: true }).click()
  // A charge cut-off ends the run, and the end reason is shown (the keys are cleared, the source stops).
  const start = page.getByTestId('flight-start')
  await expect(start).toBeEnabled()
  await start.focus()
  await page.getByTestId('flight-cutoff-type').selectOption('chargeMah')
  await expect(start).toBeDisabled() // the new type's value is not entered yet
  await expect(start).toBeFocused()
  await commit(page, 'flight-cutoff-value', '1')
  await expect(page.getByTestId('flight-start')).toBeEnabled()
  await page.getByTestId('flight-start').click()
  await expect(page.getByTestId('flight-status')).toHaveText(/^Run ended: Charge cut-off at \d+\.\d{3} s$/, { timeout: 30_000 })
  await openFlightDebug(page)
  await expect(page.getByTestId('flight-debug')).toContainText('Charge cut-off')
  await expect(page.getByTestId('flight-start')).toBeEnabled()
  expect(errors).toEqual([])

  await dashboard.click()
  await expect(page.getByTestId('simulation-history')).toBeVisible()
  await expect(page.getByTestId('leave-flight')).toHaveCount(0)

  // The conditions are saved with the project: after a restart they are still entered.
  await page.waitForTimeout(1000)
  await app.close()
  const second = await launchApp(userData)
  running.push(second.app)
  await openFlight(second.page, 'Live quad')
  await expect(second.page.getByRole('tab', { name: 'Debug' })).toHaveAttribute('aria-selected', 'true')
  await second.page.getByRole('tab', { name: 'Setup' }).click()
  await expect(second.page.getByTestId('flight-altitude')).toHaveValue('0')
  await expect(second.page.getByTestId('flight-cutoff-type')).toHaveValue('chargeMah')
  await expect(second.page.getByTestId('flight-cutoff-value')).toHaveValue('1')
  await expect(second.page.getByTestId('flight-ready')).toBeVisible()
})

test('live flight: a build missing a cut-off or an environment value shows the checklist and cannot start', async () => {
  test.setTimeout(180_000)
  const { app, page } = await launchApp(userData)
  running.push(app)
  const errors = trackErrors(page)
  await buildQuad(page, 'Unready quad', { environment: false })
  await openFlight(page, 'Unready quad')
  // The default world on Windows brings its own ground; this test needs the project's, which is not entered yet.
  await page.locator('#flight-world').selectOption({ label: 'Project environment' })
  await page.getByRole('tab', { name: 'Debug', exact: true }).click()
  await expect(page.getByTestId('flight-blockers')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('tab', { name: 'Setup', exact: true })).toHaveAttribute('aria-selected', 'true')

  const items = page.getByTestId('flight-blocker')
  const item = (id: string) => page.locator(`[data-testid=flight-blocker][data-item="${id}"]`)
  await expect(page.getByTestId('flight-blockers')).toBeVisible()
  for (const id of ['ground-friction', 'ground-restitution', 'flight-altitude', 'flight-cutoff']) await expect(item(id)).toBeVisible()
  await expect(items).toHaveCount(4)
  await expect(page.getByTestId('flight-ready')).toHaveCount(0)
  await expect(page.getByTestId('flight-start')).toBeDisabled()
  await page.screenshot({ path: shot('checklist') })

  // Entering the conditions leaves the environment values: still no start.
  await commit(page, 'flight-altitude', '0')
  await commit(page, 'flight-cutoff-value', '12')
  await expect(items).toHaveCount(2)
  const start = page.getByTestId('flight-start')
  const reason = 'Enter the missing values first (Flight setup).'
  await expect(start).toBeDisabled()
  await expect(start).toHaveAttribute('title', reason)
  await start.focus()
  await page.keyboard.press('Enter')
  const explanation = page.getByRole('dialog', { name: 'Why this is unavailable' })
  await expect(explanation.getByText(reason, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(explanation).toBeHidden()
  await expect(page.getByTestId('flight-status')).toHaveText('Stopped')

  // An item links to its field: the workshop's ground friction.
  await item('ground-friction').getByRole('button').click()
  await expect(page.getByTestId('ground-friction')).toBeFocused()
  expect(page.url()).toContain('#/workshop/')
  await commit(page, 'ground-friction', '0.6')
  await commit(page, 'ground-restitution', '0.1')
  await expect(page.getByTestId('environment-ready')).toBeVisible()
  await page.waitForTimeout(600)
  await openFlight(page, 'Unready quad')
  await expect(page.getByTestId('flight-ready')).toBeVisible()
  await expect(page.getByTestId('flight-start')).toBeEnabled()
  expect(errors).toEqual([])
})

test('live flight: missing motor and battery links open their workshop targets', async () => {
  const { app, page } = await launchApp(userData)
  running.push(app)
  const name = 'Empty quad'
  await createProject(page, name)
  await openFlight(page, name)

  await followBlocker(page, 'mount:motor-1')
  await expect(page).toHaveURL(/#\/workshop\//)
  const selection = () => page.evaluate(() => {
    const { workshopView } = (window as unknown as {
      __blazeTest?: { workshopView?: { getState(): { selection: { kind: string; id: string } | null } } }
    }).__blazeTest ?? {}
    return workshopView?.getState().selection ?? null
  })
  await expect.poll(selection).toEqual({ kind: 'mount', id: 'motor-1' })
  await expect(page).not.toHaveURL(/[?&]select=/)

  await setWorkshopSection(page, 'Add part', false)
  await openFlight(page, name)
  await followBlocker(page, 'battery')
  await expect(page).toHaveURL(/#\/workshop\//)
  await expect(page.locator('#add-part-battery')).toBeFocused()
  await expect(page).not.toHaveURL(/[?&]select=/)

  // The new battery has no library component yet: its item opens the workshop with that part selected.
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await selection())?.kind).toBe('part')
  const battery = await selection()
  await page.waitForTimeout(600) // the debounced save
  await openFlight(page, name)
  await followBlocker(page, `link:${battery!.id}`)
  await expect(page).toHaveURL(/#\/workshop\//)
  await expect.poll(selection).toEqual(battery)
  await expect(page.getByTestId('part-component')).toBeVisible()
})

test('a long checklist leaves the flight setup in view', async () => {
  const { app, page } = await launchApp(userData)
  running.push(app)
  await page.setViewportSize({ width: 1440, height: 900 })
  await createProject(page, 'Empty checklist')
  await openFlight(page, 'Empty checklist')

  const checklist = page.getByTestId('flight-blockers')
  const summary = checklist.locator('summary')
  await expect(summary).toHaveText(/^\d+ values missing before flight$/)
  await expect(checklist).not.toHaveAttribute('open', '')
  const tabs = page.getByRole('tablist')
  expect(await tabs.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
  await expect.poll(() => tabs.evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(300)
  await summary.click()
  await expect.poll(() => tabs.evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(500)
})
