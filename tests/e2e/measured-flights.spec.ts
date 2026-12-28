import { expect, test, type Locator } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync } from 'node:zlib'
import type { DesktopApi, RecordingHeader } from '../../electron/ipc/contract'
import { recordingFileName } from '../../electron/main/telemetry/format'
import { RecordingWriter } from '../../electron/main/telemetry/writer'
import { parseUlog } from '../../src/domain/ulog'
import { buildQuad, commit, expectNoWindowScroll, launchApp, openFlight, root } from './helpers'

async function seedRun(userData: string, header: RecordingHeader, rows: (number | null)[][]) {
  const filename = recordingFileName(header.runId)
  const elapsedS = rows.length * header.stepLengthS * header.samplePeriodSteps
  const writer = await RecordingWriter.start(join(userData, 'recordings', filename), header,
    { maxPendingBytes: 1024 * 1024, onSettled: () => {} })
  if (!writer) throw new Error('Could not create recording fixture.')
  expect(writer.appendSamples(rows)).toBe(true)
  const saved = await writer.finish({ status: 'completed', reason: 'Finished', elapsedS, finalStateHash: null, engineError: null })
  expect(saved.failure).toBeNull()
  const db = new DatabaseSync(join(userData, 'blaze-uav.db'))
  try {
    db.prepare(`INSERT INTO simulation_runs
      (id, project_id, started_at, duration_s, status, kind, title, file_name, bytes, sample_count, engine_version, incomplete, recording_open)
      VALUES (?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, 0, 0)`)
      .run(header.runId, header.projectId, header.startedAt, elapsedS, header.kind, header.title,
        filename, saved.bytes, saved.sampleCount, header.engineVersion)
  } finally {
    db.close()
  }
}

test('saves versions, compares a measured flight, and checks snapshots', async () => {
  test.setTimeout(180_000)
  const userData = await mkdtemp(join(tmpdir(), 'vinci-measured-e2e-'))
  try {
    const bytes = gunzipSync(await readFile(join(root, 'tests/fixtures/ulog/square.ulg.gz')))
    const flight = join(userData, 'square.ulg')
    const snapshot = join(userData, 'flight.vincisnapshot')
    const tampered = join(userData, 'tampered.vincisnapshot')
    await writeFile(flight, bytes)
    const estimate = parseUlog(bytes).log.channels.find(({ name }) => name === 'state.quaternion.w')!
    const start = estimate.samples[0]!.timeS
    const end = estimate.samples.at(-1)!.timeS
    const gap = (start + end) / 2
    const { app, page } = await launchApp(userData)
    try {
      await app.evaluate(({ BrowserWindow, dialog }, paths) => {
        BrowserWindow.getAllWindows()[0]!.setSize(1100, 700)
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.flight] })
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.snapshot })
      }, { flight, snapshot })
      const projectName = 'Square flight'
      await buildQuad(page, projectName, { environment: true })
      const projectId = await openFlight(page, projectName)
      await commit(page, 'flight-altitude', '0')
      await commit(page, 'flight-cutoff-value', '12')
      await page.getByRole('checkbox', { name: 'Record this flight' }).setChecked(true)
      await page.evaluate((id) => { location.hash = `#/scenarios/${id}` }, projectId)
      await page.getByTestId('scenario-run-balanced_hover').click()
      await expect(page.getByTestId('scenario-verdict-balanced_hover')).toHaveAttribute('data-passed', 'true', { timeout: 60_000 })

      const { project, assembly, components } = await page.evaluate(async (id) => {
        const api = (window as unknown as { api: DesktopApi }).api
        const [projects, assembly, components] = await Promise.all([api.projects.list(), api.assembly.load(id), api.components.list()])
        if (!projects.ok || !assembly.ok || !components.ok) throw new Error('Could not load the simulated aircraft.')
        return { project: projects.data.find((item) => item.id === id)!, assembly: assembly.data, components: components.data }
      }, projectId)
      const battery = assembly.parts.find((part) => part.kind === 'battery')!
      const replacement = components.find((part) => part.category === 'battery' && part.id !== battery.componentId)!
      await seedRun(userData, {
        runId: randomUUID(), projectId: project.id, projectName: project.name, startedAt: project.createdAt,
        title: 'Square simulated run', kind: 'scenario', appVersion: 'test-app', engineVersion: 'test-engine',
        protocolVersion: 1, firstSampleStep: 0, samplePeriodSteps: 1, stepLengthS: 0.1,
        channels: [{ name: 'state.quaternion.w', label: 'Attitude W', unit: '1' }], vehicleLoad: '{}',
        startRequest: '{"worldFrame":"enu"}',
      }, Array.from({ length: Math.ceil(end * 10) + 20 }, (_, index) => [Math.abs(index / 10 - gap) < 0.5 ? null : 0.9]))

      async function saveAssembly() {
        const result = await page.evaluate(async ({ projectId, assembly }) => {
          const api = (window as unknown as { api: DesktopApi }).api
          const current = await api.assembly.load(projectId)
          if (!current.ok) throw new Error(current.error.message)
          return api.assembly.save({ frame: assembly.frame, motors: assembly.motors, parts: assembly.parts, projectId, baseRevision: current.data.revision })
        }, { projectId: project.id, assembly })
        expect(result.ok).toBe(true)
      }
      async function saveVersion(name: string, reason: string) {
        await page.getByLabel('Version name').fill(name)
        await page.getByLabel('Reason').fill(reason)
        await page.getByRole('button', { name: 'Save aircraft version' }).click()
        await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
      }
      async function capture(name: string, graph?: Locator) {
        if (graph) {
          await expect(graph).toBeVisible()
          await graph.evaluate((element) => element.scrollIntoView({ block: 'center' }))
          await expect(graph).toBeInViewport({ ratio: 1 })
        }
        await page.screenshot({ path: join(root, 'test-results', `measured-${name}.png`) })
      }

      await page.getByTestId('nav-/telemetry').click()
      await page.getByRole('tab', { name: 'Measured flights' }).click()
      await saveVersion('First version', 'Initial build')
      battery.componentId = replacement.id
      await saveAssembly()
      await saveVersion('Second version', 'Swapped battery')
      await expect(page.getByText('Battery changed', { exact: false })).toBeVisible()
      const secondVersion = page.getByRole('button', { name: 'Second version' }).locator('..')
      await expect(secondVersion.getByText('Fitted parts changed', { exact: false })).toHaveCount(0)
      const code = await secondVersion.getByTestId('aircraft-code').innerText()
      await expectNoWindowScroll(page)
      await capture('versions')

      await page.getByRole('button', { name: 'Import flight log' }).click()
      await expect(page.getByRole('heading', { name: 'square.ulg' })).toBeVisible()
      const channel = page.getByRole('combobox', { name: 'Channel', exact: true })
      await expect(channel).toHaveValue('state.position.z')
      const importedGraph = page.getByRole('img', { name: /^Height.*over flight log time/ })
      await capture('imported-log', importedGraph)

      const run = page.getByRole('combobox', { name: /^Simulated run/ })
      const quantity = page.getByRole('combobox', { name: /^Quantity/ })
      const comparison = page.getByRole('region', { name: 'Compare with a simulated run' })
      const comparedGraph = comparison.getByRole('img', { name: /against the simulated run/ })
      await run.selectOption({ label: 'Balanced hover' })
      await quantity.selectOption('state.position.z')
      for (const metric of ['Bias', 'RMS error', 'Largest error', 'Time compared']) {
        await expect(comparison.locator('dt').filter({ hasText: metric }).locator('xpath=following-sibling::dd')).toHaveText(/-?\d/)
      }
      await capture('comparison', comparedGraph)
      const resize = (size: [number, number]) => app.evaluate(({ BrowserWindow }, [width, height]) => {
        BrowserWindow.getAllWindows()[0]!.setSize(width, height)
      }, size)
      await resize([1600, 1000])
      await capture('comparison-1600x1000', comparedGraph)
      await resize([1100, 700])

      await run.selectOption({ label: 'Square simulated run' })
      await quantity.selectOption('state.quaternion.w')
      await page.getByLabel('Increase offset by 0.1 seconds').click()
      await page.getByRole('button', { name: 'Save offset' }).click()
      await expect(page.getByText('Time offset saved.')).toBeVisible()
      await expect(comparison.getByTestId('excluded-stretch').first()).toBeVisible()
      await capture('comparison-gap', comparedGraph)

      await page.getByRole('button', { name: 'Export snapshot' }).click()
      await expect(page.getByText('Snapshot exported.')).toBeVisible()
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      }, snapshot)
      await page.getByRole('button', { name: 'Open snapshot' }).click()
      await expect(page.getByText('Read-only snapshot')).toBeVisible()
      await expect(page.getByTestId('aircraft-code')).toHaveText(code)
      await expect(page.getByRole('button', { name: 'Save aircraft version' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Import flight log' })).toHaveCount(0)
      await expect(page.getByLabel('Time offset (seconds)')).toHaveCount(0)
      await expect(page.getByText(/User-set time offset.*0.1 s/)).toBeVisible()
      await expect(page.getByRole('button', { name: 'Remove log' })).toHaveCount(0)
      await capture('snapshot', importedGraph)

      await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption(project.id)
      await page.getByRole('button', { name: 'Remove log' }).click()
      const removal = page.getByRole('dialog', { name: 'Remove square.ulg?' })
      await expect(removal).toContainText('The original file on your disk is not touched.')
      await removal.getByRole('button', { name: 'Cancel' }).click()
      await expect(page.getByRole('heading', { name: 'square.ulg' })).toBeVisible()
      await page.getByRole('button', { name: 'Remove log' }).click()
      await removal.getByRole('button', { name: 'Remove log' }).click()
      await expect(page.getByText('No flight logs for this version.')).toBeVisible()
      expect(await readFile(flight)).toEqual(bytes)

      const altered = await readFile(snapshot)
      altered[0] = altered[0]! ^ 0xff
      await writeFile(tampered, altered)
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      }, tampered)
      await page.getByRole('button', { name: 'Open snapshot' }).click()
      await expect(page.getByRole('alert').filter({ hasText: 'Could not open the snapshot.' })).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
})
