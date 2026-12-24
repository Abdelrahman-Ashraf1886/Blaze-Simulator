/**
 * The assistant's tools: one list for the MCP server and for a local AI model in the chat. All of them read.
 * Each result is plain data with the units in the names or the text.
 */
import { CATEGORY_LABELS, COMPONENT_CATEGORIES, type Component, type ComponentCategory, type SpecValue } from '../../electron/ipc/component-fields'
import { formatUsd, priceUsd } from '../domain/build-cost'
import { linkableComponents } from '../features/workshop/links'
import { buildReport, groupIssues, metricLines, type BuildContext, type Issue, type Metrics } from './build-report'
import { GLOSSARY, lookUp } from './glossary'
import { KINDS_FOR, SWAPPABLE, suggestSwaps, trySwap, type Goal, type Suggestion, type SwapKind } from './what-if'

export interface ToolSpec {
  name: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, { type: string; description: string; enum?: readonly string[] }>; required?: string[] }
}

const GOALS = ['fix', 'flight-time', 'thrust', 'lighter', 'cheaper'] as const satisfies readonly Goal[]
const KIND = { type: 'string', enum: SWAPPABLE, description: 'Which parts to swap. All parts of this kind change together.' }

export const TOOLS: readonly ToolSpec[] = [
  { name: 'check_build', description: 'Everything known about the drone: parts, mass, thrust-to-weight, hover time, cost, and every problem with its cause and fix. Start here.', inputSchema: { type: 'object', properties: {} } },
  { name: 'explain_problem', description: 'One problem from check_build in detail, with library parts that were tried on a copy of the build and clear it.', inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'The problem id from check_build.' } }, required: ['id'] } },
  { name: 'suggest_improvements', description: 'Library parts that improve the drone for a goal without adding a problem. Each was tried on a copy of the build.', inputSchema: { type: 'object', properties: { goal: { type: 'string', enum: GOALS, description: 'fix: clear problems. flight-time: hover longer. thrust: more thrust-to-weight. lighter. cheaper.' }, kind: KIND }, required: ['goal'] } },
  { name: 'try_part', description: 'What changes if the motors, propellers, battery or ESCs are replaced by a library part: numbers before and after, problems cleared and added. The project is not changed.', inputSchema: { type: 'object', properties: { kind: KIND, component: { type: 'string', description: 'Component name or id from find_parts.' } }, required: ['kind', 'component'] } },
  { name: 'find_parts', description: 'Search the component library with its cited specifications and US prices.', inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Words from the name, maker or notes. Empty lists the category.' }, category: { type: 'string', enum: COMPONENT_CATEGORIES, description: 'Limit to one category.' } } } },
  { name: 'recent_runs', description: 'The latest simulated flights of this project and how each ended.', inputSchema: { type: 'object', properties: {} } },
  { name: 'explain_term', description: 'What a drone term means, such as Kv, C rating or thrust-to-weight.', inputSchema: { type: 'object', properties: { term: { type: 'string', description: 'The term.' } }, required: ['term'] } },
]

const specText = (s: SpecValue) => (Array.isArray(s.value) ? null : `${String(s.value)}${'unit' in s && s.unit ? ` ${s.unit}` : ''}`)
const partSummary = (c: Component) => ({
  id: c.id, name: c.name, maker: c.manufacturer, category: CATEGORY_LABELS[c.category], priceUsd: priceUsd(c),
  specs: Object.fromEntries(Object.entries(c.specs).flatMap(([k, s]) => { const t = s && k !== 'price' ? specText(s) : null; return t && t.length < 80 ? [[k, t]] : [] })),
})
const issueText = ({ id, severity, problem, cause, fix }: Issue) => ({ id, severity, problem, cause, fix })
const metricsText = (m: Metrics) => Object.fromEntries(metricLines(m))
export const swapText = (s: Suggestion | ReturnType<typeof trySwap>) => ({
  part: s.component.name, replaces: s.kind, priceEach: formatUsd(s.component.priceUsd), ...('gain' in s && { gain: s.gain }),
  before: metricsText(s.before), after: metricsText(s.after), problemsCleared: s.fixed.map((i) => i.problem), problemsAdded: s.added.map((i) => i.problem),
  ...(s.lostChecks > 0 && { note: `${s.lostChecks} checks lose their data because the part does not state every value.` }),
  ...(s.keptValues.length > 0 && { assumed: `Kept from the old part, because the new one does not state them: ${s.keptValues.join(', ')}.` }),
})

/** Best match by name: exact, then every word present, shortest name first. */
export function findComponent(list: readonly Component[], text: string): Component | null {
  const q = text.trim().toLowerCase()
  if (!q) return null
  const exact = list.find((c) => c.id === text.trim() || c.name.toLowerCase() === q)
  if (exact) return exact
  const words = q.split(/[^a-z0-9.*]+/).filter(Boolean)
  return list.filter((c) => { const name = `${c.manufacturer ?? ''} ${c.name}`.toLowerCase(); return words.every((w) => name.includes(w)) })
    .sort((a, b) => a.name.length - b.name.length)[0] ?? null
}

export function searchParts(components: Iterable<Component>, query: string, category?: string): Component[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return [...components].filter((c) => (!category || c.category === category as ComponentCategory)
    && words.every((w) => `${c.manufacturer ?? ''} ${c.name} ${c.notes ?? ''} ${CATEGORY_LABELS[c.category]}`.toLowerCase().includes(w)))
}

const text = (args: Record<string, unknown>, key: string) => {
  const v = args[key]
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string' || v.length > 200) throw new Error(`${key} must be short text`)
  return v
}
const swapKind = (v: string | undefined): SwapKind | undefined => {
  if (v !== undefined && !(SWAPPABLE as readonly string[]).includes(v)) throw new Error(`kind must be one of ${SWAPPABLE.join(', ')}`)
  return v as SwapKind | undefined
}

/** Runs a tool. A wrong argument throws an error the caller can show to the model. */
export async function runTool(ctx: BuildContext, name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  switch (name) {
    case 'check_build': {
      const r = buildReport(ctx)
      return {
        project: r.project, frame: r.frame, errors: r.issues.filter((i) => i.severity === 'error').length, simulatorCanStart: r.readyToFly, parts: r.parts, numbers: metricsText(r.metrics),
        ...(r.metrics.thrustNote && { whyThrustIsUnknown: r.metrics.thrustNote }), problems: groupIssues(r.issues).map(({ issue, count }) => ({ ...issueText(issue), ...(count > 1 && { sameFaultInTotal: count }) })),
        note: 'Calculated estimates. Problems marked cannot-check lack data: they are not faults. The simulator can start with errors, but a real drone should not.',
      }
    }
    case 'explain_problem': {
      const id = text(args, 'id')
      const issue = buildReport(ctx).issues.find((i) => i.id === id)
      if (!issue) throw new Error('No such problem. Use an id from check_build.')
      const kinds = issue.severity === 'cannot-check' ? undefined : KINDS_FOR[issue.rule]
      const tried = kinds ? await suggestSwaps(ctx, 'fix', kinds) : []
      return { ...issueText(issue), partsInvolved: ctx.doc.parts.filter((p) => issue.partIds.includes(p.id)).map((p) => p.name), partsThatClearIt: tried.filter((s) => s.fixed.some((f) => f.rule === issue.rule)).map(swapText) }
    }
    case 'suggest_improvements': {
      const goal = text(args, 'goal') as Goal | undefined
      if (!goal || !GOALS.includes(goal)) throw new Error(`goal must be one of ${GOALS.join(', ')}`)
      const kind = swapKind(text(args, 'kind'))
      const found = await suggestSwaps(ctx, goal, kind ? [kind] : SWAPPABLE)
      return found.length ? { suggestions: found.map(swapText) } : { suggestions: [], note: 'No library part does this without adding a problem or losing data a check needs.' }
    }
    case 'try_part': {
      const kind = swapKind(text(args, 'kind'))
      const wanted = text(args, 'component')
      if (!kind || !wanted) throw new Error('kind and component are needed')
      if (!ctx.doc.parts.some((p) => p.kind === kind)) throw new Error(`The build has no ${kind}.`)
      const component = findComponent(linkableComponents(kind, Object.values(ctx.components)), wanted)
      if (!component) throw new Error(`No ${kind} called "${wanted}" in the library. Use find_parts.`)
      return swapText(trySwap(ctx, kind, component))
    }
    case 'find_parts': {
      const found = searchParts(Object.values(ctx.components), text(args, 'query') ?? '', text(args, 'category'))
      return { found: found.length, parts: found.slice(0, 15).map(partSummary) }
    }
    case 'recent_runs':
      return { runs: (ctx.runs ?? []).slice(0, 10).map((r) => ({ kind: r.kind, started: r.startedAt, seconds: Math.round(r.durationS * 10) / 10, result: r.status, ended: r.endReason })) }
    case 'explain_term': {
      const term = text(args, 'term') ?? ''
      return lookUp(term) ?? { note: `Not in the glossary. Known terms: ${GLOSSARY.map((g) => g.term).join(', ')}.` }
    }
    default:
      throw new Error(`Unknown tool ${name}`)
  }
}
