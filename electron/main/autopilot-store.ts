import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { TwinWorldId } from '../../src/domain/twin-worlds'

const parameterName = /^[A-Z][A-Z0-9_]{0,15}$/
const parameters = z.record(z.string().regex(parameterName), z.number())
/** Null stands for NaN, which JSON cannot hold. In a mission it means "keep the current value". */
const real = z.number().nullable()
const item = z.strictObject({
  command: z.int().min(0).max(65535), frame: z.int().min(0).max(255), autocontinue: z.int().min(0).max(255),
  params: z.tuple([real, real, real, real]), x: z.int(), y: z.int(), z: real,
})
const mission = z.strictObject({
  id: z.uuid(), name: z.string().min(1).max(60), savedAt: z.string(),
  waypoints: z.array(item).max(2000), fence: z.array(item).max(2000), rally: z.array(item).max(2000),
})
export type MissionItem = z.infer<typeof item>
export type Mission = z.infer<typeof mission>

/**
 * Values that must not come back on the next flight: the simulator's own faults, what the firmware learns or
 * counts by itself, sensor calibration of the simulated parts, and the ports Blaze opens.
 */
const temporary = /^(SIM_|STAT_|COMPASS_|INS_(ACC|GYR|TCAL)|BARO|MOT_THST_HOVER$|FORMAT_VERSION$|SYSID_SW|SERIAL[0-2]_|(MIS|FENCE|RALLY)_TOTAL$)/
export const keepsParameter = (name: string, value: number) => parameterName.test(name) && Number.isFinite(value) && !temporary.test(name)

/** Lines of an ArduPilot parameter file. Names that Blaze sets itself are left out, so Blaze's values win. */
export function savedParameterLines(saved: Record<string, number>, own: string) {
  const taken = new Set(own.split(/\r?\n/).map((line) => line.split(',')[0]!.trim()))
  return Object.entries(saved).filter(([name, value]) => keepsParameter(name, value) && !taken.has(name)).map(([name, value]) => `${name},${value}`)
}

/** Settings and missions made in the ground station, as JSON files for each project. */
export class AutopilotStore {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly root: string) {}

  private path(projectId: string, file: string) {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(projectId)) throw new Error('Invalid project ID.')
    return join(this.root, projectId, file)
  }

  /** A missing file is empty. A damaged one is put aside, so it neither blocks a flight nor gets overwritten. */
  private async read<T>(path: string, schema: z.ZodType<T>, empty: T): Promise<T> {
    const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (text === undefined) return empty
    try {
      return schema.parse(JSON.parse(text))
    } catch (error) {
      console.error('[autopilot] unreadable file put aside', path, error)
      await rename(path, `${path}.damaged-${Date.now()}`)
      return empty
    }
  }

  /** One change at a time, and never a half-written file. */
  private change<T>(path: string, schema: z.ZodType<T>, empty: T, edit: (value: T) => T) {
    const next = this.queue.then(async () => {
      const value = edit(await this.read(path, schema, empty))
      await mkdir(join(path, '..'), { recursive: true })
      await writeFile(path + '.new', JSON.stringify(value, null, 2), 'utf8')
      await rename(path + '.new', path)
    })
    this.queue = next.catch(() => {})
    return next
  }

  private parametersPath(projectId: string) { return this.path(projectId, 'ardupilot-parameters.json') }
  private missionsPath(projectId: string, world: TwinWorldId | 'project') { return this.path(projectId, `ardupilot-missions-${world}.json`) }

  async parameters(projectId: string) {
    await this.queue
    return this.read(this.parametersPath(projectId), parameters, {})
  }
  setParameters(projectId: string, values: Record<string, number>) {
    return this.change(this.parametersPath(projectId), parameters, {}, (saved) => ({ ...saved, ...values }))
  }
  async resetParameters(projectId: string) {
    await this.queue
    await rm(this.parametersPath(projectId), { force: true })
  }

  async missions(projectId: string, world: TwinWorldId | 'project') {
    await this.queue
    return this.read(this.missionsPath(projectId, world), z.array(mission), [])
  }
  addMission(projectId: string, world: TwinWorldId | 'project', value: Omit<Mission, 'id' | 'savedAt'>) {
    return this.change(this.missionsPath(projectId, world), z.array(mission), [], (saved) =>
      [...saved, { ...value, id: randomUUID(), savedAt: new Date().toISOString() }])
  }
  deleteMission(projectId: string, world: TwinWorldId | 'project', id: string) {
    return this.change(this.missionsPath(projectId, world), z.array(mission), [], (saved) => saved.filter((entry) => entry.id !== id))
  }
}
