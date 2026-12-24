/**
 * The app's saved projects, opened read-only with the SQLite built into Node, so the MCP server needs nothing
 * but Node and can run while the app is open. SQLite itself refuses every write on this connection.
 */
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { BuildContext } from '../../src/assistant/build-report'
import type { Project } from '../ipc/contract'
import { PriceService } from '../main/components/prices'
import type { Db } from '../main/db/database'
import { createRepositories } from '../main/db/repositories'

/** Schema this build reads. Checked against MIGRATIONS in tests/unit/mcp-server.test.ts. */
export const SCHEMA_VERSION = 16
const FILE = 'blaze-uav.db'

/** The app's data folder: `--data`, or the newest of the places the app uses. */
export function dataFolder(args: readonly string[], env: NodeJS.ProcessEnv = process.env): string {
  const i = args.indexOf('--data')
  if (i >= 0) {
    const given = args[i + 1]
    if (!given || !existsSync(join(given, FILE))) throw new Error(`No ${FILE} in ${given ?? '(no folder given)'}. Copy the command from Settings → Assistant in Blaze UAV.`)
    return given
  }
  const base = process.platform === 'win32' ? env.APPDATA : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : env.XDG_CONFIG_HOME || join(homedir(), '.config')
  const found = ['Blaze UAV', 'blaze-uav'].map((name) => join(base ?? homedir(), name)).filter((dir) => existsSync(join(dir, FILE)))
    .sort((a, b) => statSync(join(b, FILE)).mtimeMs - statSync(join(a, FILE)).mtimeMs)
  if (!found[0]) throw new Error('No Blaze UAV projects found on this computer. Open the app once, or give its data folder with --data.')
  return found[0]
}

export interface ProjectData {
  projects(): Project[]
  /** The project by id or name. Without one, the last one changed. */
  context(project?: string): BuildContext
  close(): void
}

export function openProjects(folder: string): ProjectData {
  const file = new DatabaseSync(join(folder, FILE), { readOnly: true })
  const { user_version: version } = file.prepare('PRAGMA user_version').get() as { user_version: number }
  if (version !== SCHEMA_VERSION) {
    file.close()
    throw new Error(version < SCHEMA_VERSION ? 'These projects were saved by an older Blaze UAV. Open the app once to update them.' : 'These projects were saved by a newer Blaze UAV. Use the MCP server that came with it.')
  }
  // The repositories only prepare, read and wrap in transactions, and reads need no transaction here.
  const db = { readonly: true, prepare: (sql: string) => file.prepare(sql), transaction: <A extends unknown[], R>(fn: (...args: A) => R) => fn }
  const repos = createRepositories(db as unknown as Db)
  return {
    projects: () => repos.projects.list(),
    context(wanted) {
      const projects = [...repos.projects.list()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      const name = wanted?.trim().toLowerCase()
      const project = name ? projects.find((p) => p.id === name) ?? projects.find((p) => p.name.toLowerCase() === name) ?? projects.find((p) => p.name.toLowerCase().includes(name)) : projects[0]
      if (!project) throw new Error(projects.length ? `No project called "${wanted}". There are: ${projects.map((p) => p.name).join(', ')}.` : 'There are no projects yet. Create one in Blaze UAV.')
      // The app creates the starting frame when a project is first opened. This connection cannot.
      if (!file.prepare('SELECT 1 FROM assemblies WHERE project_id = ?').get(project.id)) throw new Error(`"${project.name}" is still empty. Open it in the Drone Workshop once.`)
      // Read again each time: the app may have refreshed the prices or saved an edit.
      const prices = new PriceService({ file: join(folder, 'prices.json'), components: () => [], fetch: () => Promise.reject(new Error('The MCP server does not use the network')) })
      return {
        projectId: project.id, projectName: project.name, frameType: project.frameType, doc: repos.assemblies.load(project.id),
        components: Object.fromEntries(repos.components.list().map((c) => [c.id, prices.overlay(c)])),
        assets: Object.fromEntries(repos.assets.list().map((a) => [a.id, a])),
        runs: repos.runs.listByProject(project.id),
      }
    },
    close: () => file.close(),
  }
}
