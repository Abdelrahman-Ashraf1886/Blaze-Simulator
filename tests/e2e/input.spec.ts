import { expect, test, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { STANDARD_AXES, STICKS, stickNames } from '../../src/features/input/calibration'
import { launchApp } from './helpers'

async function setPad(page: Page, axes: number[] | null, id = 'Calibration test pad') {
  await page.evaluate(({ axes: values, id }) => {
    const previous = navigator.getGamepads()[0]
    const pad = values === null ? null : {
      id, index: 0, mapping: 'standard', connected: true,
      axes: values, buttons: [{ value: 1, pressed: true }],
    }
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad] })
    const event = pad && !previous
      ? new Event('gamepadconnected')
      : previous && !pad ? new Event('gamepaddisconnected') : null
    if (event) {
      Object.defineProperty(event, 'gamepad', { value: pad ?? previous })
      window.dispatchEvent(event)
    }
  }, { axes, id })
}

test('calibrates a renderer gamepad, persists it, and cancels a sweep on disconnect', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'blaze-input-'))
  const { app, page } = await launchApp(userData)
  try {
    await setPad(page, null)
    await page.getByTestId('nav-/input').click()
    await expect(page.getByText('No input devices detected.')).toBeVisible()
    await expect(page.getByText(/press a button on it/)).toBeVisible()
    await setPad(page, [0, 0, 0, 0])
    const device = page.getByRole('button', { name: /Calibration test pad/ })
    await device.click()
    await page.getByText('Device readings', { exact: true }).click()
    await expect(page.getByText('standard', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Help: Calibration' }).click()
    await expect(page.getByRole('dialog', { name: 'Calibration' })).toContainText('Start a sweep, move to both ends')
    await page.keyboard.press('Escape')
    await expect(page.getByLabel('Buttons', { exact: true }).getByText('1.000', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Save calibration' }).click()
    const forward = page.getByRole('group', { name: 'Forward', exact: true })
    await expect(forward.getByText('Choose an available axis.')).toBeVisible()
    await page.getByRole('button', { name: 'Use standard gamepad preset' }).click()
    await expect(forward.getByLabel('Axis', { exact: true })).toHaveValue(String(STANDARD_AXES.forward))

    const rawAxes = page.getByLabel('Axes', { exact: true })
    for (const stick of stickNames) {
      const group = page.getByRole('group', { name: STICKS[stick], exact: true })
      await group.getByRole('button', { name: 'Start sweep' }).click()
      for (const endpoint of [-1, 1]) {
        const axes = [0, 0, 0, 0]
        axes[STANDARD_AXES[stick]] = endpoint
        await setPad(page, axes)
        await expect(rawAxes.getByText(endpoint.toFixed(3), { exact: true })).toBeVisible()
      }
      await group.getByRole('button', { name: 'Finish sweep' }).click()
      await setPad(page, [0, 0, 0, 0])
      await expect(rawAxes.getByText('0.000', { exact: true })).toHaveCount(4)
      if (stick === 'throttle') {
        await group.getByLabel('Does throttle self-centre?').selectOption('midpoint')
      } else {
        await group.getByRole('button', { name: 'Capture centre' }).click()
      }
    }
    await setPad(page, [1, -1, 1, -1])
    await expect(page.getByText('Live preview 1.000', { exact: true })).toHaveCount(4)
    await forward.getByLabel('Reverse').check()
    await expect(forward.getByText('Live preview -1.000', { exact: true })).toBeVisible()
    await forward.getByLabel('Dead zone (optional)').fill('1')
    await expect(forward.getByText(/Use a dead zone smaller/)).toBeVisible()
    await forward.getByLabel('Dead zone (optional)').fill('0')
    await page.getByRole('button', { name: 'Save calibration' }).click()
    await expect(page.getByText('Calibration saved.')).toBeVisible()

    await forward.getByRole('button', { name: 'Start sweep' }).click()
    await setPad(page, null)
    await expect(page.getByText(/Device disconnected. Unsaved calibration was discarded/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save calibration' })).toHaveCount(0)
    await setPad(page, [0, 0, 0, -1])
    await device.click()
    await page.getByText('Advanced', { exact: true }).click()
    await expect(forward.getByLabel('Reverse')).toBeChecked()
    await expect(forward.getByText('Live preview -1.000', { exact: true })).toBeVisible()
  } finally {
    await app.close()
    rmSync(userData, { recursive: true, force: true })
  }
})

test('guides a DualShock 4, links the controls, and keeps the saved mode after disconnect', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'blaze-input-'))
  const { app, page } = await launchApp(userData)
  const id = 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 05c4)'
  try {
    await setPad(page, null)
    await page.getByTestId('nav-/input').click()
    await setPad(page, [0, 0, 0, 0], id)
    const device = page.getByRole('button', { name: /DualShock 4 · Index/ })
    await device.click()
    const mode = page.getByLabel('PlayStation stick mode')
    await expect(mode).toHaveValue('3')
    const controls = page.getByRole('list', { name: 'Control list' })
    await page.getByRole('button', { name: 'Control: Cross (held)' }).click()
    await expect(controls.getByRole('button', { name: 'Takeoff Cross' })).toHaveAttribute('aria-pressed', 'true')
    const forwardLabel = page.getByRole('button', { name: /Label: Forward \/ Back/ })
    await forwardLabel.focus()
    await page.keyboard.press('Enter')
    await expect(controls.getByRole('button', { name: 'Forward / Back' })).toHaveAttribute('aria-pressed', 'true')
    await expect(forwardLabel).toHaveAccessibleName(/Left stick up/)
    await mode.selectOption('2')
    await expect(forwardLabel).toHaveAccessibleName(/Right stick up/)
    await expect(mode).toHaveAccessibleDescription('Left stick climbs and turns. Right stick moves.')

    const start = page.getByRole('button', { name: 'Start guided setup' })
    await start.click()
    await setPad(page, [0, -1, 0, 0], id)
    await expect(page.getByText('Keep the other axes still.')).toBeVisible()
    await expect(page.getByText('Step 1 of 9.')).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await setPad(page, [0, 0, 0, 0], id)
    const advanced = page.getByText('Advanced', { exact: true })
    const forward = page.getByRole('group', { name: 'Forward', exact: true })
    await advanced.click()
    await forward.getByLabel('Reverse').check()
    await advanced.click()
    await start.click()

    await setPad(page, [0, 0, 0, 1], id)
    await expect(page.getByText('Push it up, the other way.')).toBeVisible()
    await expect(page.getByText('Step 1 of 9.')).toBeVisible()

    const movements = [[3, -1], [3, 1], [2, 1], [2, -1], [1, -1], [1, 1], [0, 1], [0, -1]] as const
    for (const [step, [axis, value]] of movements.entries()) {
      await expect(page.getByText(`Step ${step + 1} of 9.`)).toBeVisible()
      const axes = [0, 0, 0, 0]
      axes[axis] = value
      await setPad(page, axes, id)
      await expect(page.getByText(`Step ${step + 2} of 9.`)).toBeVisible()
    }
    await setPad(page, [0, 0, 0, 0], id)
    await expect(page.getByText('Setup finished.')).toBeVisible()
    await expect(page.getByText('Calibration saved.')).toBeVisible()
    await advanced.click()
    await expect(forward.getByLabel('Reverse')).toBeChecked()

    // A single sweep follows the stick by itself: one end, the other end, then release.
    const throttle = page.getByRole('group', { name: 'Throttle', exact: true })
    await throttle.getByRole('button', { name: 'Start sweep' }).click()
    await expect(throttle.getByText('Move the left stick fully up.')).toBeVisible()
    await setPad(page, [0, -0.9, 0, 0], id)
    await expect(throttle.getByText('Move the left stick fully down.')).toBeVisible()
    await setPad(page, [0, 0.95, 0, 0], id)
    await expect(throttle.getByText('Both ends measured. Release the stick to finish.')).toBeVisible()
    await setPad(page, [0, 0, 0, 0], id)
    await expect(throttle.getByRole('button', { name: 'Start sweep' })).toBeEnabled()
    await expect(throttle.getByText('Min -0.900 · Max 0.950')).toBeVisible()
    await expect(throttle.getByText('Trim 0.000')).toBeVisible()
    await page.getByRole('button', { name: 'Save calibration' }).click()
    await expect(page.getByText('Calibration saved.')).toBeVisible()

    await mode.selectOption('3')
    await start.click()
    await setPad(page, null)
    await expect(page.getByText(/Device disconnected. Unsaved calibration was discarded/)).toBeVisible()
    await setPad(page, [0, 0, 0, 0], id)
    await device.click()
    await expect(mode).toHaveValue('2')
    await page.getByText('Advanced', { exact: true }).click()
    await expect(forward.getByLabel('Reverse')).toBeChecked()
  } finally {
    await app.close()
    rmSync(userData, { recursive: true, force: true })
  }
})
