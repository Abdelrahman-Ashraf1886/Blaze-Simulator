import { expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, expectNoWindowScroll, launchApp } from './helpers'

test('only panels scroll, never the window', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'blazeuav-layout-'))
  try {
    const { app, page } = await launchApp(userData)
    try {
      await buildQuad(page, 'Layout quad', { environment: false })
      const id = await page.evaluate(async () => {
        const api = (window as unknown as { api: { projects: { list(): Promise<{ data: { id: string; name: string }[] }> } } }).api
        return (await api.projects.list()).data.find((project) => project.name === 'Layout quad')!.id
      })
      for (const size of [{ width: 1440, height: 900 }, { width: 880, height: 560 }]) {
        await page.setViewportSize(size)
        for (const [route, ready] of [['workshop', 'viewport-3d'], ['electrical', 'schematic-node'], ['flight', 'flight-test']] as const) {
          await page.evaluate(({ route, id }) => { location.hash = `#/${route}/${id}` }, { route, id })
          await expect(page.getByTestId(ready).first()).toBeVisible()
          await expectNoWindowScroll(page)
          const expectMainFits = () => expect.poll(() => page.locator('main').evaluate((main) => main.scrollHeight - main.clientHeight)).toBe(0)
          await expectMainFits()
          if (route === 'workshop') {
            const closed = page.getByTestId('project-sections').locator('section > header h2 button[aria-expanded=false]')
            while (await closed.count()) await closed.first().click()
            await expectMainFits()
          }
        }
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(userData, { recursive: true, force: true })
  }
})
