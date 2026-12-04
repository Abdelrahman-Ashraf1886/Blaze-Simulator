import { expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, commit, launchApp, openFlight } from './helpers'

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

test('SITL button starts native ArduCopter, the live twin and a Mission Planner endpoint', async () => {
  test.skip(process.platform !== 'win32' || !process.env.BLAZE_TEST_WINDOWS_SITL, 'Requires Windows and the upstream SITL download')
  test.setTimeout(240_000)
  const profile = await mkdtemp(join(tmpdir(), 'blaze-sitl-e2e-'))
  const { app, page } = await launchApp(profile)
  try {
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: ['C:/unreal-viewer-test/invalid.exe'] })
    })
    await buildQuad(page, 'Native SITL quad', { environment: true })
    await openFlight(page, 'Native SITL quad')
    await commit(page, 'flight-altitude', '0')
    await commit(page, 'flight-cutoff-value', '12')
    await page.getByRole('tab', { name: 'Setup', exact: true }).click()
    await page.locator('#flight-world').selectOption('warehouse')
    await expect(page.getByRole('button', { name: 'Open digital twin' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Open Unreal Engine 5 view' })).toBeEnabled()
    await page.getByRole('button', { name: 'Open Unreal Engine 5 view' }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'Choose the viewer executable' })).toBeVisible()
    await page.getByRole('button', { name: 'SITL', exact: true }).click()
    const twin = page.getByTestId('digital-twin')
    await expect(twin).toBeVisible({ timeout: 120_000 })
    await expect(twin.getByRole('button', { name: 'Open Unreal Engine 5 view' })).toBeVisible()
    await twin.getByRole('button', { name: 'Open Unreal Engine 5 view' }).click()
    await expect(twin.getByRole('alert').filter({ hasText: 'Choose the viewer executable' })).toBeVisible()
    await waitForTelemetry()
    await expect(twin.getByRole('status')).toContainText('ArduPilot SITL', { timeout: 30_000 })
    await waitForTelemetry()
    await expect(twin.getByRole('status')).toContainText('ArduPilot SITL')
    await twin.getByRole('button', { name: 'Stop SITL' }).click()
    await expect(page.getByRole('button', { name: 'SITL', exact: true })).toBeEnabled()
    await expect.poll(async () => {
      try { await waitForTelemetry(); return true } catch { return false }
    }).toBe(false)
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
})
