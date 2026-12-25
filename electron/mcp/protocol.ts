/** The part of the Model Context Protocol this server uses: JSON-RPC messages for tools. No input or output here. */
import { version as appVersion } from '../../package.json'
import { TOOLS, runTool, type ToolSpec } from '../../src/assistant/tools'
import type { ProjectData } from './data'

/** Newest first. A client asking for another version is offered the newest. */
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']

const PROJECT = { type: 'string', description: 'Project name or id from list_projects. Without it, the project changed last.' }
const LIST_PROJECTS: ToolSpec = { name: 'list_projects', description: 'The drone projects saved in Blaze UAV, last changed first.', inputSchema: { type: 'object', properties: {} } }

const INSTRUCTIONS = [
  'Blaze UAV is a drone design app and flight simulator. These tools read the user\'s saved drone builds and check them with the app\'s own calculations.',
  'Start with check_build. For each problem, say what is wrong, why, and what to do. Then use explain_problem or suggest_improvements for parts that were tried on a copy of the build.',
  'Use only numbers these tools return. When a value is unknown, say so. They are estimates for the simulator, not proof that a real drone is safe.',
  'Every tool only reads: the user makes changes in the app. Use the tools only for questions about drones and this app.',
].join(' ')

type Id = string | number | null
interface Message { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
export type Answer = { jsonrpc: '2.0'; id: Id } & ({ result: unknown } | { error: { code: number; message: string } })

export function createServer(open: () => ProjectData) {
  const tools = [
    LIST_PROJECTS,
    ...TOOLS.map((t) => (t.name === 'explain_term' ? t : { ...t, inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, project: PROJECT } } })),
  ].map((t) => ({ ...t, annotations: { readOnlyHint: true, openWorldHint: false } }))

  async function call(params: unknown) {
    const { name, arguments: args = {} } = (params ?? {}) as { name?: unknown; arguments?: unknown }
    if (typeof name !== 'string' || !tools.some((t) => t.name === name)) throw Object.assign(new Error(`Unknown tool ${String(name)}`), { code: -32602 })
    if (typeof args !== 'object' || args === null || Array.isArray(args)) throw Object.assign(new Error('arguments must be an object'), { code: -32602 })
    let data: ProjectData | undefined
    try {
      // Opened for each call, so the app can restore or replace its database meanwhile.
      data = open()
      const { project, ...rest } = args as Record<string, unknown>
      if (project !== undefined && typeof project !== 'string') throw new Error('project must be text')
      const result = name === 'list_projects' ? { projects: data.projects().map((p) => ({ id: p.id, name: p.name, frame: p.frameType, changed: p.updatedAt })) } : await runTool(data.context(project), name, rest)
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] }
    } catch (e) {
      // Shown to the model, so it can correct itself or tell the user.
      return { content: [{ type: 'text', text: (e as Error).message }], isError: true }
    } finally {
      data?.close()
    }
  }

  /** Answers one message. Null for a notification, which gets no answer. */
  return async function handle(message: unknown): Promise<Answer | null> {
    const m = (typeof message === 'object' && message !== null && !Array.isArray(message) ? message : {}) as Message
    const id: Id = typeof m.id === 'string' || typeof m.id === 'number' ? m.id : null
    if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Not a JSON-RPC 2.0 request' } }
    if (m.id === undefined) return null
    try {
      switch (m.method) {
        case 'initialize': {
          const asked = (m.params as { protocolVersion?: unknown } | undefined)?.protocolVersion
          return { jsonrpc: '2.0', id, result: { protocolVersion: PROTOCOLS.find((p) => p === asked) ?? PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: { name: 'blaze-uav', title: 'Blaze UAV', version: appVersion }, instructions: INSTRUCTIONS } }
        }
        case 'ping':
          return { jsonrpc: '2.0', id, result: {} }
        case 'tools/list':
          return { jsonrpc: '2.0', id, result: { tools } }
        case 'tools/call':
          return { jsonrpc: '2.0', id, result: await call(m.params) }
        default:
          return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${m.method}` } }
      }
    } catch (e) {
      return { jsonrpc: '2.0', id, error: { code: (e as { code?: number }).code ?? -32603, message: (e as Error).message } }
    }
  }
}
