import { expect, test, type ElectronApplication } from '@playwright/test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesktopApiWithRecordings } from '../../electron/ipc/contract'
import { buildQuad, launchApp, root, trackErrors } from './helpers'

let userData: string
let out: string
const running: ElectronApplication[] = []
test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'blazeuav-dragnotes-'))
  out = process.env.BLAZE_REPORT_SHOTS ?? mkdtempSync(join(tmpdir(), 'blazeuav-dragnotes-out-'))
})
test.afterEach(async () => {
  await Promise.all(running.splice(0).map((a) => a.close().catch(() => {})))
  rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

const analyserReady = existsSync(join(root, 'scripts/aero-analyser', process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'))

test('drag notes pin the ML model’s drag to the parts in the workshop and turn off again', async () => {
  test.skip(!analyserReady, 'Run npm run aero:setup first.')
  test.setTimeout(240_000)
  const { app, page } = await launchApp(userData)
  running.push(app)
  const errors = trackErrors(page)
  await buildQuad(page, 'Drag quad', { environment: true })
  const id = page.url().split('/').pop()!
  await page.evaluate((p) => { location.hash = `#/workshop/${p}` }, id)
  await expect(page.getByTestId('viewport-3d')).toBeVisible()
  await page.getByRole('button', { name: /Drag notes from the ML model/ }).click()
  await expect(page.getByTestId('drag-note').first()).toBeVisible({ timeout: 120_000 })
  await expect(page.getByTestId('drag-notes-status')).toHaveAttribute('data-status', 'ready')
  const notes = page.getByTestId('drag-note')
  expect(await notes.count()).toBeGreaterThanOrEqual(3)
  await expect(page.locator('[data-testid="drag-note"][data-parts*="frame:arm-1"]')).toBeVisible()
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(out, 'workshop-drag-notes.png') })
  await page.getByTestId('viewport-3d').screenshot({ path: join(out, 'workshop-drag-notes-viewport.png') })
  // Opening the arms' note shows the model's recalculated suggestion for them.
  const arms = page.locator('[data-testid="drag-note"][data-parts*="frame:arm-1"]')
  await arms.getByRole('button').click()
  await expect(arms).toHaveAttribute('data-open', 'true')
  await expect(arms.getByTestId('drag-note-suggestion')).toContainText('Model suggests')
  await page.waitForTimeout(300)
  await page.getByTestId('viewport-3d').screenshot({ path: join(out, 'workshop-drag-notes-open.png') })
  await page.getByRole('button', { name: /Drag notes from the ML model/ }).click()
  await expect(page.getByTestId('drag-note')).toHaveCount(0)
  await expect(page.getByTestId('drag-notes-status')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('on the survey preset, the GPS mast is the mast and an antenna is not', async () => {
  test.skip(!analyserReady, 'Run npm run aero:setup first.')
  test.setTimeout(240_000)
  const { app, page } = await launchApp(userData)
  running.push(app)
  const errors = trackErrors(page)
  const project = 'Survey with antenna'
  await page.getByTestId('new-project').click()
  await page.getByTestId('project-preset').selectOption('survey-quad-13')
  await page.getByLabel('Name').fill(project)
  await page.getByRole('button', { name: 'Create project' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page).toHaveURL(/#\/workshop\//)
  const id = page.url().split('/').pop()!
  // A 150 mm antenna on the top plate, beside the mast: a thin custom tube with no GPS on it.
  await page.evaluate(async (pid) => {
    const api = (window as unknown as { api: DesktopApiWithRecordings }).api
    const a = await api.assembly.load(pid)
    if (!a.ok) throw new Error(a.error.message)
    const { revision, updatedAt, ...doc } = a.data
    void updatedAt
    const mast = doc.parts.find((p) => p.name === 'GPS mast')!
    const antenna = { ...mast, id: crypto.randomUUID(), name: 'Antenna', parentId: null, shape: { type: 'cylinder' as const, radius: 0.004, height: 0.15 },
      position: [mast.position[0] + 0.06, mast.position[1] + 0.05, mast.position[2] + 0.025] as [number, number, number], mass: { valueKg: 0.01, source: 'user' as const } }
    const saved = await api.assembly.save({ ...doc, baseRevision: revision, parts: [...doc.parts, antenna] })
    if (!saved.ok) throw new Error(saved.error.message)
  }, id)
  await page.reload()
  await expect(page.getByTestId('viewport-3d')).toBeVisible()
  const toggle = page.getByRole('button', { name: /Drag notes from the ML model/ })
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click()
  await expect(page.getByTestId('drag-notes-status')).toHaveAttribute('data-status', 'ready', { timeout: 120_000 })
  const mast = page.locator('[data-testid="drag-note"]').filter({ hasText: 'GPS mast' })
  const antenna = page.locator('[data-testid="drag-note"]').filter({ hasText: 'Antenna' })
  await expect(mast).toBeVisible()
  await expect(antenna).toBeVisible()
  await expect(mast).toContainText('Try: mount the GPS on the top plate')
  await expect(antenna).not.toContainText('GPS')
  // Tiny parts with nothing to change are folded into one line, and come back on request.
  await expect(page.getByTestId('drag-notes-minor')).toContainText('small parts')
  await expect(page.locator('[data-testid="drag-note"]').filter({ hasText: 'Sensor 1' })).toHaveCount(0)
  await page.waitForTimeout(500)
  await page.getByTestId('viewport-3d').screenshot({ path: join(out, 'survey-antenna-notes.png') })
  await antenna.getByRole('button').click()
  await page.waitForTimeout(300)
  await page.getByTestId('viewport-3d').screenshot({ path: join(out, 'survey-antenna-open.png') })
  await mast.getByRole('button').click()
  await expect(mast.getByTestId('drag-note-suggestion')).toContainText('Model suggests')
  await page.waitForTimeout(300)
  await page.getByTestId('viewport-3d').screenshot({ path: join(out, 'survey-mast-open.png') })
  expect(errors).toEqual([])
})
