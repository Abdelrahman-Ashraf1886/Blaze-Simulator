import { Circle, CircleAlert, CircleCheck, CircleMinus, CircleX, LoaderCircle } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import type { AssemblyDocument, Project, ScenarioRunOutput } from '../../../electron/ipc/contract'
import { Loading, LoadingPage } from '@/components/loading'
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
import { scenarioRunKey, scenariosBusy, useScenarioRuns, type Batch, type RunState } from '@/stores/scenario-runs'
import { readDetailedPhysics, readRecordRuns } from '@/lib/prefs'
import { useSystem } from '@/stores/system'
import type { TuningOverrides } from '../../domain/controller-params'
import type { BuiltinScenarioName } from '../../../electron/main/engine/protocol'
import { useTerrainGrid } from '../workshop/environment/terrain-preview'
import { buildFrame } from '@/three/frame-geometry'
import { useAssembly } from '../workshop/assembly-store'
import { useAssets } from '../workshop/asset-store'
import { useComponentIndex } from '../workshop/component-index'
import { damageForFlight } from '../flight/EngineFlightSource'
import { flightFieldPath, focusWhenPresent, useFollow } from '../flight/field-links'
import { airDensityFor, conditionsOf, enginePayload, flightGate, terrainLandingWarning, type FlightBlocker, type FlightConditions, type FlightLink, type PayloadResult } from '../flight/readiness'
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
        {error ? <EmptyState>{error}</EmptyState> : projects.length === 0 ? <EmptyState>{loading ? <Loading /> : 'No projects yet. Create one on the Dashboard.'}</EmptyState> :
          <ul className="border-t border-line">{projects.map((p) => <li key={p.id} className="border-b border-line/60"><Link to={`/scenarios/${p.id}`} className="block py-2 text-body hover:text-accent">{p.name}</Link></li>)}</ul>}
      </Section>
    </div>
  </>
  const project = projects.find((p) => p.id === projectId)
  if (!project) return <>
    <PageHeader title="Scenarios" />
    <div className="px-6 pt-5"><EmptyState>{error ?? (loading ? <Loading /> : 'This project no longer exists.')}</EmptyState></div>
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
    {error || assemblyError ? <div className="px-6 pt-5"><EmptyState>{error ?? assemblyError}</EmptyState></div> : <LoadingPage>Loading build…</LoadingPage>}
  </>
  return <Scenarios project={project} doc={doc} />
}

const NO_RUNS: Partial<Record<BuiltinScenarioName, { key: string; state: RunState }>> = {}

function Scenarios({ project, doc }: { project: Project; doc: AssemblyDocument }) {
  const components = useComponentIndex()
  const assets = useAssets((s) => s.assets)
  const engineState = useSystem((s) => s.engine?.state)
  const follow = useFollow(project.id)
  const geo = useMemo(() => buildFrame(project.frameType, doc.frame, doc.motors), [doc, project.frameType])
  const conditions = conditionsOf(doc)
  const terrainId = doc.environment?.terrain?.assetId ?? undefined
  const terrain = useTerrainGrid(terrainId)
  const [detailed] = useState(readDetailedPhysics)
  const payload = useMemo(() => enginePayload(doc, geo, components, assets, { terrain }, detailed), [doc, geo, components, assets, terrain, detailed])
  const gate = useMemo(() => flightGate(payload, conditions), [payload, conditions])
  const damage = useMemo(() => damageForFlight(doc, geo, components, assets), [doc, geo, components, assets])
  const landingWarning = useMemo(() => terrainLandingWarning(payload), [payload])
  const engineBlock = engineState === 'connected' ? null : 'The engine is not connected.'
  const entries = useScenarioRuns((s) => s.projects[project.id]?.entries ?? NO_ENTRIES)
  const stored = useScenarioRuns((s) => s.projects[project.id]?.runs ?? NO_RUNS)
  const batch = useScenarioRuns((s) => s.projects[project.id]?.batch ?? null)
  const busy = useScenarioRuns(scenariosBusy)
  // The last saved tuning read; null until it has been read, or when the read failed.
  const [tuning, setTuning] = useState<TuningOverrides | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    void getApi().tuning.get(project.id).then((r) => { if (alive.current && r.ok) setTuning(r.data.overrides) }).catch(() => {})
    return () => {
      alive.current = false
      useScenarioRuns.getState().stop(project.id)
    }
  }, [project.id])

  // A result belongs to everything it was flown with: once any of that changes, it is not shown.
  const keys = useMemo(() => new Map(BUILTINS.map((info) =>
    [info.name, tuning === null ? '' : scenarioRunKey(gate, terrainId, damage, tuning, info, entries) ?? ''])), [gate, terrainId, damage, tuning, entries])
  const visible = (name: BuiltinScenarioName): RunState | undefined => {
    const run = stored[name]
    // An empty key: it failed before the inputs were known, so there is nothing to compare.
    return run && (run.state.status === 'running' || run.key === '' || run.key === keys.get(name)) ? run.state : undefined
  }
  const loaded = tuning !== null && (terrainId === undefined || terrain !== undefined)
  const stale = loaded && BUILTINS.some(({ name }) => stored[name] !== undefined && visible(name) === undefined)

  const canRun = (info: BuiltinInfo) => scenarioRunInput(gate, info, entries) !== null && engineBlock === null
  const runBlock = engineBlock ?? (gate.ok ? null : 'Enter the missing values first (Conditions).')

  const runOne = async (info: BuiltinInfo) => {
    // Read at run time: an entry may have changed while a batch was on an earlier scenario.
    const now = useScenarioRuns.getState().projects[project.id]?.entries ?? NO_ENTRIES
    if (scenarioRunInput(gate, info, now) === null || engineBlock !== null) return
    let key = ''
    const set = (state: RunState) => useScenarioRuns.getState().setRun(project.id, info.name, { key, state })
    set({ status: 'running' })
    try {
      // A saved THR_MDL_FAC wins over the build's derived factor (P5-D4); read when flown.
      const saved = await getApi().tuning.get(project.id)
      if (alive.current) setTuning(saved.ok ? saved.data.overrides : null)
      if (!saved.ok) {
        set({ status: 'error', message: `Saved tuning: ${saved.error.message}` })
        return
      }
      key = scenarioRunKey(gate, terrainId, damage, saved.data.overrides, info, now) ?? ''
      const input = scenarioRunInput(gate, info, now, saved.data.overrides)!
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
  const runAll = () => {
    const names = BUILTINS.filter(canRun).map((info) => info.name)
    return useScenarioRuns.getState().runBatch(project.id, names, BUILTINS.length - names.length,
      (name) => runOne(BUILTINS.find((info) => info.name === name)!))
  }
  const queueState = (name: BuiltinScenarioName): QueueState | undefined => {
    if (!batch || stored[name]) return undefined
    const i = batch.names.indexOf(name)
    if (i < 0) return 'skipped'
    if (i < batch.current) return 'not-run'
    return batch.status === 'running' ? 'waiting' : 'not-run'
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
          <Progress batch={batch} runs={stored} stale={stale} onStop={() => useScenarioRuns.getState().stop(project.id)} />
          <ul className="border-t border-line" data-testid="scenario-list">
            {BUILTINS.map((info) => (
              <ScenarioCard
                key={info.name}
                info={info}
                entries={entries}
                onEntries={(patch) => useScenarioRuns.getState().setEntries(project.id, patch)}
                payload={payload}
                landingWarning={info.projectInput === 'terrain' ? landingWarning : undefined}
                run={visible(info.name)}
                queue={queueState(info.name)}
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

type QueueState = 'waiting' | 'not-run' | 'skipped'

/** The "Run all" line above the list, and the note that kept results no longer match the build. */
function Progress({ batch, runs, stale, onStop }: {
  batch: Batch | null
  runs: Partial<Record<BuiltinScenarioName, { state: RunState }>>
  stale: boolean
  onStop: () => void
}) {
  const running = batch?.status === 'running' || batch?.status === 'stopping'
  const total = batch?.names.length ?? 0
  const done = batch?.current ?? 0
  const count = { passed: 0, failed: 0, broken: 0 }
  for (const name of batch?.names.slice(0, done) ?? []) {
    const state = runs[name]?.state
    if (state?.status === 'done') count[state.result.report.passed ? 'passed' : 'failed']++
    else if (state?.status !== 'running') count.broken++
  }
  const current = running ? BUILTINS.find((info) => info.name === batch.names[done]) : undefined
  return (
    <div className={cn((batch || stale) && 'border-t border-line py-2')}>
      <div data-testid={batch ? 'scenario-progress' : undefined}>
        {batch && <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <p className="text-label text-fg-muted" aria-live="polite">
            {running ? <>
              <span className="num text-fg">Running {Math.min(done + 1, total)} of {total}</span>
              {current && <> · {current.title}</>}
            </> : <>
              <span className="text-fg">{batch.status === 'finished' ? 'Finished' : `Stopped after ${done} of ${total}`}</span>
              {' · '}<span className="text-ok">{count.passed} passed</span>
              {count.failed > 0 && <> · <span className="text-fault">{count.failed} failed</span></>}
              {count.broken > 0 && <> · <span className="text-fault">{count.broken} did not run</span></>}
              {batch.skipped > 0 && <> · <span className="text-warn">{batch.skipped} skipped</span></>}
              {done < total && <> · {total - done} not run</>}
            </>}
          </p>
          {running && <Button size="sm" data-testid="scenario-stop" disabled={batch.status === 'stopping'} onClick={onStop}>
            {batch.status === 'stopping' ? 'Stopping after this one…' : 'Stop after this one'}
          </Button>}
        </div>}
        {running && <div className="mt-2 h-1 overflow-hidden rounded-sm bg-raised" role="progressbar" aria-label="Run all progress"
          aria-valuemin={0} aria-valuenow={done} aria-valuemax={total} aria-valuetext={`${done} of ${total} done`}>
          <div className="h-full bg-accent motion-safe:transition-[width]" style={{ width: `${(done / total) * 100}%` }} />
        </div>}
      </div>
      <div aria-live="polite">
        {stale && <div className={cn('text-label', batch && 'mt-2')} data-testid="scenario-stale">
          <p className="text-warn">Build or conditions changed since these runs</p>
          <p className="text-fg-subtle">Run again to see results for the current build.</p>
        </div>}
      </div>
    </div>
  )
}

const ROW_STATES = {
  passed: { Icon: CircleCheck, word: 'Passed', tone: 'text-ok' },
  failed: { Icon: CircleX, word: 'Failed', tone: 'text-fault' },
  error: { Icon: CircleX, word: 'Did not run', tone: 'text-fault' },
  running: { Icon: LoaderCircle, word: 'Running', tone: 'text-accent motion-safe:animate-spin' },
  waiting: { Icon: Circle, word: 'Waiting', tone: 'text-fg-subtle' },
  'not-run': { Icon: CircleMinus, word: 'Not run', tone: 'text-fg-subtle' },
  skipped: { Icon: CircleMinus, word: 'Skipped', tone: 'text-warn' },
}

const MASS_UNIT = 'g'
const OFFSET_UNIT = 'mm'
const show = (v: number | null, unit: 'g' | 'mm') => (v === null ? '' : String(Math.round(fromSI(v, unit) * 1e6) / 1e6))

export function ScenarioCard({ info, entries, onEntries, payload, landingWarning, run, runnable, busy, runBlock, projectId, onRun, queue }: {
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
  queue?: QueueState
}) {
  const result = run?.status === 'done' ? run.result : undefined
  const passed = result?.report.passed
  const state = run?.status === 'done' ? (passed ? 'passed' : 'failed') : run?.status ?? queue
  const rowState = state && ROW_STATES[state]
  // Failed runs start open. A choice belongs to one result, so a new run starts afresh.
  const [toggled, setToggled] = useState<{ result: ScenarioRunOutput; open: boolean } | null>(null)
  const open = toggled && toggled.result === result ? toggled.open : passed === false
  const detailsId = `scenario-details-${info.name}`
  const rows = result ? checkRows(result.report) : []
  const failedChecks = rows.filter((row) => !row.passed).length
  const need = missingEntry(info, entries) ?? missingProjectInput(info, payload)
  const projectInput = info.projectInput && PROJECT_INPUTS[info.projectInput]
  const vehicle = payload.ok ? payload.payload.vehicle : null
  const arm = vehicle ? Math.max(...vehicle.motors.map((m) => Math.abs(m.position[0]))) : null
  return (
    <li className="border-b border-line/60 py-2.5" data-testid={`scenario-${info.name}`}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1.5 @min-[880px]:grid-cols-[minmax(0,1.05fr)_minmax(300px,1.35fr)_minmax(0,1fr)_5rem]">
        <div className="flex min-w-0 items-center gap-1.5 @min-[880px]:min-h-7">
          <span className="flex size-4 shrink-0 items-center">
            {rowState && <>
              <rowState.Icon className={cn('size-4', rowState.tone)} aria-hidden />
              <span className="sr-only">{rowState.word}</span>
            </>}
          </span>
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
          {result && <div className="flex flex-wrap items-baseline gap-x-3">
            <p className={cn('text-body font-medium', passed ? 'text-ok' : 'text-fault')} data-testid={`scenario-verdict-${info.name}`} data-passed={passed}>
              {passed ? (info.expectsFailure ? 'Pass: the predicted failure happened' : 'Pass') : 'Fail'}
            </p>
            <button type="button" className={cn(proseLink, 'text-label')} data-testid={`scenario-toggle-${info.name}`}
              aria-expanded={open} aria-controls={detailsId} onClick={() => setToggled({ result, open: !open })}>
              {open ? 'Hide checks' : 'Checks'}
            </button>
            {!passed && failedChecks > 0 && <p className="w-full text-label text-fg-muted">{failedChecks} of {rows.length} checks failed</p>}
          </div>}
          {(state === 'running' || state === 'waiting' || state === 'not-run') && <p className="text-label text-fg-muted">{ROW_STATES[state].word}</p>}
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
      {result && <>
        {result.recordingError && <p role="alert" className="mt-2 text-label text-fault">Recording stopped: {result.recordingError}</p>}
        {result.report.endReason !== 'duration' && (
          <p className="mt-2 text-label text-warn">The run stopped early at your battery cut-off, so it did not pass; checks that were not reached have no value.</p>
        )}
        <div id={detailsId} hidden={!open}>
          <Result info={info} result={result} />
        </div>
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
  return (
    <div className="mt-3" data-testid={`scenario-result-${info.name}`}>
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
