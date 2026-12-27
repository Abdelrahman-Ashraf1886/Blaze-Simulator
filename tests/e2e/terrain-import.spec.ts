import { expect, test } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesktopApi } from '../../electron/ipc/contract'
import { launchApp } from './helpers'

const side = 512 // the largest square grid the importer accepts

test('importing and reading a full terrain grid does not stall the main process', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'blazeuav-terrain-'))
  try {
    const { app, page } = await launchApp(userData)
    try {
      const files: string[] = []
      for (let n = 0; n < 5; n++) {
        const heights = Array.from({ length: side * side }, (_, i) => (100 * Math.sin(i + n)).toFixed(18))
        files.push(join(userData, `grid-${n}.asc`))
        await writeFile(files[n]!, `ncols ${side}\nnrows ${side}\nxllcorner 0\nyllcorner 0\ncellsize 1\nNODATA_VALUE -9999\n${heights.join(' ')}\n`)
      }
      await app.evaluate(({ dialog }, paths) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [paths.shift()!] })) as typeof dialog.showOpenDialog
      }, files)
      const stalls: number[] = []
      for (let n = 0; n < files.length; n++) {
        await app.evaluate(() => {
          const probe = globalThis as unknown as { stall: { worst: number; timer: NodeJS.Timeout } }
          let last = performance.now()
          probe.stall = { worst: 0, timer: setInterval(() => {
            const now = performance.now()
            probe.stall.worst = Math.max(probe.stall.worst, now - last)
            last = now
          }, 1) }
        })
        const cells = await page.evaluate(async () => {
          const { terrain } = (window as unknown as { api: DesktopApi }).api
          const imported = await terrain.import({ verticalUnit: 'm' })
          if (!imported.ok || !imported.data) throw new Error(JSON.stringify(imported))
          const read = await terrain.read(imported.data.id)
          if (!read.ok) throw new Error(read.error.message)
          return read.data.heightsM.length
        })
        expect(cells).toBe(side * side)
        stalls.push(await app.evaluate(() => {
          const { stall } = globalThis as unknown as { stall: { worst: number; timer: NodeJS.Timeout } }
          clearInterval(stall.timer)
          return stall.worst
        }))
      }
      stalls.sort((a, b) => a - b)
      console.log(`[terrain] longest main-process stall per import, ms: ${stalls.map((s) => s.toFixed(0)).join(', ')}`)
      // Median: one slow disk write or collection must not decide the result.
      expect(stalls[2]).toBeLessThan(60)
    } finally {
      await app.close()
    }
  } finally {
    await rm(userData, { recursive: true, force: true })
  }
})
