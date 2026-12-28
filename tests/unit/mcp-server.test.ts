import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AssemblyDocument } from '../../electron/ipc/contract'
import { MIGRATIONS, openDatabase } from '../../electron/main/db/database'
import { createRepositories } from '../../electron/main/db/repositories'
import { loadBuiltIns } from '../../electron/main/components/seed'
import { SCHEMA_VERSION, dataFolder, openProjects } from '../../electron/mcp/data'
import { createServer } from '../../electron/mcp/protocol'
import { workspaceFolder } from '../../electron/main/workspace-folder'
import { DRONE_PRESETS, presetAssembly } from '../../src/features/projects/presets'

let folder: string
let handle: ReturnType<typeof createServer>
let n = 0
const request = (method: string, params?: unknown) => handle({ jsonrpc: '2.0', id: ++n, method, params })
interface ToolReply { result: { content: { text: string }[]; isError?: boolean } }
async function tool(name: string, args: unknown = {}) {
  const { result } = (await request('tools/call', { name, arguments: args })) as unknown as ToolReply
  return { text: result.content[0]!.text, isError: result.isError === true }
}

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'blaze-mcp-'))
  const db = openDatabase(join(folder, 'blaze-uav.db'))
  const repos = createRepositories(db)
  loadBuiltIns(repos)
  const preset = DRONE_PRESETS[0]!
  const project = repos.projects.create({ name: 'Survey', frameType: preset.frameType })
  const { projectId, revision, ...empty } = repos.assemblies.load(project.id)
  const components = Object.fromEntries(repos.components.list().map((c) => [c.id, c]))
  let k = 0
  const doc = presetAssembly(preset, empty as AssemblyDocument, components, () => `00000000-0000-4000-8000-${String(++k).padStart(12, '0')}`)
  repos.assemblies.save({ ...doc, projectId, baseRevision: revision })
  repos.projects.create({ name: 'Untouched', frameType: 'quad-x' })
  db.close()
  handle = createServer(() => openProjects(folder))
})
afterAll(() => rmSync(folder, { recursive: true, force: true }))

describe('MCP server', () => {
  it('reads the schema version the app writes', () => {
    expect(SCHEMA_VERSION).toBe(MIGRATIONS.length)
  })

  it('introduces itself and agrees on a protocol version', async () => {
    expect(await request('initialize', { protocolVersion: '2025-03-26' })).toMatchObject({ result: { protocolVersion: '2025-03-26', serverInfo: { name: 'blaze-uav', title: 'Vinci' } } })
    expect(await request('initialize', { protocolVersion: '1999-01-01' })).toMatchObject({ result: { protocolVersion: '2025-06-18' } })
    expect(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull()
  })

  it('marks every tool as read-only', async () => {
    const { result } = (await request('tools/list')) as unknown as { result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] } }
    expect(result.tools.map((t) => t.name)).toEqual(['list_projects', 'check_build', 'explain_problem', 'suggest_improvements', 'try_part', 'find_parts', 'recent_runs', 'explain_term'])
    expect(result.tools.every((t) => t.annotations.readOnlyHint)).toBe(true)
  })

  it('checks a saved build by name and changes nothing', async () => {
    const before = readFileSync(join(folder, 'blaze-uav.db'))
    const report = JSON.parse((await tool('check_build', { project: 'survey' })).text) as { project: string; simulatorCanStart: boolean; errors: number; numbers: Record<string, string> }
    expect(report).toMatchObject({ project: 'Survey', simulatorCanStart: true, errors: 0 })
    expect(report.numbers.Mass).toBe('1.36 kg')
    expect(JSON.parse((await tool('list_projects')).text).projects).toHaveLength(2)
    expect(readFileSync(join(folder, 'blaze-uav.db')).equals(before)).toBe(true)
  })

  it('uses the live price the app saved', async () => {
    const part = JSON.parse((await tool('find_parts', { query: 'MN3110 KV470', project: 'Survey' })).text).parts[0]
    writeFileSync(join(folder, 'prices.json'), JSON.stringify({ version: 1, last: { checkedAt: null, read: 0, changes: [], failed: [], notLive: 0 }, prices: { [part.id]: { value: 1234, url: 'https://store.tmotor.com/x', retrieved: '2099-01-01' } } }))
    expect(JSON.parse((await tool('find_parts', { query: 'MN3110 KV470', project: 'Survey' })).text).parts[0].priceUsd).toBe(1234)
    rmSync(join(folder, 'prices.json'))
  })

  it('explains what went wrong in words the model can use', async () => {
    expect(await tool('check_build', { project: 'nope' })).toMatchObject({ isError: true, text: expect.stringContaining('Survey') })
    expect(await tool('check_build', { project: 'Untouched' })).toMatchObject({ isError: true, text: expect.stringContaining('still empty') })
    expect(await tool('try_part', { project: 'Survey', kind: 'battery', component: 'banana' })).toMatchObject({ isError: true })
  })

  it('answers bad requests without stopping', async () => {
    expect(await handle('x')).toMatchObject({ error: { code: -32600 } })
    expect(await request('tools/call', { name: 'delete_project' })).toMatchObject({ error: { code: -32602 } })
    expect(await request('resources/list')).toMatchObject({ error: { code: -32601 } })
  })

  it.each(['Blaze UAV', 'blaze-uav'])('reuses a %s workspace in place unless Vinci already has its own database', (name) => {
    const base = mkdtempSync(join(folder, 'profiles-'))
    const legacy = join(base, name)
    const current = join(base, 'Vinci')
    mkdirSync(current)
    expect(workspaceFolder(base)).toBeUndefined()
    mkdirSync(legacy)
    writeFileSync(join(legacy, 'blaze-uav.db'), '')
    expect(workspaceFolder(base)).toBe(legacy)
    writeFileSync(join(current, 'blaze-uav.db'), '')
    expect(workspaceFolder(base)).toBe(current)
  })

  it('asks for a folder that holds the projects', () => {
    expect(dataFolder(['--data', folder])).toBe(folder)
    expect(() => dataFolder(['--data', '/nowhere'])).toThrow(/Settings/)
    expect(() => dataFolder([], { APPDATA: '/nowhere', XDG_CONFIG_HOME: '/nowhere' })).toThrow(/No Vinci projects/)
  })
})
