import { expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, launchApp, trackErrors } from './helpers'

let userData: string
const running: ElectronApplication[] = []
test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'blazeuav-summary-'))
})
test.afterEach(async () => {
  await Promise.all(running.splice(0).map((a) => a.close().catch(() => {})))
  rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

test('the header exports a short summary of the build from any page', async () => {
  const { app, page } = await launchApp(userData)
  running.push(app)
  const errors = trackErrors(page)
  await expect(page.getByTestId('header-export-report')).toBeDisabled()
  await buildQuad(page, 'Summary Quad', { environment: false })

  // The header stays on every page, the flight page included.
  await page.goto(page.url().replace(/#.*$/, '#/flight'))
  const pdf = process.env.SUMMARY_PDF ?? join(userData, 'summary.pdf')
  // Answer the save dialog, and do not open the PDF viewer.
  await app.evaluate(({ dialog, shell }, path) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as typeof dialog.showSaveDialog
    shell.openPath = async () => ''
  }, pdf)
  const button = page.getByTestId('header-export-report')
  await expect(button).toBeEnabled()
  await button.click()

  await expect(page.getByTestId('header-export-status')).toHaveText(`Saved ${pdf}`, { timeout: 120_000 })
  expect(readFileSync(pdf).subarray(0, 4).toString()).toBe('%PDF')
  // The off-screen summary is gone again, and the page under it is untouched.
  await expect(page.getByTestId('summary-print-root')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('the summary lists the build: name, type, top view, parts, physics, drag and vibration', async () => {
  const { app, page } = await launchApp(userData)
  running.push(app)
  await buildQuad(page, 'Summary Quad', { environment: false })
  await app.evaluate(({ dialog }) => {
    // Hold the save dialog, so the off-screen summary stays to be read.
    dialog.showSaveDialog = (() => new Promise(() => {})) as typeof dialog.showSaveDialog
  })
  await page.getByTestId('header-export-report').click()
  const report = page.getByTestId('summary-report')
  await expect(report.getByTestId('summary-name')).toHaveText('Summary Quad')
  await expect(report.getByTestId('summary-type')).toContainText('Quad X')
  await expect(report.getByTestId('summary-topview').locator('svg circle')).not.toHaveCount(0)
  await expect(report.getByTestId('summary-components')).toContainText('MN3110 KV470')
  await expect(report.getByTestId('summary-components').locator('tbody tr')).toHaveCount(4)
  await expect(report.getByTestId('summary-physics')).toContainText('Thrust to weight')
  await expect(report.getByTestId('summary-drag')).toContainText('Drag at 12 m/s')
  await expect(report.getByTestId('summary-vibration')).toContainText('Modes clear')
})
