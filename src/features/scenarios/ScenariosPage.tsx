import { CircleAlert, CircleCheck, CircleX } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import type { AssemblyDocument, Project, ScenarioRunOutput } from '../../../electron/ipc/contract'
import { NumberField, numberParser } from '@/components/number-field'
import { PageHeader } from '@/components/page-header'
import { ReadyLine } from '@/components/ready-line'
import { EmptyState, Section } from '@/components/section'
import { Button, proseLink } from '@/components/ui/button'
import { HelpTip } from '@/components/ui/help-tip'
import { fromSI, toSI } from '@/domain/units'
import { cn } from '@/lib/utils'
import { getApi } from '@/services/api'
import { useComponents } from '@/stores/components'
import { useProjects } from '@/stores/projects'
import { readDetailedPhysics, readRecordRuns } from '@/lib/prefs'
import { useSystem } from '@/stores/system'
import { useTerrainGrid } from '../workshop/environment/terrain-preview'
import { buildFrame } from '@/three/frame-geometry'
import { useAssembly } from '../workshop/assembly-store'
import { useAssets } from '../workshop/asset-store'
import { useComponentIndex } from '../workshop/component-index'
import { damageForFlight } from '../flight/EngineFlightSource'
import { flightFieldPath, focusWhenPresent, useFollow } from '../flight/field-links'
import { airDensityFor, conditionsOf, enginePayload, flightGate, terrainLandingWarning, type FlightBlocker, type FlightConditions, type FlightGate, type FlightLink, type PayloadResult } from '../flight/readiness'
import { SensorNotice } from '../flight/sensors/SensorSection'
import { checkRows, fmt, modificationRows, summaryRows } from './report'
import { BUILTINS, missingEntry, missingProjectInput, NO_ENTRIES, PROJECT_INPUTS, scenarioRunInput, type BuiltinInfo, type ScenarioEntries } from './scenarios'

export default function ScenariosPage() {
  const { projectId } = useParams()
  const projects = useProjects((s) => s.projects)
  const loading = useProjects((s) => s.loading)
  const error = useProjects((s) => s.error)
  useEffect(() => { void useProjects.getState().load() }, [])
  if (!projectId) return <>
    <PageHeader title="Scenarios" />
    <div className="mx-auto w-full max-w-[1600px] px-6 pb-10 pt-5">
      <Section title="Open a project" count={projects.length}>
        {error ? <EmptyState>{error}</EmptyState> : projects.length === 0 ? <EmptyState>{loading ? 'Loading…' : 'No projects yet. Create one on the Dashboard.'}</EmptyState> :
          <ul className="border-t border-line">{projects.map((p) => <li key={p.id} className="border-b border-line/60"><Link to={`/scenarios/${p.id}`} className="block py-2 text-body hover:text-accent">{p.name}</Link></li>)}</ul>}
      </Section>
    </div>
  </>
  const project = projects.find((p) => p.id === projectId)
  if (!project) return <>
    <PageHeader title="Scenarios" />
    <div className="px-6 pt-5"><EmptyState>{error ?? (loading ? 'Loading…' : 'This project no longer exists.')}</EmptyState></div>
  </>
  return <LoadScenarios key={project.id} project={project} />
}

function LoadScenarios({ project }: { project: Project }) {
  const doc = useAssembly((s) => s.projectId === project.id ? s.doc : null)
  const assemblyError = useAssembly((s) => s.error)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    const load = async () => {
      // Preserve pending workshop edits before switching the shared assembly store.
      await useAssembly.getState().flush()
      if (useAssembly.getState().projectId !== project.id || !useAssembly.getState().doc) await useAssembly.getState().load(project.id)
      await Promise.all([useComponents.getState().load(), useAssets.getState().load()])
      if (useComponents.getState().error) throw new Error(useComponents.getState().error!)
      if (alive) setReady(true)
    }
    void load().catch((e: unknown) => { if (alive) setError((e as Error).message) })
    return () => { alive = false }
  }, [project.id])
  if (error || assemblyError || !ready || !doc) return <>
    <PageHeader title={`${project.name} · Scenarios`} />
    <div className="px-6 pt-5"><EmptyState>{error ?? assemblyError ?? 'Loading build…'}</EmptyState></div>
  </>
  return <Scenarios project={project} doc={doc} />
}

const NO_RUNS: Record<string, RunState> = {}
type RunState = { status: 'running' } | { status: 'done'; result: ScenarioRunOutput } | { status: 'error'; message: string }

function Scenarios({ project, doc }: { project: Project; doc: AssemblyDocument }) {
  const components = useComponentIndex()
  const assets = useAssets((s) => s.assets)
  const engineState = useSystem((s) => s.engine?.state)
  const follow = useFollow(project.id)
  const geo = useMemo(() => buildFrame(project.frameType, doc.frame, doc.motors), [doc, project.frameType])
  const conditions = conditionsOf(doc)
  const terrainId = doc.environment?.terrain?.assetId
  const terrain = useTerrainGrid(terrainId)
  const [detailed] = useState(readDetailedPhysics)
  const payload = useMemo(() => enginePayload(doc, geo, components, assets, { terrain }, detailed), [doc, geo, components, assets, terrain, detailed])
  const gate = useMemo(() => flightGate(payload, conditions), [payload, conditions])
  const landingWarning = useMemo(() => terrainLandingWarning(payload), [payload])
  const engineBlock = engineState === 'connected' ? null : 'The engine is not connected.'
  const [entries, setEntries] = useState<ScenarioEntries>(NO_ENTRIES)
  // A result belongs to the build and conditions it was flown with (`gate`): once they change, it is not shown.
  const [flown, setFlown] = useState<{ gate: FlightGate | null; byName: Record<string, RunState> }>({ gate: null, byName: {} })
  const runs = flown.gate === gate ? flown.byName : NO_RUNS
  const [runningAll, setRunningAll] = useState(false)
  const alive = useRef(true)
  const current = useRef(gate)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => { current.current = gate }, [gate])

  const busy = runningAll || Object.values(runs).some((r) => r.status === 'running')
  const canRun = (info: BuiltinInfo) => scenarioRunInput(gate, info, entries) !== null && engineBlock === null
  const runBlock = engineBlock ?? (gate.ok ? null : 'Enter the missing values first (Conditions).')

  const runOne = async (info: BuiltinInfo) => {
    if (!canRun(info)) return
    const set = (state: RunState) => {
      if (alive.current && current.current === gate) setFlown((prev) => ({ gate, byName: { ...(prev.gate === gate ? prev.byName : {}), [info.name]: state } }))
    }
    set({ status: 'running' })
    try {
      // A saved THR_MDL_FAC wins over the build's derived factor (P5-D4); read when flown.
      const tuning = await getApi().tuning.get(project.id)
      if (!tuning.ok) {
        set({ status: 'error', message: `Saved tuning: ${tuning.error.message}` })
        return
      }
      const input = scenarioRunInput(gate, info, entries, tuning.data.overrides)
      if (!input) return
      const damage = damageForFlight(doc, geo, components, assets)
      const r = await getApi().engine.scenarioRun({
        ...input,
        config: damage === undefined ? input.config : { ...input.config, damage },
        ...(readRecordRuns() ? { recording: { projectId: project.id, title: info.title } } : {}),
      })
      set(r.ok ? { status: 'done', result: r.data } : { status: 'error', message: r.error.message })
    } catch (e) {
      set({ status: 'error', message: (e as Error).message })
    }
  }
  const runAll = async () => {
    setRunningAll(true)
    try {
      for (const info of BUILTINS) if (alive.current && canRun(info)) await runOne(info)
    } finally {
      if (alive.current) setRunningAll(false)
    }
  }

  const blockers = gate.ok ? [] : gate.blockers
  return (
    <div data-testid="scenarios-page">
      <PageHeader
        title={`${project.name} · Scenarios`}
        actions={
          <>
            <HelpTip topic="Scenarios">
              Scripted runs use the build’s motors, battery and body drag with PX4 controller settings. Hover, payload, offset and wind scenarios start in free space. Takeoff and landing use the project’s ground plane or terrain, where enabled ground effect can act.
            </HelpTip>
            <Link className="text-label text-accent underline-offset-2 hover:underline focus:underline" to={`/flight/${project.id}`}>Flight Simulator</Link>
            <Link className="text-label text-accent underline-offset-2 hover:underline focus:underline" to={`/workshop/${project.id}`}>Workshop</Link>
            <Button size="sm" variant="primary" data-testid="scenario-run-all" disabled={busy}
              disabledReason={busy ? null : runBlock ?? (BUILTINS.some(canRun) ? null : 'No scenario has every value it needs.')} onClick={() => void runAll()}>
              Run all
            </Button>
          </>
        }
      />
      <div className="mx-auto w-full max-w-[1600px] space-y-6 px-6 pb-10 pt-5 *:max-w-[1100px]">
        <Conditions conditions={conditions} gateOk={gate.ok} blockers={blockers} engineBlock={engineBlock} follow={follow} projectId={project.id} />
        <Section title="Built-in scenarios" count={BUILTINS.length}>
          <ul className="border-t border-line" data-testid="scenario-list">
            {BUILTINS.map((info) => (
              <ScenarioCard
                key={info.name}
                info={info}
                entries={entries}
                onEntries={(patch) => setEntries((e) => ({ ...e, ...patch }))}
                payload={payload}
                landingWarning={info.projectInput === 'terrain' ? landingWarning : undefined}
                run={runs[info.name]}
                runnable={canRun(info)}
                busy={busy}
                runBlock={runBlock}
                projectId={project.id}
                onRun={() => void runOne(info)}
              />
            ))}
          </ul>
        </Section>
      </div>
    </div>
  )
}

/** The flight conditions in use (read-only here), and until the build can fly, the checklist of what is missing. */
function Conditions({ conditions: c, gateOk, blockers, engineBlock, follow, projectId }: {
  conditions: FlightConditions
  gateOk: boolean
  blockers: readonly FlightBlocker[]
  engineBlock: string | null
  follow: (link: FlightLink) => void
  projectId: string
}) {
  const conditionsSummary = c.ambientAltitudeM !== null && (
    <p className={cn('text-label text-fg-muted', !gateOk && 'border-t border-line py-2')} data-testid="scenarios-conditions">
      Air density {airDensityFor(c.ambientAltitudeM, c.temperatureC).toFixed(3)} kg/m³ at {c.ambientAltitudeM} m
      {c.temperatureC === null ? ' (standard atmosphere)' : `, ${c.temperatureC} °C`}
      {c.cutoffValue !== null && <> · battery cut-off at {c.cutoffValue} {c.cutoffType === 'voltageV' ? 'V' : 'mAh'}</>}
      {' · '}
      <Link className={proseLink} to={`/flight/${projectId}`}>Change under Flight setup</Link>
    </p>
  )
  return (
    <Section title="Conditions" count={blockers.length || undefined}>
      <SensorNotice mode={c.sensors?.mode} />
      {gateOk ? (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line py-2">
          <ReadyLine ok testId="scenarios-ready" detail="Ready to fly: every value the simulation needs is stated or entered.">
            Ready to fly
          </ReadyLine>
          {conditionsSummary}
        </div>
      ) : (
        <>
          {conditionsSummary}
          <div data-testid="scenarios-blockers">
            <p className="border-t border-line pt-2 text-label leading-relaxed text-fg-subtle">
              Resolve these items before running a scenario.
            </p>
            <ul className="mt-1 border-t border-line">
              {blockers.map((item) => {
                const body = (
                  <>
                    <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden />
                    <span className="min-w-0">
                      <span className="block text-fg">{item.label}</span>
                      <span className="block text-label text-fg-subtle">{item.detail}</span>
                    </span>
                  </>
                )
                const cls = 'flex w-full gap-2 py-1.5 text-left text-label leading-snug'
                return (
                  <li key={item.id} data-testid="scenarios-blocker" data-item={item.id} className="border-b border-line/60">
                    {item.link ? (
                      <button type="button" className={cn(cls, 'hover:bg-hover/50')} onClick={() => follow(item.link!)} title="Go to the field">{body}</button>
                    ) : (
                      <div className={cls}>{body}</div>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        </>
      )}
      {engineBlock && <p className="mt-2 text-label text-warn" data-testid="scenarios-engine-block">{engineBlock}</p>}
    </Section>
  )
}

const MASS_UNIT = 'g'
const OFFSET_UNIT = 'mm'
const show = (v: number | null, unit: 'g' | 'mm') => (v === null ? '' : String(Math.round(fromSI(v, unit) * 1e6) / 1e6))

export function ScenarioCard({ info, entries, onEntries, payload, landingWarning, run, runnable, busy, runBlock, projectId, onRun }: {
  info: BuiltinInfo
  entries: ScenarioEntries
  onEntries: (patch: Partial<ScenarioEntries>) => void
  payload: PayloadResult
  landingWarning: string | undefined
  run: RunState | undefined
  runnable: boolean
  busy: boolean
  runBlock: string | null
  projectId: string
  onRun: () => void
}) {
  const need = missingEntry(info, entries) ?? missingProjectInput(info, payload)
  const projectInput = info.projectInput && PROJECT_INPUTS[info.projectInput]
  const vehicle = payload.ok ? payload.payload.vehicle : null
  const arm = vehicle ? Math.max(...vehicle.motors.map((m) => Math.abs(m.position[0]))) : null
  return (
    <li className="border-b border-line/60 py-2.5" data-testid={`scenario-${info.name}`}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1.5 @min-[880px]:grid-cols-[minmax(0,1.05fr)_minmax(300px,1.35fr)_minmax(0,1fr)_5rem]">
        <div className="flex min-w-0 items-center gap-1.5 @min-[880px]:min-h-7">
          <h3 className="text-body font-medium">{info.title}</h3>
          <HelpTip topic={info.title}>
            <div className="space-y-1.5">
              <p className="num text-caption text-fg-subtle">{info.name}</p>
              <p>{info.tests}</p>
              {info.expectsFailure && <p>This scenario passes when the vehicle fails the way the engine predicts; a pass is not a flight that holds.</p>}
            </div>
          </HelpTip>
        </div>
        <div className="col-span-full min-w-0 empty:hidden @min-[880px]:col-span-1 @min-[880px]:empty:block">
          {info.entry === 'payloadMassKg' && (
            <div className="max-w-[420px]">
              <div className="-my-1">
                <NumberField
                  key={`mass:${entries.payloadMassKg}`}
                  id="scenario-payload-mass"
                  label="Payload mass"
                  unit={MASS_UNIT}
                  placeholder="not set"
                  initial={show(entries.payloadMassKg, MASS_UNIT)}
                  parse={(text) => text.trim() === '' ? { ok: true, value: null } : mapOk(numberParser(1, 100_000, MASS_UNIT, 1)(text), (g) => toSI(g, MASS_UNIT))}
                  onCommit={(v) => onEntries({ payloadMassKg: v })}
                />
              </div>
              {vehicle && <p className="mt-1 text-caption text-fg-subtle">The build weighs {fmt(vehicle.totalMassKg * 1000)} g.</p>}
            </div>
          )}
          {info.entry === 'comOffsetM' && (
            <div className="max-w-[420px]">
              <div className="-my-1">
                <NumberField
                  key={`offset:${entries.comOffsetM}`}
                  id="scenario-com-offset"
                  label="Centre-of-mass offset (forward)"
                  unit={OFFSET_UNIT}
                  placeholder="not set"
                  initial={show(entries.comOffsetM, OFFSET_UNIT)}
                  parse={(text) => text.trim() === '' ? { ok: true, value: null } : mapOk(numberParser(-1000, 1000, OFFSET_UNIT, 0.1)(text), (v) => toSI(v, OFFSET_UNIT))}
                  onCommit={(v) => onEntries({ comOffsetM: v })}
                />
              </div>
              {arm !== null && <p className="mt-1 text-caption text-fg-subtle">The outermost motor is {fmt(arm * 1000)} mm from the body origin along the forward axis.</p>}
            </div>
          )}
          {projectInput && (
            <div className="@min-[880px]:flex @min-[880px]:min-h-7 @min-[880px]:items-center">
              <Link className="text-label text-accent underline-offset-2 hover:underline focus:underline"
                to={projectInput.link.to === 'flight-field' ? flightFieldPath(projectId, projectInput.link.elementId) : `/workshop/${projectId}`}
                onClick={projectInput.link.to === 'environment' ? () => focusWhenPresent(projectInput.link.elementId) : undefined}>
                {projectInput.link.to === 'flight-field' ? 'Flight setup' : 'Workshop environment'} · {projectInput.label}
              </Link>
            </div>
          )}
        </div>
        <div className="col-span-full min-w-0 space-y-1 empty:hidden @min-[880px]:col-span-1 @min-[880px]:pt-1 @min-[880px]:empty:block">
          {info.expectsFailure && (
            <span className="inline-block rounded-sm bg-raised px-1.5 py-0.5 text-caption text-fg-muted">
              Passes when it fails
            </span>
          )}
          {need && <p className="text-label text-warn" data-testid={`scenario-need-${info.name}`}>{need}</p>}
        </div>
        <div className="col-start-2 row-start-1 flex justify-end @min-[880px]:col-start-4 @min-[880px]:row-start-1">
          <Button size="sm" data-testid={`scenario-run-${info.name}`} disabled={!runnable || busy} disabledReason={busy ? null : runBlock ?? need} onClick={onRun}>
            {run?.status === 'running' ? 'Running…' : 'Run'}
          </Button>
        </div>
      </div>
      {landingWarning && <p role="status" className="mt-2 text-label text-warn" data-testid="scenario-terrain-landing-warning">{landingWarning}</p>}
      {run?.status === 'error' && <p role="alert" className="mt-2 text-label text-fault" data-testid={`scenario-error-${info.name}`}>The engine did not run this scenario: {run.message}</p>}
      {run?.status === 'done' && <>
        {run.result.recordingError && <p role="alert" className="mt-2 text-label text-fault">Recording stopped: {run.result.recordingError}</p>}
        <Result info={info} result={run.result} />
      </>}
    </li>
  )
}

function mapOk<T, U>(r: { ok: true; value: T } | { ok: false; message: string }, f: (v: T) => U): { ok: true; value: U } | { ok: false; message: string } {
  return r.ok ? { ok: true, value: f(r.value) } : r
}

function Result({ info, result }: { info: BuiltinInfo; result: ScenarioRunOutput }) {
  const { report, scenario } = result
  const rows = checkRows(report)
  const changed = modificationRows(scenario)
  const passed = report.passed
  const Icon = passed ? CircleCheck : CircleX
  return (
    <div className="mt-3" data-testid={`scenario-result-${info.name}`}>
      <p className={cn('flex items-center gap-2 text-body font-medium', passed ? 'text-ok' : 'text-fault')} data-testid={`scenario-verdict-${info.name}`} data-passed={passed}>
        <Icon className="size-4" aria-hidden />
        {passed ? (info.expectsFailure ? 'Pass: the predicted failure happened' : 'Pass') : 'Fail'}
      </p>
      {report.endReason !== 'duration' && (
        <p className="mt-1 text-label text-warn">The run stopped early at your battery cut-off, so it did not pass; checks that were not reached have no value.</p>
      )}
      {changed.length > 0 && (
        <ul className="mt-2 text-label text-fg-muted" data-testid={`scenario-changes-${info.name}`}>
          {changed.map((line) => <li key={line}>{line}</li>)}
        </ul>
      )}
      {rows.length > 0 && <table className="mt-2 w-full border-t border-line text-label" data-testid={`scenario-checks-${info.name}`}>
        <thead className="text-left text-caption text-fg-subtle">
          <tr><th className="py-1.5 pr-3 font-normal">Check</th><th className="py-1.5 pr-3 font-normal">Measured</th><th className="py-1.5 pr-3 font-normal">Limit</th><th className="py-1.5 font-normal">Result</th></tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="border-t border-line/60 align-top" data-testid={`scenario-check-${info.name}`} data-passed={row.passed}>
              <td className="py-1.5 pr-3 text-fg">{row.label}</td>
              <td className="num py-1.5 pr-3">{row.measured}</td>
              <td className="num py-1.5 pr-3 text-fg-muted">{row.limit}</td>
              <td className={cn('py-1.5', row.passed ? 'text-ok' : 'text-fault')}>{row.passed ? 'Pass' : 'Fail'}</td>
            </tr>
          ))}
        </tbody>
      </table>}
      <dl className="mt-3 border-t border-line pt-1" data-testid={`scenario-summary-${info.name}`}>
        {summaryRows(report).map((row) => (
          <div key={row.label} className="flex min-w-0 items-baseline justify-between gap-4 py-1">
            <dt className="shrink-0 text-label text-fg-muted">{row.label}</dt>
            <dd className="num min-w-0 break-words text-right text-fg">{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
