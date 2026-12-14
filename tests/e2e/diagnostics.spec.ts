import { expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AssemblyDocument, DesktopApi } from '../../electron/ipc/contract'
import { createProject, launchApp } from './helpers'

test('logs renderer and main errors and offers to reload a lost renderer', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'blaze-e2e-crashes-'))
  const logPath = join(userData, 'logs', 'main.log')
  const readLog = () => readFile(logPath, 'utf8').catch(() => '')
  let running: ElectronApplication | undefined
  try {
    const { app, page } = await launchApp(userData)
    running = app
    await app.evaluate(({ dialog }, path) => {
      dialog.showErrorBox = (_title, detail) => console.log('Observed crash dialog', detail.includes(path))
      dialog.showMessageBox = async () => {
        console.log('Observed renderer reload dialog')
        return { response: 0, checkboxChecked: false }
      }
      setTimeout(() => { throw new Error('diagnostics-main-exception') }, 0)
    }, logPath)
    await page.evaluate(() => {
      setTimeout(() => { throw new Error('diagnostics-window-error') }, 0)
    })
    await expect.poll(readLog).toContain('diagnostics-window-error')
    await expect.poll(async () => {
      await page.evaluate(() => { void Promise.reject(new Error('diagnostics-window-rejection')) })
      return readLog()
    }).toContain('unhandledrejection: Error: diagnostics-window-rejection')
    await expect.poll(readLog).toContain('uncaughtException: Error: diagnostics-main-exception')
    await expect.poll(readLog).toContain('Observed crash dialog true')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer())
    await expect.poll(readLog).toContain('render-process-gone: crashed')
    await expect.poll(readLog).toContain('Observed renderer reload dialog')
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]!.webContents
      return !contents.isCrashed() && !contents.isLoading()
    })).toBe(true)
  } finally {
    await running?.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('previews diagnostics and saves a local ZIP through the preload API', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'blaze-e2e-diagnostics-'))
  let running: ElectronApplication | undefined
  try {
    const { app, page } = await launchApp(userData)
    running = app
    const path = join(userData, 'diagnostics.zip')
    await app.evaluate(({ dialog, shell }, paths) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.zip })
      shell.openPath = async (target) => target === paths.logs ? '' : 'Unexpected log folder'
    }, { zip: path, logs: join(userData, 'logs') })
    expect(await page.evaluate(() => {
      const api = (window as unknown as { api: DesktopApi }).api
      return api.diagnostics.openLogFolder()
    })).toEqual({ ok: true, data: null })
    const preview = await page.evaluate(() => {
      const api = (window as unknown as { api: DesktopApi }).api
      return api.diagnostics.save({ action: 'preview', includeDatabase: false })
    })
    expect(preview).toEqual({ ok: true, data: { entries: [
      { name: 'logs/main.log', description: expect.stringContaining('user file paths') },
      { name: 'system.json', description: expect.any(String) },
      { name: 'recordings.json', description: expect.any(String) },
    ] } })
    const saved = await page.evaluate(() => {
      const api = (window as unknown as { api: DesktopApi }).api
      return api.diagnostics.save({ action: 'save', includeDatabase: false })
    })
    expect(saved).toEqual({ ok: true, data: { path } })
    const zip = await readFile(path)
    expect(zip.readUInt32LE(0)).toBe(0x04034b50)
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50)
  } finally {
    await running?.close()
    await rm(userData, { recursive: true, force: true })
  }
})

test('a page that fails to render leaves the app usable', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'blaze-e2e-page-error-'))
  let running: ElectronApplication | undefined
  try {
    const { app, page } = await launchApp(userData)
    running = app
    const name = 'Page error recovery'
    await createProject(page, name)
    await page.getByTestId('recent-projects').getByRole('link', { name }).click()
    const canvas = page.getByTestId('viewport-3d').locator('canvas')
    await expect(canvas).toBeVisible()

    type AssemblyHook = {
      getState(): { doc: AssemblyDocument }
      setState(state: { doc: Omit<AssemblyDocument, 'parts'> & { parts: AssemblyDocument['parts'] | null } }): void
    }
    type TestWindow = {
      __blazeTest: { assembly: AssemblyHook }
      savedStore: AssemblyHook
      savedDoc: AssemblyDocument
    }
    const breakWorkshop = async () => {
      await expect(page.getByTestId('assembly-status')).toBeVisible()
      await page.evaluate(() => {
        const w = window as unknown as TestWindow
        w.savedStore = w.__blazeTest.assembly
        w.savedDoc = w.savedStore.getState().doc
        w.savedStore.setState({ doc: { ...w.savedDoc, parts: null } })
      })
    }
    await breakWorkshop()
    const failure = page.getByTestId('page-error')
    await expect(failure.getByRole('alert')).toContainText('This page stopped working')
    await expect(page.getByTestId('status-bar')).toBeVisible()
    // React never passes a caught render error to the window handler, so this is the boundary's own report.
    await expect.poll(() => readFile(join(userData, 'logs', 'main.log'), 'utf8').catch(() => '')).toContain('TypeError')
    await page.evaluate(() => {
      const w = window as unknown as TestWindow
      w.savedStore.setState({ doc: w.savedDoc })
    })
    await failure.getByRole('button', { name: 'Retry' }).click()
    await expect(canvas).toBeVisible()

    await breakWorkshop()
    await expect(failure.getByRole('alert')).toBeVisible()
    await page.getByTestId('nav-/components').click()
    await expect(page.getByRole('heading', { name: 'Components' })).toBeVisible()
    await expect(failure).toHaveCount(0)
  } finally {
    await running?.close()
    await rm(userData, { recursive: true, force: true })
  }
})
