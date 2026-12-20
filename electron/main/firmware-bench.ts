import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { planBench, type BenchStatus } from '../ipc/firmware'
import { MAX_ASSET_BYTES } from '../ipc/contract'

const request = z.strictObject({
  stack: z.enum(['px4', 'esp32', 'custom']), mode: z.literal('SITL'),
  port: z.string().max(5), board: z.string().max(80),
})

export class FirmwareBench {
  private child?: ChildProcess
  private message = 'Idle'
  private closed = Promise.resolve()

  constructor(private binary: () => string) {}

  status(): BenchStatus {
    return { running: Boolean(this.child), message: this.message }
  }

  start(profile: unknown, json: unknown) {
    if (this.child) throw new Error('Stop the current bench first.')
    if (typeof json !== 'string' || !json.length || Buffer.byteLength(json) > MAX_ASSET_BYTES) {
      throw new Error('Invalid bench model size.')
    }
    const selection = request.parse(profile)
    const { vehicleLoad, flightStart, twinWorldId, sensorProfile } = JSON.parse(json)
    const model = { vehicleLoad, flightStart, twinWorldId, sensorProfile }
    const plan = planBench(selection, model)
    if (typeof plan === 'string') throw new Error(plan)
    const dir = mkdtempSync(join(tmpdir(), 'blaze-bench-'))
    const file = join(dir, 'model.json')
    const cleanup = () => rmSync(dir, { recursive: true, force: true, maxRetries: 2 })
    try {
      writeFileSync(file, JSON.stringify({ ...model, motorChannels: plan.motorChannels, sensorSuite: plan.sensorSuite }))
      const child = spawn(this.binary(), ['--autopilot', plan.adapter, plan.endpoint, file, ...(plan.adapter === 'px4-sitl' ? ['--pace-px4'] : [])],
        { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
      this.child = child
      this.message = 'Starting local listener…'
      let log = ''
      child.stderr.on('data', (chunk) => {
        log = (log + String(chunk)).slice(-1024)
        this.message = log.trim().split('\n').at(-1) ?? 'Waiting…'
      })
      child.on('error', (error) => { this.message = error.message })
      this.closed = new Promise<void>((resolve) => {
        child.once('close', (code, signal) => {
          this.child = undefined
          if (signal || child.killed) this.message = 'Stopped'
          else if (code === 0) this.message = 'Session complete'
          else this.message = log.trim() || this.message
          try { cleanup() } catch (error) { console.error('Bench file cleanup failed', error) }
          resolve()
        })
      })
      return this.status()
    } catch (error) {
      cleanup()
      throw error
    }
  }

  async stop() {
    const child = this.child
    if (child) {
      child.kill()
      await this.closed
    }
    return this.status()
  }
}
