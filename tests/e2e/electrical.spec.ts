import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, createProject, launchApp, trackErrors } from './helpers'

let userData: string
const running: ElectronApplication[] = []
async function launch() {
  const r = await launchApp(userData)
  running.push(r.app)
  return r
}
test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'blazeuav-electrical-'))
})
test.afterEach(async () => {
  await Promise.all(running.splice(0).map((a) => a.close().catch(() => {})))
  rmSync(userData, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 300,
  })
})

/**
 * Builds a hex through the app's own API (the workshop flows are covered elsewhere):
 * Tattu 4S, PM02 V3, Pixhawk 6C, six Tekko32 45A ESCs, six MN3110 KV700 on the motor
 * mounts, an M10 GPS and a SiK radio, all linked to built-in components.
 */
async function buildHex(page: Page, projectName: string) {
  await page.evaluate(async (name) => {
    type R<T> = { ok: true; data: T } | { ok: false; error: { message: string } }
    const api = (
      window as unknown as {
        api: Record<string, Record<string, (...a: unknown[]) => Promise<R<unknown>>>>
      }
    ).api
    const unwrap = async <T>(p: Promise<R<unknown>>) => {
      const r = await p
      if (!r.ok) throw new Error(r.error.message)
      return r.data as T
    }
    const projects = await unwrap<{ id: string; name: string }[]>(api.projects!.list!())
    const project = projects.find((p) => p.name === name)!
    const library = await unwrap<{ id: string; name: string }[]>(api.components!.list!())
    const c = (n: string) => library.find((x) => x.name === n)!.id
    const asm = await unwrap<{
      revision: number
      frame: unknown
      motors: unknown
    }>(api.assembly!.load!(project.id))
    // Each part where it would sit on a real build, none inside another: the battery under
    // the plate, the flight controller on it, the motors on their mounts, and the free parts
    // in two rows beside the flight controller. The library sizes them (the GPS is 51 mm wide,
    // the radio 28 mm), so the second row is spaced for those. The plates are 4 mm up and
    // 2 mm thick, so the top of the frame is at 6 mm and each part rests on it by its height.
    const part = (name: string, kind: string, componentId: string, mountId: string | null = null, position = [0, 0, 0.01]) => ({
      id: crypto.randomUUID(),
      name,
      kind,
      shape: { type: 'box', size: [0.03, 0.03, 0.02] },
      parentId: null,
      mountId,
      position,
      rotation: [0, 0, 0, 1],
      mass: null,
      componentId,
    })
    const rest = (x: number, y: number, height: number) => [x, y, 0.0063 + height / 2]
    const parts = [
      part('Battery 1', 'battery', c('Tattu G-Tech 5200mAh 4S 35C'), 'plate-bottom'),
      part('Power module', 'payload', c('PM02 V3'), null, rest(-0.07, 0.06, 0.01)),
      part('Flight controller 1', 'flight-controller', c('Pixhawk 6C'), 'plate-top'),
      ...Array.from({ length: 6 }, (_, i) => part(`ESC ${i + 1}`, 'esc', c('Tekko32 F4 45A ESC (AM32)'), null, rest(i < 4 ? -0.035 + i * 0.035 : -0.07 + (i - 4) * 0.03, i < 4 ? 0.06 : -0.06, 0.0045))),
      ...Array.from({ length: 6 }, (_, i) => part(`Motor ${i + 1}`, 'motor', c('MN3110 KV700'), `motor-${i + 1}`)),
      part('GPS', 'payload', c('M10 GPS'), null, rest(0, -0.06, 0.01849)),
      part('Radio', 'payload', c('SiK Telemetry Radio V3 100mW'), null, rest(0.055, -0.06, 0.0107)),
    ]
    await unwrap(
      api.assembly!.save!({
        projectId: project.id,
        baseRevision: asm.revision,
        frame: asm.frame,
        motors: asm.motors,
        parts,
      }),
    )
  }, projectName)
}

const wireRows = (page: Page) => page.getByTestId('wire-row')
const checks = (page: Page) => page.getByTestId('electrical-checks')

test('auto-wire a hex, then move the GPS onto the telemetry port: a port conflict; undo restores; wiring persists', async () => {
  const first = await launch()
  const errors = trackErrors(first.page)
  let page = first.page
  await createProject(page, 'Wired hex', 'Hex X')
  await buildHex(page, 'Wired hex')

  await page.getByTestId('nav-/electrical').click()
  await expect(page.getByTestId('schematic-node')).toHaveCount(17)
  await expect(page.getByTestId('schematic-node').filter({ hasText: 'Flight controller 1' })).toContainText('Telem1')
  await expect(wireRows(page)).toHaveCount(0)

  await page.getByTestId('auto-wire').click()
  // 1 battery→PM, 6 PM→ESC, 6 ESC→motor, 6 PWM→ESC, PM sense, GPS, radio.
  await expect(wireRows(page)).toHaveCount(22)
  await expect(page.getByTestId('autowire-notes')).toHaveCount(0)
  const powerCheck = checks(page).locator('[data-testid=finding][data-rule=power-module-current]')
  await expect(powerCheck).toHaveAttribute('data-severity', 'warning')
  await expect(powerCheck).toContainText('126 A combined, above the 30 A continuous limit')
  await expect(wireRows(page).filter({ hasText: 'ESC 3 · Motor → Motor 3 · Phases' })).toHaveCount(1)
  await expect(
    wireRows(page).filter({
      hasText: 'Flight controller 1 · PWM 3 → ESC 3 · Signal',
    }),
  ).toHaveCount(1)
  await expect(
    wireRows(page).filter({
      hasText: 'Power module · Sense (analog) → Flight controller 1 · Power1',
    }),
  ).toHaveCount(1)

  // Move the GPS cable from GPS1 to Telem1, where the radio already is.
  await wireRows(page).filter({ hasText: 'GPS · UART → Flight controller 1 · GPS1' }).click()
  await page.getByTestId('wire-to-port').selectOption('Telem1')
  const conflict = checks(page).locator('[data-testid=finding][data-rule=port-conflict]')
  await expect(conflict).toHaveAttribute('data-severity', 'error')
  await expect(conflict).toHaveText('Telem1 on Flight controller 1 has 2 cables (GPS, Radio); it takes one.')
  // Clicking the finding shows the flight controller's ports and what is on each.
  await conflict.click()
  await expect(page.getByTestId('part-ports')).toContainText('Telem1')

  // The workshop sees the same problem.
  await page.getByTestId('schematic').click({ position: { x: 10, y: 10 } })
  await page.keyboard.press('Control+z')
  await expect(conflict).toHaveCount(0)
  await expect(powerCheck).toHaveCount(1)

  // Wire properties are stored with the wire.
  await wireRows(page).filter({ hasText: 'Battery 1 · Power out → Power module · Power in' }).click()
  await page.getByTestId('wire-gauge').fill('12')
  await page.getByTestId('wire-gauge').press('Enter')
  await page.getByTestId('wire-length').fill('150')
  await page.getByTestId('wire-length').press('Enter')
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved')
  expect(errors).toEqual([])
  await first.app.close()

  page = (await launch()).page
  await page.getByTestId('nav-/electrical').click()
  await expect(wireRows(page)).toHaveCount(22)
  await wireRows(page).filter({ hasText: 'Battery 1 · Power out → Power module · Power in' }).click()
  await expect(page.getByTestId('wire-gauge')).toHaveValue('12')
  await expect(page.getByTestId('wire-length')).toHaveValue('150')
})

test('a single wire can be added from the keyboard', async () => {
  const { page } = await launch()
  const errors = trackErrors(page)
  await createProject(page, 'Keyboard wire', 'Hex X')
  await buildHex(page, 'Keyboard wire')
  await page.getByTestId('nav-/electrical').click()
  await expect(wireRows(page)).toHaveCount(0)

  const connect = page.getByTestId('add-wire-connect')
  await expect(connect).toHaveAttribute('aria-disabled', 'true')
  await page.getByTestId('add-wire-from').selectOption({ label: 'Battery 1 · Power out (Power)' })
  // Only ports of the same kind on other parts are offered.
  await expect(page.getByTestId('add-wire-to').locator('option', { hasText: 'Telem1' })).toHaveCount(0)
  await page.getByTestId('add-wire-to').selectOption({ label: 'Power module · Power in (Power)' })
  await connect.focus()
  await page.keyboard.press('Enter')

  await expect(wireRows(page)).toHaveCount(1)
  await expect(wireRows(page)).toContainText('Battery 1 · Power out → Power module · Power in')
  await expect(page.getByTestId('add-wire-from')).toHaveValue('')
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved')
  expect(errors).toEqual([])
})

test('a second auto-wire asks before replacing the wiring', async () => {
  const { page } = await launch()
  await createProject(page, 'Rewire quad')
  await buildHex(page, 'Rewire quad')
  await page.getByTestId('nav-/electrical').click()
  await page.getByTestId('auto-wire').click()
  await expect(wireRows(page)).toHaveCount(22)
  // Delete one wire, then auto-wire again: confirm, and the harness is complete again.
  await wireRows(page).first().click()
  await page.getByRole('button', { name: 'Delete wire' }).click()
  await expect(wireRows(page)).toHaveCount(21)
  await expect(checks(page).locator('[data-testid=finding]')).not.toHaveCount(0) // something is now unwired
  await page.getByTestId('auto-wire').click()
  await expect(page.getByRole('dialog')).toContainText('Auto-wire replaces all 21 wires')
  await page.getByRole('button', { name: 'Replace wiring' }).click()
  await expect(wireRows(page)).toHaveCount(22)
})

test('calculations: a hex at maximum current overloads the PM02; cable drops follow gauge and length', async () => {
  const { page } = await launch()
  const errors = trackErrors(page)
  await createProject(page, 'Calc hex', 'Hex X')
  await buildHex(page, 'Calc hex')
  await page.getByTestId('nav-/electrical').click()
  await page.getByTestId('toggle-calculations').click()
  await expect(page.getByTestId('calc-problem')).toContainText('No battery is wired')

  await page.getByTestId('auto-wire').click()
  const calc = page.getByTestId('calculations')
  // 6 × MN3110 at 21 A (stated, 180 s) = 126 A; Tattu states 14.8 V nominal but no internal resistance.
  await expect(page.getByTestId('calc-battery-current')).toHaveText('126.0 A')
  await expect(page.getByTestId('calc-voc')).toHaveText('14.80 V')
  await expect(page.getByTestId('calc-terminal')).toHaveAttribute('data-missing', 'true')
  await expect(page.getByTestId('calc-missing')).toContainText('internal resistance not specified')
  // PM02: 126 A through a 60 A continuous rating.
  const boardRating = page.getByTestId('calc-rating').filter({ hasText: 'Power module · Continuous current' })
  const leadRating = page.getByTestId('calc-rating').filter({ hasText: 'Power module · Lead and connector continuous current' })
  await expect(boardRating).toHaveAttribute('data-within', 'false')
  await expect(leadRating).toHaveAttribute('data-within', 'false')
  await expect(page.getByTestId('calc-rating').filter({ hasText: 'Battery 1' })).toHaveAttribute('data-within', 'true')
  await expect(page.getByTestId('calc-cable')).toHaveCount(7)

  // Battery → PM: 12 AWG, 150 mm → R = 1.5632 mΩ; 126 A → ΔV = 197.0 mV.
  // Selected from the keyboard: the cable name is a button.
  await page.getByTestId('calc-cable').filter({ hasText: 'Battery 1 → Power module' }).getByRole('button').press('Enter')
  await page.getByTestId('wire-gauge').fill('12')
  await page.getByTestId('wire-gauge').press('Enter')
  await page.getByTestId('wire-length').fill('150')
  await page.getByTestId('wire-length').press('Enter')
  const main = page.getByTestId('calc-cable').filter({ hasText: 'Battery 1 → Power module' })
  await expect(main.getByTestId('calc-cable-drop')).toHaveText('197.0 mV')
  // At 60 °C: × (1 + 0.00393 × 40) = 1.1572 → 227.9 mV.
  await page.getByTestId('load-temp').selectOption('60')
  await expect(main.getByTestId('calc-cable-drop')).toHaveText('227.9 mV')

  // An entered 8 A per motor: 48 A, within the PM02's 60 A.
  await page.getByTestId('load-mode').selectOption('fixed')
  await page.getByTestId('load-current').fill('8')
  await expect(page.getByTestId('calc-battery-current')).toHaveText('48.0 A')
  await expect(boardRating).toHaveAttribute('data-within', 'true')
  await expect(leadRating).toHaveAttribute('data-within', 'false')
  await calc.getByRole('button', { name: 'Help: Calculation method' }).click()
  await expect(page.getByRole('dialog', { name: 'Calculation method' }).getByTestId('calc-method')).toContainText('IEC 60028')
  expect(errors).toEqual([])
})

test('moving one schematic box leaves the others where they are', async () => {
  test.setTimeout(90_000)
  const { app, page } = await launchApp(userData)
  running.push(app)
  await buildQuad(page, 'Compact quad', { environment: false })
  await page.getByTestId('nav-/electrical').click()
  await expect(page.getByTestId('schematic-node')).toHaveCount(5)
  const places = () => page.locator('.react-flow__node').evaluateAll((nodes) =>
    Object.fromEntries(nodes.map((n) => [n.querySelector('[data-name]')!.getAttribute('data-name'), (n as HTMLElement).style.transform])))
  const before = await places()
  const box = (await page.locator('[data-testid="schematic-node"][data-name="Battery 1"]').boundingBox())!
  await page.mouse.move(box.x + 30, box.y + 10)
  await page.mouse.down()
  await page.mouse.move(box.x + 60, box.y + 120, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await places())['Battery 1']).not.toBe(before['Battery 1'])
  const after = await places()
  expect({ ...after, 'Battery 1': before['Battery 1'] }).toEqual(before)
})
