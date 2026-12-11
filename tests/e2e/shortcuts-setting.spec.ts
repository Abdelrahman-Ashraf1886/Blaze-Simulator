import { expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, launchApp } from './helpers'

test('single-key workshop shortcuts can be turned off in Settings', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'blazeuav-shortcuts-'))
  const { app, page } = await launchApp(userData)
  try {
    await buildQuad(page, 'Keys quad', { environment: false })
    const id = await page.evaluate(async () => {
      const api = (window as unknown as { api: { projects: { list(): Promise<{ data: Array<{ id: string; name: string }> }> } } }).api
      return (await api.projects.list()).data.find((p) => p.name === 'Keys quad')!.id
    })
    const grid = page.getByText(/^Grid (10 mm|off)$/)
    const setShortcuts = async (on: boolean) => {
      await page.evaluate(() => (location.hash = '#/settings'))
      const box = page.getByLabel('Single-key workshop shortcuts')
      await expect(box).toBeChecked({ checked: !on })
      await box.click()
      await expect(box).toBeChecked({ checked: on })
      await page.evaluate((h) => (location.hash = h), `#/workshop/${id}`)
      await expect(grid).toBeVisible()
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    }

    await setShortcuts(false)
    const before = await grid.textContent()
    await page.keyboard.press('g')
    await expect(grid).toHaveText(before!)

    await setShortcuts(true)
    await page.keyboard.press('g')
    await expect(grid).not.toHaveText(before!)
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})
