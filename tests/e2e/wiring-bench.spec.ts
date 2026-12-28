import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp, trackErrors } from './helpers'

let userData: string
const running: ElectronApplication[] = []
test.setTimeout(120_000)
test.beforeEach(() => { userData = mkdtempSync(join(tmpdir(), 'blazeuav-bench-')) })
test.afterEach(async () => {
  await Promise.all(running.splice(0).map((a) => a.close().catch(() => {})))
  rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

const bench = (page: Page) => page.getByTestId('wiring-bench')
async function pin(page: Page, part: string, id: string) {
  // The camera frames the view after the models load.
  let at: { x: number; y: number } | null = null
  await expect.poll(async () => {
    at = await page.evaluate(([part, id]) => (window as unknown as { __blazeTest: { benchPin?: (part: string, id: string) => { x: number; y: number } | null } }).__blazeTest.benchPin?.(part!, id!) ?? null, [part, id])
    return at
  }).not.toBeNull()
  await page.mouse.move(at!.x, at!.y)
  return at!
}
const shot = (page: Page, name: string) => page.screenshot({ path: join(__dirname, `../../test-results/${name}.png`) })

test('the first example is wired as in real life, takes a microcontroller, and exports its sketch', async () => {
  const { app, page } = await launchApp(userData)
  running.push(app)
  const errors = trackErrors(page)
  await page.evaluate(() => { localStorage.removeItem('electrical.view') })
  await page.getByTestId('new-project').click()

  await page.getByLabel('Name').fill('Bench quad')
  await page.getByTestId('project-preset').selectOption('endurance-quad-15')
  await page.getByRole('button', { name: 'Create project' }).click()
  await expect(page).toHaveURL(/#\/workshop\//)
  await page.getByTestId('nav-/electrical').click()
  await expect(bench(page)).toHaveAttribute('data-parts', '14')
  const notice = page.getByTestId('power-module-notice')
  await expect(notice).toContainText('60 A combined, above the 30 A continuous limit')
  await expect(notice).toContainText('Reduce the motor load')
  await expect(page.getByTestId('electrical-checks').locator('[data-rule=power-module-current]')).toHaveText(await notice.innerText())
  for (const name of ['holybro-pixhawk-6c', 'holybro-pm02-v3', 'tmotor-mn3110-kv470']) {
    await expect.poll(() => page.evaluate((id) => {
      const hooks = (window as unknown as { __blazeTest?: { benchModel?: (name: string) => boolean } }).__blazeTest
      return hooks?.benchModel?.(id)
    }, name)).toBe(true)
  }
  await shot(page, 'bench-all')
  await page.getByRole('link', { name: 'Workshop', exact: true }).first().click()
  await expect(page.getByTestId('viewport-3d')).toBeVisible()
  await page.getByText('Flight controller 1', { exact: true }).click()
  await page.keyboard.press('f')
  await page.waitForTimeout(2500)
  await shot(page, 'workshop-wires')
  await page.getByTestId('nav-/electrical').click()
  await expect(bench(page)).toBeVisible()

  await page.getByTestId('join-contacts').getByRole('button', { name: 'Join two contacts' }).click()
  const form = page.getByTestId('join-contacts')
  await form.getByLabel('From part').selectOption({ label: 'ESC 1' })
  await form.getByLabel('From contact').selectOption('PWM')
  await expect(form).toContainText("Check the maker's manual before wiring")
  await form.getByLabel('From part').selectOption('')

  // An Arduino joins by single wires, drawn by clicking its contacts.
  await page.getByTestId('bench-boards').getByRole('button', { name: 'Add' }).click()
  await expect(bench(page)).toHaveAttribute('data-parts', '15')
  await expect(page.getByTestId('board-software')).toContainText('PX4Not supported')
  await page.waitForTimeout(1500)
  await shot(page, 'bench-uno')
  await page.getByLabel('Microcontroller', { exact: true }).selectOption('esp32-devkitc-v4')
  await page.getByTestId('bench-boards').getByRole('button', { name: 'Add' }).click()
  await expect(bench(page)).toHaveAttribute('data-parts', '16')
  await page.waitForTimeout(1000)
  await shot(page, 'bench-esp32')
  await page.getByRole('button', { name: 'Show everything' }).click()

  // Dragging a part moves it with its wires; a click selects it and zooms in on its contacts.
  const before = await pin(page, 'Motor 1', '')
  await page.mouse.down()
  await page.mouse.move(before.x + 60, before.y + 20, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await pin(page, 'Motor 1', '')).x - before.x).toBeGreaterThan(40)
  await page.keyboard.press('Control+z')
  await expect.poll(async () => Math.abs((await pin(page, 'Motor 1', '')).x - before.x)).toBeLessThan(2)
  const fc = await pin(page, 'Flight controller 1', '')
  await page.mouse.click(fc.x, fc.y)
  await expect(page.getByTestId('board-software')).toContainText('ArduPilotSupported')
  await pin(page, 'Flight controller 1', 'GPS1_SCL')
  await expect(page.getByTestId('bench-readout')).toContainText('GPS1 SCL · Input or output · 3.3 V')
  await page.waitForTimeout(400)
  await shot(page, 'bench-pixhawk')
  await page.getByRole('button', { name: 'Show everything' }).click()
  let at = await pin(page, 'Arduino UNO R3 1', 'GND_1')
  await expect(page.getByTestId('bench-readout')).toContainText('Arduino UNO R3 1')
  await page.mouse.click(at.x, at.y)
  await expect(bench(page)).toHaveAttribute('data-joining', 'true')
  await page.keyboard.press('Escape')
  await expect(bench(page)).toHaveAttribute('data-joining', 'false')
  await page.mouse.click(at.x, at.y)
  at = await pin(page, 'ESP32-DevKitC V4 1', 'GND_1')
  await page.mouse.click(at.x, at.y)
  await expect(page.getByTestId('pin-wire-row')).toHaveCount(1)

  // 5 V into a 3.3 V pin is allowed on the bench, with a clear warning.
  await form.getByLabel('From part').selectOption({ label: 'Arduino UNO R3 1' })
  await form.getByLabel('From contact').selectOption('D7')
  await form.getByLabel('To part').selectOption({ label: 'ESP32-DevKitC V4 1' })
  await form.getByLabel('To contact').selectOption('GPIO25')
  await expect(form).toContainText('takes 3.3 V at most')
  await form.getByRole('button', { name: 'Connect' }).click()
  await expect(page.getByTestId('join-note')).toContainText('5 V')
  await expect(page.locator('[data-testid=finding][data-rule=pin-voltage]')).toHaveCount(1)
  await page.waitForTimeout(500)
  await shot(page, 'bench-wires')

  // The sketch gets the wired pins, keeps the user's code, and exports ready for the Arduino IDE.
  const esp = await pin(page, 'ESP32-DevKitC V4 1', '')
  await page.mouse.click(esp.x, esp.y)
  await page.waitForTimeout(400)
  await shot(page, 'bench-esp32-wired')
  await page.getByTestId('bench-part').getByRole('button', { name: 'Arduino sketch' }).click()
  const code = page.getByLabel('Sketch', { exact: true })
  await expect(code).toHaveValue(/const int ARDUINO_UNO_R3_1_\w+ = 25;/)
  await code.fill(`${await code.inputValue()}// mine\n`)
  await shot(page, 'bench-sketch')
  const target = join(userData, 'My sketch.ino')
  await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: path }) }, target)
  await page.getByRole('button', { name: 'Export .ino' }).click()
  await expect(page.getByTestId('sketch-editor')).toContainText('Exported to')
  expect(readFileSync(join(userData, 'My_sketch', 'My_sketch.ino'), 'utf8')).toContain('// mine')
  writeFileSync(join(userData, 'other.ino'), 'void setup() {}\nvoid loop() {}\n')
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] }) }, join(userData, 'other.ino'))
  await page.getByRole('button', { name: 'Open .ino' }).click()
  await page.getByRole('button', { name: 'Replace sketch' }).click()
  await expect(code).toHaveValue('void setup() {}\nvoid loop() {}\n')
  await page.getByRole('button', { name: 'Close the sketch' }).click()

  // Everything survives leaving the page, and undo takes it back.
  await page.getByTestId('nav-/').click()
  await page.getByTestId('nav-/electrical').click()
  await expect(bench(page)).toHaveAttribute('data-parts', '16')
  await expect(page.getByTestId('pin-wire-row')).toHaveCount(2)
  expect(errors).toEqual([])
})

test('the flight setup offers a real board only the stacks it can run, and says why', async () => {
  const { app, page } = await launchApp(userData)
  running.push(app)
  await page.getByTestId('new-project').click()
  await page.getByLabel('Name').fill('Stack quad')
  await page.getByTestId('project-preset').selectOption('endurance-quad-15')
  await page.getByRole('button', { name: 'Create project' }).click()
  await expect(page).toHaveURL(/#\/workshop\//)
  await page.getByTestId('nav-/flight').click()
  await page.getByRole('switch', { name: 'Use an autopilot' }).check()
  const stacks = page.getByTestId('autopilot-stack').locator('option')
  await expect(stacks).toHaveCount(6) // SITL runs on this computer, whatever the drone carries.
  await page.getByRole('button', { name: 'HITL', exact: true }).click()
  await expect(stacks).toHaveText(['PX4', 'ArduCopter', 'Custom firmware'])
  await page.getByRole('button', { name: /^Not for the Holybro Pixhawk 6C/ }).click()
  const why = page.getByTestId('autopilot-refused')
  await expect(why.locator('li')).toHaveCount(3)
  await expect(why).toContainText('Betaflight')
  await expect(why.getByRole('link', { name: 'Source' })).toHaveCount(2)
  await shot(page, 'setup-stacks')
})
