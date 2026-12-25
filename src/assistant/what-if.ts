/** Tries library parts on a copy of the build. Nothing here changes the project. */
import type { Component } from '../../electron/ipc/component-fields'
import type { AssemblyDocument, PartKind } from '../../electron/ipc/contract'
import { priceUsd } from '../domain/build-cost'
import { linkableComponents, libraryComponent } from '../features/workshop/links'
import { buildMetrics, buildReport, type BuildContext, type BuildReport, type Issue, type Metrics } from './build-report'

export const SWAPPABLE = ['motor', 'propeller', 'battery', 'esc'] as const satisfies readonly PartKind[]
export type SwapKind = (typeof SWAPPABLE)[number]

export interface Swap {
  kind: SwapKind
  component: { id: string; name: string; priceUsd: number | null }
  before: Metrics
  after: Metrics
  fixed: Issue[]
  /** Errors and warnings the change would add. */
  added: Issue[]
  /** Checks that would lose their data. */
  lostChecks: number
  /** Values you typed for the old part that were kept because the new one does not state them. */
  keptValues: string[]
}

/** The same build with every part of `kind` linked to another component. */
function swapped(doc: AssemblyDocument, kind: SwapKind, component: Component): { doc: AssemblyDocument; kept: string[] } {
  const kept = new Set<string>()
  return {
    doc: {
      ...doc,
      parts: doc.parts.map((p) => {
        if (p.kind !== kind) return p
        const own = Object.entries(p.overrides ?? {}).filter(([key]) => !(key in component.specs))
        own.forEach(([key]) => kept.add(key.replace(/([A-Z])/g, ' $1').toLowerCase()))
        return { ...p, componentId: component.id, overrides: own.length ? Object.fromEntries(own) : undefined } as typeof p
      }),
    },
    kept: [...kept],
  }
}

/** Findings are matched by rule and parts, not by wording: numbers in the text change with the part. */
const sameIssue = (a: Issue, b: Issue) => a.rule === b.rule && a.severity === b.severity && (a.id === b.id || a.partIds.some((id) => b.partIds.includes(id)))

export function trySwap(ctx: BuildContext, kind: SwapKind, component: Component, before: BuildReport = buildReport(ctx)): Swap {
  const { doc, kept } = swapped(ctx.doc, kind, component)
  const after = buildReport({ ...ctx, doc })
  const real = (r: BuildReport) => r.issues.filter((i) => i.severity !== 'cannot-check')
  const unknown = (r: BuildReport) => r.issues.filter((i) => i.severity === 'cannot-check').length
  return {
    kind,
    component: { id: component.id, name: component.name, priceUsd: priceUsd(component) },
    before: before.metrics,
    after: after.metrics,
    fixed: real(before).filter((i) => !real(after).some((j) => sameIssue(i, j))),
    added: real(after).filter((i) => !real(before).some((j) => sameIssue(i, j))),
    lostChecks: Math.max(0, unknown(after) - unknown(before)),
    keptValues: kept,
  }
}

export type Goal = 'fix' | 'flight-time' | 'thrust' | 'lighter' | 'cheaper'

export interface Suggestion extends Swap {
  /** What got better, in words. */
  gain: string
}

const pct = (from: number, to: number) => `${to >= from ? '+' : '−'}${Math.abs(Math.round((to / from - 1) * 100))} %`

/** How much a swap serves the goal (higher is better), or null when it does not. */
function score(goal: Goal, s: Pick<Swap, 'before' | 'after' | 'component' | 'fixed'>): { value: number; gain: string } | null {
  const { before: b, after: a } = s
  switch (goal) {
    case 'fix':
      return s.fixed.length ? { value: s.fixed.length * 1000 - (s.component.priceUsd ?? 500), gain: `clears ${s.fixed.length === 1 ? 'a problem' : `${s.fixed.length} problems`}` } : null
    case 'flight-time':
      return b.hoverMinutes && a.hoverMinutes && a.hoverMinutes > b.hoverMinutes * 1.03
        ? { value: a.hoverMinutes, gain: `hover time ${b.hoverMinutes.toFixed(1)} → ${a.hoverMinutes.toFixed(1)} min (${pct(b.hoverMinutes, a.hoverMinutes)})` } : null
    case 'thrust':
      return b.thrustToWeight && a.thrustToWeight && a.thrustToWeight > b.thrustToWeight * 1.03
        ? { value: a.thrustToWeight, gain: `thrust-to-weight ${b.thrustToWeight.toFixed(2)} → ${a.thrustToWeight.toFixed(2)}` } : null
    case 'lighter':
      return b.massKg && a.massKg && a.massKg < b.massKg - 0.005 && a.partsWithoutMass.length <= b.partsWithoutMass.length
        ? { value: -a.massKg, gain: `${Math.round((b.massKg - a.massKg) * 1000)} g lighter` } : null
    case 'cheaper':
      return a.costUsd < b.costUsd - 1 && a.partsWithoutPrice.length <= b.partsWithoutPrice.length
        ? { value: -a.costUsd, gain: `$${(b.costUsd - a.costUsd).toFixed(0)} cheaper` } : null
  }
}

/**
 * Library parts that serve the goal without adding a problem or hiding one behind missing data, best first.
 * Each one was put on a copy of the build and checked. Gives the screen a turn between parts.
 */
export async function suggestSwaps(ctx: BuildContext, goal: Goal, kinds: readonly SwapKind[] = SWAPPABLE, limit = 3): Promise<Suggestion[]> {
  const before = buildReport(ctx)
  const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
  const candidates: { kind: SwapKind; component: Component; value: number }[] = []
  for (const kind of kinds) {
    const part = ctx.doc.parts.find((p) => p.kind === kind)
    if (!part) continue
    const current = libraryComponent(part, ctx.components)?.id
    for (const component of linkableComponents(kind, Object.values(ctx.components))) {
      if (component.id === current) continue
      if (goal === 'fix') {
        candidates.push({ kind, component, value: 0 })
        continue
      }
      await pause()
      const after = buildMetrics({ ...ctx, doc: swapped(ctx.doc, kind, component).doc })
      const good = score(goal, { before: before.metrics, after, component: { id: component.id, name: component.name, priceUsd: priceUsd(component) }, fixed: [] })
      if (good) candidates.push({ kind, component, value: good.value })
    }
  }
  candidates.sort((a, b) => b.value - a.value)
  const out: (Suggestion & { value: number })[] = []
  for (const { kind, component } of candidates) {
    // Only a fix is ranked by the full check. The others are already in order.
    if (goal !== 'fix' && out.length >= limit) break
    await pause()
    const s = trySwap(ctx, kind, component, before)
    if (s.added.length || s.lostChecks) continue
    const good = score(goal, s)
    if (good) out.push({ ...s, ...good })
  }
  return out.sort((a, b) => b.value - a.value).slice(0, limit).map((s) => { const { value, ...rest } = s; void value; return rest })
}

/** Which parts to try for a problem. */
export const KINDS_FOR: Partial<Record<Issue['rule'], readonly SwapKind[]>> = {
  'battery-cells': ['battery'],
  'battery-current': ['battery'],
  'esc-current': ['esc'],
  'esc-outputs': ['esc'],
  'prop-bore': ['propeller'],
  'prop-clearance': ['propeller'],
  'cannot-hover': ['battery', 'propeller', 'motor'],
  'low-thrust': ['battery', 'propeller', 'motor'],
  'high-hover-throttle': ['battery', 'propeller', 'motor'],
}
