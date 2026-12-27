import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cp, readdir, readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, chooseWorld, commit, launchApp, openFlight } from './helpers'

function waitForTelemetry() {
  return new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: 5760 })
    let pending = Buffer.alloc(0)
    const timeout = setTimeout(() => socket.destroy(new Error('No ArduCopter heartbeat')), 15_000)
    socket.once('close', () => clearTimeout(timeout))
    socket.on('error', reject)
    socket.on('data', (bytes) => {
      pending = Buffer.concat([pending, bytes])
      while (pending.length >= 10) {
        const version2 = pending[0] === 0xfd
        if (!version2 && pending[0] !== 0xfe) {
          pending = pending.subarray(1)
          continue
        }
        const header = version2 ? 10 : 6
        const length = header + pending[1]! + 2 + (version2 && (pending[2]! & 1) ? 13 : 0)
        if (pending.length < length) return
        const messageId = version2 ? pending.readUIntLE(7, 3) : pending[5]
        if (messageId === 0 && pending[1]! >= 9 && pending[header + 4] === 2 && pending[header + 5] === 3) {
          socket.destroy()
          resolve()
          return
        }
        pending = pending.subarray(length)
      }
    })
  })
}

test('Start flight with an autopilot starts native ArduCopter, the live twin and a Mission Planner endpoint', async () => {
  test.skip(process.platform !== 'win32' || !process.env.BLAZE_TEST_WINDOWS_SITL, 'Requires Windows and the upstream SITL download')
  test.setTimeout(240_000)
  const profile = await mkdtemp(join(tmpdir(), 'blaze-sitl-e2e-'))
  const firmware = process.env.BLAZE_TEST_SITL_FIRMWARE
  if (firmware) await cp(firmware, join(profile, 'sitl', 'arducopter-7881f75'), { recursive: true })
  const { app, page } = await launchApp(profile)
  try {
    await buildQuad(page, 'Native SITL quad', { environment: true })
    await openFlight(page, 'Native SITL quad')
    await commit(page, 'flight-altitude', '0')
    await commit(page, 'flight-cutoff-value', '12')
    await chooseWorld(page, 'alamein-v9')
    await page.getByRole('button', { name: 'High', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Open digital twin' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Open Unreal Engine 5 view' })).toHaveCount(0)
    await page.getByRole('switch', { name: 'Use an autopilot' }).check()
    await expect(page.getByTestId('autopilot-stack')).toHaveValue('ardupilot')
    await page.getByRole('button', { name: /^Sensors/ }).last().click()
    await page.getByRole('checkbox', { name: 'GPS', exact: true }).uncheck()
    await expect(page.getByTestId('autopilot-no-missions')).toContainText(/until you turn on .*GPS/)
    for (const sensor of ['GPS', 'Compass', 'Barometer']) await page.getByRole('checkbox', { name: sensor, exact: true }).check()
    const takeoff = process.env.BLAZE_TEST_SITL_TAKEOFF
    if (takeoff) await page.getByLabel('Record SITL RGB and depth').check()
    await page.getByTestId('flight-start').click()
    await expect(page.getByTestId('flight-loading')).toBeVisible()
    const twin = page.getByTestId('digital-twin')
    await expect(twin).toBeVisible({ timeout: 120_000 })
    await expect(twin.getByRole('button', { name: 'Open Unreal Engine 5 view' })).toHaveCount(0)
    await expect(page.locator('[data-phase=flight]')).toBeVisible({ timeout: 120_000 })
    await page.keyboard.press('f')
    await waitForTelemetry()
    await expect(twin.locator('header').getByRole('status').first()).toContainText('ArduPilot SITL', { timeout: 30_000 })
    await waitForTelemetry()
    await expect(twin.locator('header').getByRole('status').first()).toContainText('ArduPilot SITL')
    await expect(twin.getByAltText('Unreal SITL view')).toBeVisible({ timeout: 60_000 })
    const tools = page.getByTestId('autopilot-tools')
    await tools.getByLabel('Mission name').fill('Empty')
    await tools.getByRole('button', { name: 'Save mission' }).click({ timeout: 30_000 })
    await expect(tools.getByRole('alert')).toContainText('no mission yet')
    await tools.getByRole('button', { name: 'Fail GPS' }).click()
    await expect(tools.getByLabel('Failures in this flight')).toContainText('GPS failed at')
    await tools.getByRole('button', { name: 'Restore GPS' }).click()
    await expect(tools.getByLabel('Failures in this flight')).toContainText('GPS restored at')
    await tools.getByLabel('Fails').selectOption('30')
    await tools.getByRole('button', { name: 'Fail Front right motor' }).click()
    await expect(tools.getByLabel('Failures in this flight')).toContainText('Front right motor fails at')
    await tools.getByRole('button', { name: 'Cancel Front right motor' }).click()
    await expect(tools.getByLabel('Failures in this flight')).not.toContainText('motor')
    await tools.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(__dirname, '../../test-results/sitl-tools.png') })
    if (takeoff) {
      const captures = join(profile, 'sitl', 'captures')
      async function altitude() {
        const files = await readdir(captures, { recursive: true }).catch(() => [])
        const samples = await Promise.all(files.filter(file => file.endsWith('.json')).map(async file => {
          try { return JSON.parse(await readFile(join(captures, file), 'utf8')).cameraPositionM[2] as number }
          catch { return -Infinity }
        }))
        return Math.max(-Infinity, ...samples)
      }
      await expect.poll(altitude, { timeout: 20_000 }).toBeGreaterThan(-1)
      const before = await altitude()
      const preview = twin.getByAltText('Unreal SITL view')
      const initialImage = await preview.getAttribute('src')
      await promisify(execFile)(takeoff, [join(__dirname, 'fixtures', 'sitl-takeoff.py')], { timeout: 120_000 })
      await expect.poll(() => preview.getAttribute('src')).not.toBe(initialImage)
      await expect.poll(altitude, { timeout: 20_000 }).toBeGreaterThan(before + 2)
    }
    // The keyboard does not fly: the ground station does.
    await page.keyboard.press('t')
    await expect(page.getByText('Controlled by your ground station.', { exact: true })).toBeVisible()
    await page.screenshot({ path: join(__dirname, '../../test-results/sitl-flight.png') })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'End flight', exact: true }).click()
    await expect(page.getByTestId('flight-start')).toBeEnabled()
    await expect.poll(async () => {
      try { await waitForTelemetry(); return true } catch { return false }
    }).toBe(false)
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
})
