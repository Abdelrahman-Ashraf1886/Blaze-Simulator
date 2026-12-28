import { expect, test, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildQuad, commit, contrastShare, expectNoWindowScroll, launchApp, openFlight, root, startFlight, stopFlight, trackErrors } from './helpers'

// The S11 acceptance sizes, then back to the first: growing and shrinking must both settle.
const SIZES = [[1100, 700], [1920, 1080], [3840, 2160], [1100, 700]] as const

/**
 * Controls a user could not see or click properly: two that overlap, one that something else covers,
 * or one cut off by a parent that does not scroll. Controls scrolled out of a panel, or under its
 * sticky bar, are not problems.
 */
const layoutProblems = (page: Page) => page.evaluate(() => {
  type Box = { left: number; top: number; right: number; bottom: number }
  const cut = (a: Box, b: Box): Box => ({
    left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom),
  })
  const empty = (b: Box) => b.right - b.left < 2 || b.bottom - b.top < 2
  const name = (e: Element) => `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') ?? e.getAttribute('data-testid') ?? e.textContent ?? '').trim().slice(0, 40)}"`
  const problems: string[] = []
  const shown: { e: Element; box: Box; bar: Element | null; scrolls: boolean }[] = []
  const stickyBar = (e: Element) => {
    let p: Element | null = e
    while (p && getComputedStyle(p).position !== 'sticky') p = p.parentElement
    return p
  }
  for (const e of document.querySelectorAll('button, a[href], input, select, textarea, [role=tab]')) {
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const full = e.getBoundingClientRect()
    if (full.width < 4 || full.height < 4) continue // screen-reader-only inputs
    let box = cut(full, { left: 0, top: 0, right: innerWidth, bottom: innerHeight })
    let scrolls = false
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(p)
      if (overflowX === 'visible' && overflowY === 'visible') continue
      if (/auto|scroll/.test(overflowX + overflowY)) scrolls = true
      box = cut(box, p.getBoundingClientRect())
    }
    if (empty(box)) {
      if (!scrolls) problems.push(`${name(e)} is outside the visible area`)
      continue
    }
    const lost = Math.max(box.left - full.left, full.right - box.right, box.top - full.top, full.bottom - box.bottom)
    if (lost > 2 && !scrolls) problems.push(`${name(e)} is cut off by ${lost.toFixed(0)} px`)
    const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2)
    const label = (e as HTMLInputElement).labels?.[0]
    const bar = stickyBar(e)
    const under = scrolls && hit && stickyBar(hit) !== null && stickyBar(hit) !== bar
    if (hit && !under && !e.contains(hit) && !hit.contains(e) && !label?.contains(hit) && getComputedStyle(e).pointerEvents !== 'none') problems.push(`${name(e)} is covered by ${name(hit)}`)
    shown.push({ e, box, bar, scrolls })
  }
  shown.forEach((a, i) => shown.slice(i + 1).forEach((b) => {
    if (a.e.contains(b.e) || b.e.contains(a.e)) return
    if (a.bar !== b.bar && (a.bar ? b.scrolls : a.scrolls)) return
    const shared = cut(a.box, b.box)
    if (shared.right - shared.left > 2 && shared.bottom - shared.top > 2) problems.push(`${name(a.e)} overlaps ${name(b.e)}`)
  }))
  return problems
})

/** A 3D view fills its container and draws at the screen's own density, between 1 and 2. */
const expectCanvasFits = (page: Page, view: string) => expect.poll(() => page.getByTestId(view).evaluate((e) => {
  const canvas = e.querySelector('canvas')!
  const box = canvas.parentElement!.getBoundingClientRect()
  const density = Math.min(2, Math.max(1, devicePixelRatio))
  return Math.max(Math.abs(canvas.clientWidth - box.width), Math.abs(canvas.clientHeight - box.height),
    Math.abs(canvas.width - canvas.clientWidth * density), Math.abs(canvas.height - canvas.clientHeight * density))
}), { message: `${view} canvas` }).toBeLessThanOrEqual(2)

/** Graphs stay inside the work area, and none collapses. */
const expectPlotsFit = (page: Page) => expect.poll(() => page.locator('main').evaluate((main) => {
  const area = main.getBoundingClientRect()
  const plots = [...main.querySelectorAll('.uplot, svg[role=img]')].map((e) => e.getBoundingClientRect())
  return plots.length > 0 && plots.every((b) => b.width > 150 && b.height > 60 && b.left >= area.left - 1 && b.right <= area.right + 1)
}), { message: 'graphs fit' }).toBe(true)

test('Flight, Workshop, Tuning, Electrical and Telemetry keep their layout at the release sizes', async () => {
  test.setTimeout(300_000)
  const userData = await mkdtemp(join(tmpdir(), 'blazeuav-sizes-'))
  try {
    const { app, page } = await launchApp(userData)
    try {
      const errors = trackErrors(page)
      const project = 'Sizes quad'
      const found: string[] = []
      const across = async (name: string, check: (size: string) => Promise<void>) => {
        for (const [index, [width, height]] of SIZES.entries()) {
          await page.setViewportSize({ width, height })
          await expectNoWindowScroll(page)
          await check(`${width}x${height}`)
          for (const problem of await layoutProblems(page)) found.push(`${name} ${width}x${height}: ${problem}`)
          if (index < 3) await page.screenshot({ path: join(root, 'test-results', 'sizes', `${name}-${width}.png`), scale: 'css' })
        }
      }

      await page.setViewportSize({ width: 1440, height: 900 })
      await buildQuad(page, project, { environment: true })
      const id = await page.evaluate(() => location.hash.split('/').at(-1)!)
      await page.evaluate((id) => localStorage.setItem(`flight.world.${id}`, 'null'), id)

      const workshop = page.getByTestId('viewport-3d')
      await across('workshop', async () => {
        await expectCanvasFits(page, 'viewport-3d')
        await expect(workshop).toHaveAttribute('data-bounds-in-view', 'true')
      })
      // A layout the user chose survives every resize.
      await page.getByRole('button', { name: 'Hide view panel' }).click()
      await across('workshop-panel-hidden', async () => {
        await expect(page.getByRole('button', { name: 'Show view panel' })).toBeVisible()
        await expect(workshop).toHaveAttribute('data-bounds-in-view', 'true')
      })
      await page.getByRole('button', { name: 'Show view panel' }).click()

      await openFlight(page, project)
      await commit(page, 'flight-altitude', '0')
      await commit(page, 'flight-cutoff-value', '12')
      await across('flight-setup', async () => { await expect(page.getByTestId('flight-start')).toBeInViewport({ ratio: 1 }) })
      await startFlight(page)
      await across('flight', async (size) => {
        await expectCanvasFits(page, 'flight-viewport')
        await expect.poll(() => contrastShare(page, page.getByTestId('flight-viewport')), { message: `aircraft in view at ${size}` }).toBeGreaterThan(4)
        await expect(page.getByTestId('flight-status')).toHaveText('Running')
      })
      await stopFlight(page)

      await page.getByTestId('nav-/electrical').click()
      await expect(page.getByTestId('schematic-node').first()).toBeVisible()
      await across('electrical', async () => { await expect(page.getByTestId('schematic')).toBeInViewport() })
      await page.getByRole('button', { name: '3D', exact: true }).click()
      await across('wiring-bench', async () => { await expectCanvasFits(page, 'wiring-bench') })

      await page.getByTestId('nav-/tuning').click()
      await page.getByLabel('Step', { exact: true }).selectOption('Roll rate')
      await page.getByLabel('Amplitude (rad/s)', { exact: true }).fill('0.17')
      await page.getByLabel('Hold (s)', { exact: true }).fill('1')
      await page.getByLabel('Duration (s, including hold)', { exact: true }).fill('4')
      await page.getByLabel('Decimation (simulation steps per sample)', { exact: true }).fill('1')
      await page.getByRole('button', { name: 'Run step test' }).click()
      await expect(page.getByRole('heading', { name: 'Metrics', exact: true })).toBeVisible({ timeout: 30_000 })
      await across('tuning', () => expectPlotsFit(page))

      await page.getByTestId('nav-/telemetry').click()
      await page.getByRole('main').getByRole('button', { name: 'Flight Simulator', exact: true }).first().click()
      await expect(page.getByRole('region', { name: 'Selected run' })).toBeVisible()
      await across('telemetry', async (size) => {
        await expectPlotsFit(page)
        await expectCanvasFits(page, 'flight-viewport')
        // Seen from behind, the aircraft fills about 2.6 % of the sample; the empty grid about 0.001 %.
        await expect.poll(() => contrastShare(page, page.getByTestId('flight-viewport')), { message: `replayed aircraft in view at ${size}` }).toBeGreaterThan(1)
      })

      expect(found).toEqual([])

      // The check itself must notice a covered control, or an empty list means nothing.
      await page.evaluate(() => {
        const box = document.querySelector('main button')!.getBoundingClientRect()
        const cover = document.body.appendChild(document.createElement('button'))
        cover.textContent = 'Cover'
        Object.assign(cover.style, { position: 'fixed', zIndex: '9999', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` })
      })
      expect((await layoutProblems(page)).join()).toMatch(/covered by button "Cover".*overlaps button "Cover"/)
      expect(errors).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(userData, { recursive: true, force: true })
  }
})
