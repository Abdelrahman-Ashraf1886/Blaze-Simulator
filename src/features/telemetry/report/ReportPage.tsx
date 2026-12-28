import { useEffect, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { recordingIdSchema } from '../../../../electron/ipc/schemas'
import printWordmark from '@/assets/vinci-print.svg'
import { LoadingPage } from '@/components/loading'
import { PageHeader } from '@/components/page-header'
import { Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import { HelpTip } from '@/components/ui/help-tip'
import { readReport, type ReportData } from './report-data'
import { ReportBuild } from './ReportBuild'
import { ReportConditions, ReportModelLimits } from './ReportConditions'
import { Facts, Value, quantity, reportNumber } from './ReportFacts'
import { ReportGraphs } from './ReportGraphs'
import { ReportMetrics } from './ReportMetrics'
import { damageLimitRows, damageReportRows, impactReportRows, reportPartNames } from '../../flight/damage-notes'
import './report.css'

function ReportSection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="report-section" aria-label={title}><h2>{title}</h2>{children}</section>
}

function ReportDisclosure({ title, id, summary, children }: {
  title: string; id: string; summary: string; children: ReactNode
}) {
  return <>
    <Section title={title} className="report-section report-disclosure report-screen-only" collapsible defaultOpen={false}
      persistKey={`report.${id}`} summary={<span className="report-muted">{summary}</span>}>
      {children}
    </Section>
    <div className="report-print-only"><ReportSection title={title}>{children}</ReportSection></div>
  </>
}

const reportHelp = 'Build, conditions and controller settings come from the requests sent to the engine when this run was recorded. Metrics and graphs use the saved samples.'

function ReportController({ recorded }: { recorded: ReportData['recorded'] }) {
  const { config, controllerMode, gains, requestKind } = recorded
  if (!config) return recorded.startLine ? <p>The start request could not be interpreted.</p>
    : <Facts rows={[['Controller', undefined]]} />
  // engine.rs:573–607 resolves mixer overrides and defaults FlightLoop airmode to off.
  // engine.rs:645–658 resolves the thrust factor, defaulting to the linear model.
  // PX4 v1.13.3 lib/mixer_module/params.c:13–18 gives MC_AIRMODE's labels.
  const flightLoop = controllerMode?.startsWith('FlightLoop')
  const airmode = recorded.airmode ?? (flightLoop ? gains?.MC_AIRMODE ?? 0 : 'Does not apply')
  const mode = controllerMode?.replace('FlightLoop · ', 'Flight loop · ')
  const knownMode = requestKind !== 'flight' || mode === 'Attitude hold' ||
    ['rates', 'stabilized', 'altitude', 'position'].some((name) => mode === 'Flight loop · ' + name)
  return <>
    <Facts rows={[
      ['Mode at start', knownMode && mode ? mode : config.controller ?? 'Missing from request'],
      ['Airmode', airmode === 0 ? 'Disabled' : airmode === 1 ? 'Roll and pitch' : airmode === 2 ? 'Roll, pitch and yaw' : airmode],
      ['Thrust model factor', recorded.thrustFactor ?? (controllerMode ? '0 (linear)' : 'Unavailable')],
    ]} />
    <h3>Gain overrides</h3>
    {gains && Object.keys(gains).length ? <Facts rows={Object.entries(gains)} />
      : config.gains === undefined || gains ? <p className="report-muted">None</p> : <Value value={config.gains} />}
  </>
}

function vehiclePartList(value: unknown): { partId: string }[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) =>
    entry && typeof entry === 'object' && typeof (entry as { partId?: unknown }).partId === 'string'
      ? [{ partId: (entry as { partId: string }).partId }]
      : [],
  )
}

function ReportCollisionsAndDamage({ data }: { data: ReportData }) {
  const contacts = data.contacts ?? []
  const damage = data.damage ?? []
  const { recorded } = data
  const damageConfig = recorded.damageConfig
  const vehicle = recorded.vehicle
  const motors = vehiclePartList(vehicle?.motors)
  const parts = vehiclePartList(vehicle?.parts)
  const totalMassKg = typeof vehicle?.totalMassKg === 'number' ? vehicle.totalMassKg : undefined
  const names = reportPartNames({ motors, parts }, damageConfig)
  const motorIndices = new Map<string, number>()
  motors.forEach((m, i) => motorIndices.set(m.partId, i))
  for (const prop of damageConfig?.propellers ?? []) motorIndices.set(prop.partId, prop.motorIndex)
  for (const arm of damageConfig?.arms ?? []) motorIndices.set(arm.partId, arm.motorIndex)

  const impacts = impactReportRows(contacts, damage, names, totalMassKg)
  const events = damageReportRows(damage, damageConfig, names, motorIndices)
  const limits = damageLimitRows(damageConfig, names)

  return (
    <div data-testid="report-collisions-damage">
      {impacts.length > 0 && (
        <table className="report-table" data-testid="report-impacts">
          <caption>Impacts</caption>
          <thead>
            <tr>
              {['Part', 'Partner', 'Time', 'Speed', 'Impulse', 'Energy lost', 'Peak g', 'Result'].map((col, index) => (
                <th key={col} scope="col" className={index >= 2 && index <= 6 ? 'report-num' : undefined}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {impacts.map((row, index) => (
              <tr key={`${row.part}-${row.partner}-${row.time}-${index}`}>
                <th scope="row">{row.part}</th>
                <td>{row.partner}</td>
                <td className="num">{row.time}</td>
                <td className="num">{row.speed}</td>
                <td className="num">{row.impulse}</td>
                <td className="num">{row.energyLost}</td>
                <td className="num">{row.peakG}</td>
                <td>{row.result}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {events.length > 0 && (
        <table className="report-table" data-testid="report-damage-events">
          <caption>Damage events</caption>
          <thead>
            <tr>
              {['Time', 'Part', 'Partner', 'Event', 'Load', 'Limit', 'Limit source'].map((col, index) => (
                <th key={col} scope="col" className={index === 0 || index === 4 || index === 5 ? 'report-num' : undefined}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {events.map((row, index) => (
              <tr key={`${row.time}-${row.part}-${index}`}>
                <th scope="row" className="num">{row.time}</th>
                <td>{row.part}</td>
                <td>{row.partner}</td>
                <td>{row.note}</td>
                <td className="num">{row.load}</td>
                <td className="num">{row.limit}</td>
                <td title={row.limitNote || undefined}>{row.limitSource}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {limits.length > 0 && (
        <table className="report-table" data-testid="report-damage-limits">
          <caption>Limit sources</caption>
          <thead>
            <tr>
              {['Part', 'Limit', 'Value', 'Range', 'Source', 'Note'].map((col, index) => (
                <th key={col} scope="col" className={index === 2 || index === 3 ? 'report-num' : undefined}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {limits.map((row, index) => (
              <tr key={`${row.part}-${row.limit}-${index}`}>
                <th scope="row">{row.part}</th>
                <td>{row.limit}</td>
                <td className="num">{row.value}</td>
                <td className="num">{row.range ?? '—'}</td>
                <td>{row.source}</td>
                <td className="report-muted">{row.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

export function FlightReport({ data, actions, printStatus }: { data: ReportData; actions?: ReactNode; printStatus?: string }) {
  const { summary, recorded, metrics, graphs, notices } = data
  const { header, end } = summary
  const scenarioReport = recorded.scenarioReport
  const hasCollisionsOrDamage = (data.contacts?.length ?? 0) > 0 || (data.damage?.length ?? 0) > 0
  const title = header?.title || 'Flight report'
  return (
    <>
      <div className="report-screen-only sticky top-0 z-10">
        <PageHeader title={title} actions={
          <>
            <HelpTip topic="Flight report">{reportHelp}</HelpTip>
            {actions}
          </>
        } />
      </div>
      <article className="flight-report" data-selectable>
        <header className="report-heading report-print-only">
          <h1>{title}</h1>
          <img src={printWordmark} alt="Vinci" className="h-7 w-auto" />
        </header>
        {printStatus && <p role="status" className="report-screen-only">{printStatus}</p>}
        <Facts rows={[
          ['Project', header?.projectName], ['Recorded at', header?.startedAt], ['Kind', header?.kind],
          ['App version', header?.appVersion], ['Engine version', header?.engineVersion],
          ['End reason', end?.reason], ['Final state hash', end?.finalStateHash ?? undefined],
        ]} />
        {summary.incomplete && <p role="status" className="report-warning">This recording is incomplete. Only the saved data is shown.</p>}
        {summary.integrityError && <p role="alert" className="report-warning">Recording is damaged. {summary.integrityError}</p>}
        {end?.engineError && <p role="alert" className="report-warning">{end.engineError}</p>}
        {!header && <p className="report-warning">The recording header is unavailable.</p>}
        {header && (recorded.loadMissing || recorded.startMissing) &&
          <p className="report-warning">Some engine request details could not be read from the recording.</p>}
        {notices.map((notice) => <p key={notice} role="status" className="report-warning">{notice}</p>)}
        <p className="report-muted report-print-only">{reportHelp}</p>

        <ReportSection title="Build">
          <ReportBuild recorded={recorded} />
        </ReportSection>

        <ReportSection title="Conditions">
          <ReportConditions recorded={recorded} />
        </ReportSection>

        <ReportDisclosure title="Controller" id="controller" summary={recorded.controllerMode ?? 'Recorded settings'}>
          <ReportController recorded={recorded} />
        </ReportDisclosure>

        <ReportSection title="Graphs">
          <ReportGraphs channels={header?.channels ?? []} graphs={graphs} />
        </ReportSection>

        <ReportSection title="Metrics">
          <ReportMetrics metrics={metrics} />
        </ReportSection>

        {hasCollisionsOrDamage && <ReportSection title="Collisions and damage">
          <ReportCollisionsAndDamage data={data} />
        </ReportSection>}

        {header?.kind === 'scenario' && <ReportSection title="Engine scenario report">
          {scenarioReport
            ? <>
              <Facts rows={[
                ['Scenario', scenarioReport.name], ['Result', scenarioReport.passed ? 'Passed' : 'Failed'],
                ['Checks passed', reportNumber(scenarioReport.checks.filter((check) => check.passed).length) +
                  ' of ' + reportNumber(scenarioReport.checks.length)],
                ['Elapsed time', quantity(scenarioReport.elapsedS, 's')],
              ]} />
              <details className="report-screen-only"><summary>Engine response details</summary><Value value={scenarioReport} /></details>
            </>
            : <p>The engine’s scenario report was not recorded.</p>}
        </ReportSection>}

        <ReportDisclosure title="Model limits" id="modelLimits" summary="Simulation assumptions">
          <ReportModelLimits recorded={recorded} />
        </ReportDisclosure>
        {(recorded.loadLine || recorded.startLine) && <details className="report-screen-only">
          <summary>Values as sent to the engine</summary>
          {recorded.loadLine && <><h3>Vehicle load request</h3><pre className="report-value num">{recorded.loadLine}</pre></>}
          {recorded.startLine && <><h3>Start request</h3><pre className="report-value num">{recorded.startLine}</pre></>}
        </details>}
      </article>
    </>
  )
}

function ReportRoute({ id }: { id: string }) {
  const [data, setData] = useState<ReportData>()
  const [error, setError] = useState<string>()
  const [printing, setPrinting] = useState(false)
  const [printStatus, setPrintStatus] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    const api = window.api?.recording
    if (api) {
      void readReport(api, id, controller.signal).then(setData, (failure: unknown) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure))
      })
    }
    return () => controller.abort()
  }, [id])

  async function savePdf() {
    setPrinting(true)
    setPrintStatus(undefined)
    try {
      const api = window.api?.recording
      if (!api) return
      const result = await api.printReportPdf()
      if (!result.ok) setPrintStatus(result.error.message)
      else if (result.data) setPrintStatus('PDF saved.')
    } catch {
      setPrintStatus('Could not save the PDF.')
    } finally {
      setPrinting(false)
    }
  }

  if (data) return <FlightReport data={data} printStatus={printStatus} actions={
    <div className="report-actions">
      <Button variant="link" className="text-label" asChild><Link to="/telemetry">Telemetry</Link></Button>
      <Button size="sm" variant="primary" disabled={printing} onClick={() => { void savePdf() }}>
        {printing ? 'Saving PDF…' : 'Save as PDF'}
      </Button>
    </div>
  } />
  return (
    <>
      <PageHeader title="Flight report" actions={<Button variant="link" className="text-label" asChild><Link to="/telemetry">Telemetry</Link></Button>} />
      {!error && window.api?.recording ? <LoadingPage>Loading report…</LoadingPage> : <p className="px-6 pt-5" role={error ? 'alert' : 'status'}>{error ?? 'Recording API is unavailable.'}</p>}
    </>
  )
}

export default function ReportPage() {
  const { id } = useParams()
  return id && recordingIdSchema.safeParse({ id }).success ? <ReportRoute key={id} id={id} /> : (
    <>
      <PageHeader title="Flight report" actions={<Button variant="link" className="text-label" asChild><Link to="/telemetry">Telemetry</Link></Button>} />
      <p role="alert" className="px-6 pt-5">This report link has an invalid recording ID.</p>
    </>
  )
}
