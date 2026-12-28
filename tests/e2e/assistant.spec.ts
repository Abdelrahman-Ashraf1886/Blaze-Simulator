import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp, trackErrors } from './helpers'

let userData: string
let app: ElectronApplication | undefined
let ollama: Server | undefined
test.beforeEach(() => { userData = mkdtempSync(join(tmpdir(), 'blazeuav-assistant-')) })
test.afterEach(async () => {
  await app?.close().catch(() => {})
  await new Promise<void>((done) => (ollama ? ollama.close(() => done()) : done()))
  ollama = undefined
  rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

async function surveyQuad(page: Page) {
  await page.getByTestId('new-project').click()
  await page.getByLabel('Name').fill('Survey')
  await page.getByTestId('project-preset').selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Create project' }).click()
  await expect(page).toHaveURL(/#\/workshop\//)
}
const ask = async (page: Page, text: string) => {
  const answers = page.getByTestId('assistant-answer')
  const before = await answers.count()
  await page.getByTestId('assistant-input').fill(text)
  await page.getByTestId('assistant-input').press('Enter')
  await expect(answers).toHaveCount(before + 1)
  return answers.last()
}

test('finds a wrong battery, suggests parts and shows it in the workshop', async () => {
  test.setTimeout(240_000)
  const launched = await launchApp(userData)
  app = launched.app
  const { page } = launched
  const errors = trackErrors(page)
  await surveyQuad(page)
  await page.getByTestId('assistant-toggle').click()
  await expect(await ask(page, 'What is wrong with my drone?')).toContainText('above the 30 A continuous limit')

  // An edit in the open workshop is seen at once, before it is saved.
  const battery = await page.evaluate(async () => {
    const { api } = window as unknown as { api: { components: { list(): Promise<{ data: { id: string; name: string }[] }> }; projects: { list(): Promise<{ data: { id: string }[] }> }; assembly: { load(id: string): Promise<{ data: { revision: number; parts: { kind: string; componentId?: string | null }[] } }>; save(i: unknown): Promise<{ ok: boolean }> } } }
    const id = (await api.projects.list()).data[0]!.id
    const part = (await api.components.list()).data.find((c) => c.name === 'Tattu 10000mAh 12S 30C')!
    const { revision, updatedAt, ...doc } = (await api.assembly.load(id)).data as { revision: number; updatedAt: string; parts: { kind: string; componentId?: string | null }[] }
    void updatedAt
    return api.assembly.save({ ...doc, projectId: id, baseRevision: revision, parts: doc.parts.map((p) => (p.kind === 'battery' ? { ...p, componentId: part.id } : p)) })
  })
  expect(battery.ok).toBe(true)
  await page.reload()
  await expect(page.getByTestId('assistant')).toBeVisible()
  const wrong = await ask(page, 'What is wrong with my drone?')
  await expect(wrong).toContainText('12S')
  await expect(wrong).toContainText('Cause:')
  await expect(wrong).toContainText('Fix:')
  await page.screenshot({ path: test.info().outputPath('problem.png') })
  await wrong.getByRole('button', { name: 'Show in Workshop' }).first().click()
  await expect(page.getByTestId('part-component')).toBeVisible()

  const fix = await ask(page, 'Which parts would fix it?')
  await expect(fix).toContainText('5200mAh 4S')
  await page.screenshot({ path: test.info().outputPath('fix.png') })
  await expect(await ask(page, 'write me a poem about drones')).toContainText('only help with drones')
  await page.screenshot({ path: test.info().outputPath('refusal.png') })
  await page.getByTestId('assistant-input').press('Escape')
  await expect(page.getByTestId('assistant')).toBeHidden()

  await page.getByTestId('nav-/settings').click()
  await expect(page.getByTestId('mcp-config')).toContainText('blaze-mcp.mjs')
  await page.getByTestId('mcp-config').scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('settings.png') })
  expect(errors).toEqual([])
})

test('chats with a local model that uses the tools', async () => {
  test.setTimeout(240_000)
  const requests: { messages: { role: string; content: string }[]; tools?: unknown[] }[] = []
  ollama = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d)).on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'test:1b' }] }))
      const r = JSON.parse(body) as (typeof requests)[number]
      requests.push(r)
      res.end(JSON.stringify({ message: r.messages.at(-1)!.role === 'tool' ? { role: 'assistant', content: 'It hovers for about 35 minutes.' } : { role: 'assistant', content: '', tool_calls: [{ function: { name: 'check_build', arguments: {} } }] } }))
    })
  })
  const free = await new Promise<boolean>((done) => ollama!.once('error', () => done(false)).listen(11434, '127.0.0.1', () => done(true)))
  test.skip(!free, 'A real Ollama uses the port')
  const launched = await launchApp(userData)
  app = launched.app
  const { page } = launched
  await surveyQuad(page)
  await page.getByTestId('assistant-toggle').click()
  await page.getByTestId('assistant-model').selectOption('test:1b')
  await expect(await ask(page, 'كم دقيقة تطير الدرون؟')).toContainText('about 35 minutes')
  expect(requests).toHaveLength(2)
  expect(requests[1]!.messages.at(-1)!.content).toContain('Thrust-to-weight')
  // Off-topic questions never reach the model.
  await expect(await ask(page, 'who is the current president')).toContainText('only help with drones')
  expect(requests).toHaveLength(2)
})
