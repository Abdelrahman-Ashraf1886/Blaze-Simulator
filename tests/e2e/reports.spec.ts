import { expect, test, type ElectronApplication } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, launchApp, root, trackErrors } from './helpers'

let userData: string
let out: string
const running: ElectronApplication[] = []
test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'blazeuav-reports-'))
  out = process.env.BLAZE_REPORT_SHOTS ?? mkdtempSync(join(tmpdir(), 'blazeuav-reports-out-'))
})
test.afterEach(async () => {
  await Promise.all(running.splice(0).map((a) => a.close().catch(() => {})))
  rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

const analyserReady = existsSync(join(root, 'scripts/aero-analyser', process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'))

test('Engineering Analysis exports a CSV; Analysis runs both reports and saves them as PDFs', async () => {
  test.skip(!analyserReady, 'Run npm run aero:setup first.')
  test.setTimeout(240_000)
  const { app, page } = await launchApp(userData)
  running.push(app)
  const errors = trackErrors(page)
  await buildQuad(page, 'Report quad', { environment: true })
  // Every dialog answers with a file in the output folder.
  await app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      const o = args.find((a) => a && typeof a === 'object' && 'defaultPath' in (a as object)) as { defaultPath: string }
      return { canceled: false, filePath: `${dir}/${o.defaultPath.split(/[\\/]/).pop()}` }
    }) as typeof dialog.showSaveDialog
  }, out)

  const id = page.url().split('/').pop()!
  await page.evaluate((p) => { location.hash = `#/analysis/${p}` }, id)
  await expect(page.getByTestId('analysis-aero-ready')).toBeVisible()
  await expect(page.getByTestId('analysis-rotor-row')).toHaveCount(4)
  await page.screenshot({ path: join(out, 'engineering-analysis.png'), fullPage: true })
  await page.getByTestId('analysis-export-csv').click()
  await expect(page.getByTestId('analysis-export-status')).toContainText('.csv')
  const csv = readFileSync(join(out, 'Report quad engineering analysis.csv'), 'utf8')
  expect(csv).toContain('aero_spec,spec,Analyser spec,prop_diameter_in,13')
  expect(csv).toContain('vibration,arm-1,')
  await page.getByTestId('analysis-export-design').click()
  await expect(page.getByTestId('analysis-export-status')).toContainText('design for ML model.json')
  const design = JSON.parse(readFileSync(join(out, 'Report quad design for ML model.json'), 'utf8')) as { format: string; rotors: unknown[]; parts: { kind: string }[]; propeller: { diameter_in: number } }
  expect(design).toMatchObject({ format: 'drone-aero-design', version: 1, propeller: { diameter_in: 13 } })
  expect(design.rotors).toHaveLength(4)
  expect(design.parts.filter((p) => p.kind === 'frame-arm')).toHaveLength(4)

  // The reports are the Analysis tab of Engineering Analysis; the engineering view stays as it was.
  await expect(page.getByTestId('analysis-view-engineering')).toHaveAttribute('data-state', 'active')
  await page.getByTestId('analysis-view-reports').click()
  await expect(page.getByTestId('reports-page')).toBeVisible()
  await expect(page.getByTestId('analysis-aero')).toBeHidden()
  await page.getByTestId('aero-run').click()
  await expect(page.getByTestId('aero-verdict')).toBeVisible({ timeout: 120_000 })
  await expect(page.getByTestId('aero-measure')).toHaveCount(4)
  await expect(page.getByTestId('aero-accuracy')).toBeVisible()
  await expect(page.getByTestId('aero-accuracy-drag')).toContainText('%')
  await expect(page.getByTestId('aero-accuracy-familiar')).toHaveText('familiar')
  await page.screenshot({ path: join(out, 'aerodynamics.png'), fullPage: true })
  await page.getByTestId('reports-save-pdf').click()
  await expect(page.getByRole('status').filter({ hasText: '.pdf' })).toBeVisible()
  expect(statSync(join(out, 'Report quad Aerodynamics report.pdf')).size).toBeGreaterThan(10_000)

  await page.getByTestId('reports-tab-vibration').click()
  await expect(page.getByTestId('vib-campbell')).toBeVisible()
  await expect(page.getByTestId('vib-modes').locator('tbody tr')).toHaveCount(12)
  await page.screenshot({ path: join(out, 'vibration.png'), fullPage: true })
  await page.getByTestId('reports-save-pdf').click()
  await expect(page.getByRole('status').filter({ hasText: 'Vibration and Modal Analysis report.pdf' })).toBeVisible()
  expect(statSync(join(out, 'Report quad Vibration and Modal Analysis report.pdf')).size).toBeGreaterThan(10_000)
  // Back to the engineering view: unchanged, and old /reports links land on the Analysis tab.
  await page.getByTestId('analysis-view-engineering').click()
  await expect(page.getByTestId('analysis-aero-ready')).toBeVisible()
  await page.evaluate((p) => { location.hash = `#/reports/${p}?tab=vibration` }, id)
  await expect(page.getByTestId('vib-campbell')).toBeVisible()
  await expect(page.getByTestId('analysis-view-reports')).toHaveAttribute('data-state', 'active')
  expect(errors).toEqual([])
})
