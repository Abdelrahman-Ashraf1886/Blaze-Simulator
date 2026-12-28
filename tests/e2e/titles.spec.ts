import { expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, launchApp } from './helpers'

test('the window title names the page and project', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'blazeuav-titles-'))
  const { app, page } = await launchApp(userData)
  try {
    await expect(page).toHaveTitle('Dashboard · Vinci')
    await expect(page.locator('#sidebar').getByRole('img', { name: 'Vinci' })).toBeVisible()
    expect(await app.evaluate(({ app }) => app.name)).toBe('Vinci')
    await buildQuad(page, 'Title quad', { environment: false })
    const id = await page.evaluate(async () => {
      const api = (window as unknown as { api: { projects: { list(): Promise<{ data: Array<{ id: string; name: string }> }> } } }).api
      return (await api.projects.list()).data.find((p) => p.name === 'Title quad')!.id
    })
    const titles: Array<[string, string]> = [
      [`#/workshop/${id}`, 'Title quad · Drone Workshop · Vinci'],
      [`#/electrical/${id}`, 'Title quad · Electrical Designer · Vinci'],
      [`#/flight/${id}`, 'Title quad · Flight Simulator · Vinci'],
      [`#/tuning/${id}`, 'Title quad · Tuning · Vinci'],
      ['#/settings', 'Settings · Vinci'],
    ]
    for (const [hash, title] of titles) {
      await page.evaluate((h) => (location.hash = h), hash)
      await expect(page).toHaveTitle(title)
    }
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
})
