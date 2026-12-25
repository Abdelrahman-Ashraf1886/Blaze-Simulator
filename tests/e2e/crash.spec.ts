/* eslint-disable @typescript-eslint/no-unused-vars -- rest destructuring drops the fields a request does not resend */
import { expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesktopApiWithRecordings } from '../../electron/ipc/contract'
import { launchApp, openFlight, openFlightDebug } from './helpers'

test('the survey preset hits an obstacle at 5 m/s and reports propeller damage', async () => {
  test.setTimeout(180_000)
  const userData = mkdtempSync(join(tmpdir(), 'blazeuav-crash-'))
  let app: ElectronApplication | undefined
  try {
    const launched = await launchApp(userData)
    app = launched.app
    const { page } = launched
    const project = 'Survey crash'
    await page.getByTestId('new-project').click()
    await page.getByTestId('project-preset').selectOption('survey-quad-13')
    await page.getByLabel('Name').fill(project)
    await page.getByRole('button', { name: 'Create project' }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(page).toHaveURL(/#\/workshop\//)
    await page.getByTestId('nav-/').click()
    await expect(page.getByTestId('recent-projects').getByRole('link', { name: project, exact: true })).toBeVisible()
    const projectId = await page.evaluate(async (name) => {
      const api = (window as unknown as { api: DesktopApiWithRecordings }).api
      const projects = await api.projects.list()
      if (!projects.ok) throw new Error(projects.error.message)
      const id = projects.data.find((entry) => entry.name === name)!.id
      const assembly = await api.assembly.load(id)
      if (!assembly.ok) throw new Error(assembly.error.message)
      const { revision, updatedAt, ...doc } = assembly.data
      const ground = doc.environment!.ground
      const saved = await api.assembly.save({
        ...doc, baseRevision: revision,
        environment: {
          ground,
          // Four seconds of travel at the I1 target speed gives the quad room to accelerate.
          obstacles: [{ id: 'crash-wall', name: 'Crash wall', type: 'box', center: [20, 0, 2], size: [1, 8, 4], yaw: 0, ...ground }],
        },
      })
      if (!saved.ok) throw new Error(saved.error.message)
      const tuning = await api.tuning.set({ id, overrides: { MPC_VEL_MANUAL: 5 } })
      if (!tuning.ok) throw new Error(tuning.error.message)
      return id
    }, project)

    await openFlight(page, project)
    await page.getByRole('tab', { name: 'Setup', exact: true }).click()
    await expect(page.getByRole('switch', { name: 'Damage' })).toBeChecked()
    // On Windows the flight page defaults to the forest twin world, which replaces the project's obstacles.
    await page.locator('#flight-world').selectOption('')
    await page.getByTestId('flight-mode').selectOption('position')
    await page.getByRole('tab', { name: 'Recording', exact: true }).click()
    await page.getByRole('checkbox', { name: 'Record runs' }).check()
    await openFlightDebug(page)
    await page.getByTestId('flight-start').click()
    // A 2 m takeoff puts the propeller discs halfway up the 4 m obstacle.
    await page.getByTestId('flight-takeoff-altitude').fill('2')
    await page.getByRole('button', { name: 'Takeoff', exact: true }).click()
    await expect(page.getByTestId('flight-auto-status')).toContainText(/Hold.*Finished/, { timeout: 30_000 })
    await page.getByRole('button', { name: 'Manual', exact: true }).click()
    await page.getByLabel(/Keyboard sticks/).focus()
    await page.keyboard.down('ArrowUp')
    try {
      await expect(page.getByTestId('flight-damage-notes')).toContainText(/chipped a blade|lost a blade|destroyed/, { timeout: 60_000 })
    } finally {
      await page.keyboard.up('ArrowUp')
    }
    await page.getByTestId('flight-stop').click()

    const getRecordingId = () => page.evaluate(async (id) => {
      const api = (window as unknown as { api: DesktopApiWithRecordings }).api
      const runs = await api.runs.listRecent(10)
      if (!runs.ok) throw new Error(runs.error.message)
      return runs.data.find((run) => run.projectId === id && run.status === 'completed')?.id
    }, projectId)
    await expect.poll(getRecordingId).toBeDefined()
    const recordingId = (await getRecordingId())!
    const evidence = await page.evaluate(async (id) => {
      const api = (window as unknown as { api: DesktopApiWithRecordings }).api
      const summary = await api.recording.summary(id)
      const requests = await api.recording.readRequests(id)
      const damage = await api.recording.readDamage(id)
      if (!summary.ok || !summary.data.header || !requests.ok || !damage.ok) throw new Error('Crash recording could not be read')
      const { id: _loadId, type: _loadType, ...load } = JSON.parse(summary.data.header.vehicleLoad)
      const { id: _startId, type: _startType, ...start } = JSON.parse(summary.data.header.startRequest)
      const propellerIds = new Set<string>(start.damage.propellers.map(({ partId }: { partId: string }) => partId))
      const propellerHit = damage.data.damage.some(({ partId, with: surface }) => propellerIds.has(partId) && surface === 'obstacle:crash-wall')

      // Replay the recorded inputs to inspect the contact payload returned by the live-step IPC.
      const started = await api.engine.flightStart({ ...load, ...start })
      if (!started.ok) throw new Error(started.error.message)
      try {
        for (const line of requests.data.lines) {
          const { id: _stepId, type: _stepType, sessionId: _recordedSession, ...step } = JSON.parse(line)
          const result = await api.engine.flightStep(step)
          if (!result.ok) throw new Error(result.error.message)
          const contact = result.data.contacts.find((entry) => entry.with === 'obstacle:crash-wall' && entry.impulseNs > 0)
          if (contact) return { contact, propellerHit }
        }
        return { contact: null, propellerHit }
      } finally {
        await api.engine.flightEnd()
      }
    }, recordingId)

    expect(evidence.propellerHit).toBe(true)
    expect(evidence.contact).toMatchObject({
      normalSpeedMps: expect.any(Number), tangentialSpeedMps: expect.any(Number), impulseNs: expect.any(Number),
      energyLostJ: expect.any(Number), pointM: [expect.any(Number), expect.any(Number), expect.any(Number)],
      normalWorld: [expect.any(Number), expect.any(Number), expect.any(Number)],
    })
    expect(evidence.contact?.normalSpeedMps).toBeCloseTo(5, 0)
    await page.evaluate((id) => { location.hash = `#/telemetry/report/${id}` }, recordingId)
    await expect(page.getByTestId('report-collisions-damage')).toBeVisible()
    await expect(page.getByTestId('report-damage-events')).toBeVisible()
  } finally {
    await app?.close()
    rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
})
