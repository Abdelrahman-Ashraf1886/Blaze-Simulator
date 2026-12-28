/**
 * What the build assistant knows about a drone: its numbers and its problems, each with a cause and a fix.
 * Every number comes from the functions the app itself uses (workshop checks, Engineering Analysis, flight
 * readiness), so the assistant cannot disagree with the screens. Pure: used by the chat and the MCP server.
 */
import type { AssemblyDocument, FrameType, RecordingRun } from '../../electron/ipc/contract'
import { formatUsd, buildCost } from '../domain/build-cost'
import { RULES, type RuleId, type Severity } from '../domain/checks'
import { STANDARD_GRAVITY } from '../domain/mass'
import { conditionBlockers, conditionsOf } from '../features/flight/readiness'
import { assemblyThrust, maxThrust } from '../features/flight/indicators'
import { allFindings } from '../features/workshop/findings'
import { linkedComponent, type ComponentIndex } from '../features/workshop/links'
import type { AssetBounds } from '../features/workshop/assembly-ops'
import { massState } from '../features/workshop/mass-input'
import { buildFrame } from '../three/frame-geometry'

export interface BuildContext {
  projectId: string
  projectName: string
  frameType: FrameType
  doc: AssemblyDocument
  components: ComponentIndex
  assets: AssetBounds
  /** The user's hover-share margin, percent. */
  balanceTolerance?: number
  /** Newest first. */
  runs?: readonly Pick<RecordingRun, 'kind' | 'startedAt' | 'durationS' | 'status' | 'endReason'>[]
}

/** Problems found here and not by the workshop checks. */
export type AdviceRule = 'cannot-hover' | 'low-thrust' | 'high-hover-throttle' | 'missing-data' | 'flight-setup' | 'empty-build'

export interface Issue {
  id: string
  rule: RuleId | AdviceRule
  severity: Severity
  /** What is wrong, with the numbers. */
  problem: string
  /** Why it matters. */
  cause: string
  /** What to do about it. */
  fix: string
  partIds: string[]
  /** App page that fixes it. */
  page: 'workshop' | 'electrical' | 'flight' | 'components'
}

export interface Metrics {
  massKg: number | null
  /** Parts without a mass: the total is then too low. */
  partsWithoutMass: string[]
  thrustToWeight: number | null
  /** Common throttle at which the thrust equals the weight, 0 to 1. */
  hoverThrottle: number | null
  hoverCurrentA: number | null
  /** Hovering until `USABLE_CHARGE` of the pack is used, motors only, no wind. */
  hoverMinutes: number | null
  maxCurrentA: number | null
  /** Horizontal distance of the centre of mass from the frame centre, mm. */
  centreOfMassOffsetMm: number | null
  costUsd: number
  partsWithoutPrice: string[]
  /** Why the thrust numbers are missing, when they are. */
  thrustNote: string | null
}

export interface BuildReport {
  project: string
  frame: string
  parts: { name: string; kind: string; component: string | null; count: number }[]
  metrics: Metrics
  issues: Issue[]
  /** True when the simulator has all it needs to start. It also flies builds with errors, to show what happens. */
  readyToFly: boolean
}

export const USABLE_CHARGE = 0.8
/** Rules of thumb, not physics: below 2 there is little left for wind and manoeuvres. */
export const GOOD_THRUST_TO_WEIGHT = 2
export const HIGH_HOVER_THROTTLE = 0.65

const FIXES: Record<RuleId, string> = {
  'motor-count': 'In the Workshop, add a motor to each empty mount, or remove the extra one.',
  'battery-cells': 'Use a battery whose cell count (S) is inside the range of every motor and ESC, or change those parts.',
  'esc-current': 'Use an ESC rated for at least the motor\'s maximum current. A 20 % margin keeps it cooler.',
  'esc-outputs': 'Add ESCs until there is one output per motor, or use a 4-in-1 ESC on a quad.',
  'power-module-current': 'Check the motor maximum currents and the continuous ratings of the power module, its lead and connector. Reduce the motor load or use higher-rated hardware.',
  'battery-current': 'Use a pack with a higher C rating or more capacity. Current available = C × capacity in Ah.',
  'prop-bore': 'Use a propeller with the same bore as the motor shaft, or add the adapter ring if the bore is larger.',
  'prop-hand': 'Swap the propeller for one of the other rotation (CW or CCW), so it matches its motor.',
  'prop-clearance': 'Use smaller propellers or a frame with a longer motor diagonal.',
  'prop-frame': 'Raise the motor, or use a longer shaft or spacer, so the propeller clears the frame.',
  'wire-port': 'In the Electrical Designer, delete that wire and connect it to a port the part has.',
  'wire-kind': 'In the Electrical Designer, connect the wire to a port of the same kind.',
  'port-conflict': 'In the Electrical Designer, move one of the cables to a free port.',
  'pin-conflict': 'In the Electrical Designer, delete that wire and join an output to an input, or a supply to a supply input.',
  'pin-voltage': 'Use a supply of the right voltage, or put a level shifter between the two signals.',
  'pin-ground': 'In the Electrical Designer, join a GND contact of one part to a GND contact of the other.',
  'motor-order': 'In the Electrical Designer, move the ESC signal to the output with the motor\'s number.',
  unwired: 'In the Electrical Designer, connect the part, or use Auto-wire.',
  'hover-balance': 'Move heavy parts, usually the battery or camera, until the centre of mass is near the frame centre.',
  interference: 'In the Workshop, move one of the two parts, or allow the overlap if it is intended.',
}

const ORDER: Record<Severity, number> = { error: 0, warning: 1, 'cannot-check': 2 }

/** Throttle at which all motors together carry the weight, or null when full throttle cannot. */
function hover(definition: NonNullable<ReturnType<typeof assemblyThrust>['definition']>, air: number, massKg: number) {
  let low = 0
  let high = 1
  if (!(maxThrust(definition, air, massKg).thrustToWeight >= 1)) return null
  for (let i = 0; i < 16; i++) {
    const mid = (low + high) / 2
    if (maxThrust(definition, air, massKg, mid).thrustToWeight >= 1) high = mid
    else low = mid
  }
  return { throttle: high, currentA: maxThrust(definition, air, massKg, high).packCurrentA }
}

function measure(ctx: BuildContext) {
  const { doc, components, assets } = ctx
  const geo = buildFrame(ctx.frameType, doc.frame, doc.motors)
  const mass = massState(doc, geo, components, assets)
  const conditions = conditionsOf(doc)
  const { indicator, numbers, propulsion, definition, air } = assemblyThrust(doc, geo, components, mass, conditions)
  const massKg = mass.mp.totalMassKg
  const point = numbers && definition && air !== null ? hover(definition, air, massKg) : null
  const cost = buildCost(doc.parts.map((p) => ({ name: p.name, component: linkedComponent(p, components) })))
  const metrics: Metrics = {
    massKg: massKg > 0 ? massKg : null,
    partsWithoutMass: mass.mp.missingMass.map((m) => m.name),
    thrustToWeight: numbers?.thrustToWeight ?? null,
    hoverThrottle: point?.throttle ?? null,
    hoverCurrentA: point?.currentA ?? null,
    hoverMinutes: point && definition ? (USABLE_CHARGE * definition.battery.capacityC) / point.currentA / 60 : null,
    maxCurrentA: numbers?.packCurrentA ?? null,
    centreOfMassOffsetMm: mass.mp.com ? Math.hypot(mass.mp.com[0], mass.mp.com[1]) * 1000 : null,
    costUsd: cost.totalUsd,
    partsWithoutPrice: cost.unpriced,
    thrustNote: numbers ? null : indicator.detail,
  }
  return { metrics, geo, massKg, numbers, propulsion, conditions }
}

/** The numbers alone: much quicker than the report, which also checks every overlap and wire. */
export const buildMetrics = (ctx: BuildContext): Metrics => measure(ctx).metrics

export function buildReport(ctx: BuildContext): BuildReport {
  const { doc, components, assets } = ctx
  const { metrics, geo, massKg, numbers, propulsion, conditions } = measure(ctx)
  const issues: Issue[] = allFindings(doc, geo, components, ctx.balanceTolerance ?? 10, assets).map((f) => ({
    id: f.id,
    rule: f.rule,
    severity: f.severity,
    problem: f.message,
    cause: RULES[f.rule],
    fix: f.severity === 'cannot-check' ? 'Link the part to a library component that states the value, or enter it on the part.' : FIXES[f.rule],
    partIds: f.partIds,
    page: ['wire-port', 'wire-kind', 'port-conflict', 'unwired', 'power-module-current'].includes(f.rule) ? 'electrical' : 'workshop',
  }))
  const add = (issue: Omit<Issue, 'id'>, id: string = issue.rule) => issues.push({ id, ...issue })
  const { thrustToWeight: tw, hoverThrottle } = metrics
  if (doc.parts.length === 0) {
    add({
      rule: 'empty-build', severity: 'warning', problem: 'This project has a frame and no parts yet.', cause: 'Nothing can be checked or flown until parts are added.',
      fix: 'Start from a ready-made drone when you create a project, or add motors, propellers, ESCs, a battery and a flight controller in the Workshop.', partIds: [], page: 'workshop',
    })
  } else {
    if (tw !== null && tw < 1) {
      add({
        rule: 'cannot-hover', severity: 'error', problem: `The drone cannot lift itself: full throttle gives ${tw.toFixed(2)} times its weight.`,
        cause: `It weighs ${(massKg * STANDARD_GRAVITY).toFixed(1)} N and the motors make ${numbers!.totalThrustN.toFixed(1)} N at full throttle with the battery sagging.`,
        fix: 'Reduce weight, or use larger propellers, stronger motors or a battery with more cells, inside the ratings of the other parts.', partIds: [], page: 'workshop',
      })
    } else if (tw !== null && tw < GOOD_THRUST_TO_WEIGHT) {
      add({
        rule: 'low-thrust', severity: 'warning', problem: `Thrust-to-weight is ${tw.toFixed(2)}. As a rule of thumb, aim for ${GOOD_THRUST_TO_WEIGHT} or more.`,
        cause: 'It can hover, but little thrust is left to climb, correct a tilt or hold position in wind.',
        fix: 'Reduce weight, or use larger propellers, stronger motors or more battery cells, inside the ratings of the other parts.', partIds: [], page: 'workshop',
      })
    } else if (hoverThrottle !== null && hoverThrottle > HIGH_HOVER_THROTTLE) {
      add({
        rule: 'high-hover-throttle', severity: 'warning', problem: `It hovers at ${Math.round(hoverThrottle * 100)} % throttle.`,
        cause: 'The motors run hard all the time, so they heat up and leave less room for control.',
        fix: 'Use a motor with a higher Kv, a larger propeller or more battery cells, inside the ratings of the other parts.', partIds: [], page: 'workshop',
      })
    }
    for (const item of propulsion.ready) {
      const link = item.link
      add({
        rule: 'missing-data', severity: 'cannot-check', problem: `Missing: ${item.label}.`, cause: item.detail,
        fix: link?.to === 'component' ? 'Enter it in Components, or on the part in the Workshop.' : 'Enter it in the Workshop.',
        partIds: link?.to === 'part' ? [link.partId] : (item.parts?.map((p) => p.id) ?? []), page: link?.to === 'component' ? 'components' : 'workshop',
      }, `missing:${item.id}`)
    }
    for (const b of conditionBlockers(conditions)) {
      add({ rule: 'flight-setup', severity: 'cannot-check', problem: `Missing in flight setup: ${b.label}.`, cause: b.detail, fix: 'Enter it in Flight Simulator → Setup.', partIds: [], page: 'flight' }, `setup:${b.id}`)
    }
  }
  issues.sort((a, b) => ORDER[a.severity] - ORDER[b.severity])

  const groups = new Map<string, BuildReport['parts'][number]>()
  for (const p of doc.parts) {
    const component = linkedComponent(p, components)
    const key = `${p.kind}:${component?.id ?? p.name}`
    const g = groups.get(key)
    if (g) g.count++
    else groups.set(key, { name: component ? component.name : p.name, kind: p.kind, component: component?.name ?? null, count: 1 })
  }
  return {
    project: ctx.projectName,
    frame: `${ctx.frameType}, ${Math.round(doc.frame.motorDiagonal * 1000)} mm motor diagonal`,
    parts: [...groups.values()],
    metrics,
    issues,
    readyToFly: doc.parts.length > 0 && !issues.some((i) => i.rule === 'missing-data' || i.rule === 'flight-setup'),
  }
}

/** One group per rule, because four motors with the same fault are one thing to fix. Missing values stay separate. */
export function groupIssues(issues: readonly Issue[]): { issue: Issue; count: number }[] {
  const groups = new Map<string, { issue: Issue; count: number }>()
  for (const issue of issues) {
    const key = issue.rule === 'missing-data' || issue.rule === 'flight-setup' ? issue.id : `${issue.rule}:${issue.severity}`
    const g = groups.get(key)
    if (g) g.count++
    else groups.set(key, { issue, count: 1 })
  }
  return [...groups.values()]
}

const round = (v: number | null, digits: number, unit: string) => (v === null ? 'unknown' : `${v.toFixed(digits)} ${unit}`.trim())

/** The numbers as label and text, for the chat and for people reading tool output. */
export function metricLines(m: Metrics): [string, string][] {
  return [
    ['Mass', round(m.massKg, 2, 'kg') + (m.partsWithoutMass.length ? ` (${m.partsWithoutMass.length} parts have no mass)` : '')],
    ['Thrust-to-weight', round(m.thrustToWeight, 2, '')],
    ['Hover throttle', m.hoverThrottle === null ? 'unknown' : `${Math.round(m.hoverThrottle * 100)} %`],
    ['Hover current', round(m.hoverCurrentA, 1, 'A')],
    ['Hover time (80 % of the pack, motors only)', round(m.hoverMinutes, 1, 'min')],
    ['Full-throttle current', round(m.maxCurrentA, 0, 'A')],
    ['Centre of mass off centre', round(m.centreOfMassOffsetMm, 0, 'mm')],
    ['Cost', formatUsd(m.costUsd) + (m.partsWithoutPrice.length ? ` without ${m.partsWithoutPrice.length} unpriced parts` : '')],
  ]
}
