import { CircleAlert, CircleCheck } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Braces, Download } from 'lucide-react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import type { AssemblyDocument, Project } from '../../../electron/ipc/contract'
import { Loading, LoadingPage } from '@/components/loading'
import { PageHeader } from '@/components/page-header'
import { EmptyState, Readout, Readouts, Section, SubHeading } from '@/components/section'
import { proseLink } from '@/components/ui/button'
import { HelpTip } from '@/components/ui/help-tip'
import { cn } from '@/lib/utils'
import { STANDARD_GRAVITY } from '@/domain/mass'
import type { Finding } from '@/domain/checks'
import type { Calc } from '@/domain/electrical'
import { fromSI, type Unit } from '@/domain/units'
import { useProjects } from '@/stores/projects'
import { useSystem } from '@/stores/system'
import { Button } from '@/components/ui/button'
import { vibrationReport } from '@/domain/vibration'
import { useFollow } from '../flight/field-links'
import type { FlightLink } from '../flight/readiness'
import { DEFAULT_AERO_SPEED_MS, type Analysis } from './analysis'
import { analysisCsv } from './analysis-csv'
import { aeroDesign } from './aero-design'
import { buildFrame } from '@/three/frame-geometry'
import { useAssets } from '../workshop/asset-store'
import { useComponentIndex } from '../workshop/component-index'
import { useProjectAnalysis } from './use-analysis'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { REPORTS_VIEW, ReportsPanel } from '../reports/ReportsPage'

export default function AnalysisPage() {
  const { projectId } = useParams()
  const projects = useProjects((s) => s.projects)
  const loading = useProjects((s) => s.loading)
  const error = useProjects((s) => s.error)
  useEffect(() => { void useProjects.getState().load() }, [])
  if (!projectId) return <>
    <PageHeader title="Engineering Analysis" />
    <div className="mx-auto w-full max-w-[1600px] px-6 pb-10 pt-5">
      <Section title="Open a project" count={projects.length}>
        {error ? <EmptyState>{error}</EmptyState> : projects.length === 0 ? <EmptyState>{loading ? <Loading /> : 'No projects yet. Create one on the Dashboard.'}</EmptyState> :
          <ul className="border-t border-line">{projects.map((p) => <li key={p.id} className="border-b border-line/60"><Link to={`/analysis/${p.id}`} className="block py-2 text-body hover:text-accent">{p.name}</Link></li>)}</ul>}
      </Section>
    </div>
  </>
  const project = projects.find((p) => p.id === projectId)
  if (!project) return <>
    <PageHeader title="Engineering Analysis" />
    <div className="px-6 pt-5"><EmptyState>{error ?? (loading ? <Loading /> : 'This project no longer exists.')}</EmptyState></div>
  </>
  return <LoadAnalysis key={project.id} project={project} />
}

function LoadAnalysis({ project }: { project: Project }) {
  const loaded = useProjectAnalysis(project)
  if (loaded.state !== 'ready') return <>
    <PageHeader title={`${project.name} · Engineering Analysis`} />
    {loaded.state === 'error' ? <div className="px-6 pt-5"><EmptyState>{loaded.message}</EmptyState></div> : <LoadingPage>Loading analysis…</LoadingPage>}
  </>
  return <AnalysisView project={project} doc={loaded.doc} a={loaded.analysis} />
}

// ---- Formatting: the existing unit helpers, one number and its unit -------------------------------------

const num = (si: number, unit: Unit, digits: number) => fromSI(si, unit).toFixed(digits)

type Target = FlightLink | { to: 'electrical' }
/** The flight page's link following (fields, parts, the library), plus the Electrical Designer. */
function useTargetFollow(projectId: string) {
  const navigate = useNavigate()
  const follow = useFollow(projectId)
  return (link: Target) => {
    if (link.to === 'electrical') return void navigate(`/electrical/${projectId}`)
    follow(link)
  }
}

function LinkButton({ onClick, children, title }: { onClick: () => void; children: ReactNode; title?: string }) {
  return <button type="button" className={proseLink} onClick={onClick} title={title}>{children}</button>
}

function Missing({ children, testId }: { children: ReactNode; testId?: string }) {
  return <p className="border-t border-line py-2 text-label leading-relaxed text-warn" data-testid={testId}>{children}</p>
}

function Item({ label, detail, onClick, testId, id }: { label: string; detail: string; onClick?: () => void; testId: string; id: string }) {
  const body = (
    <>
      <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden />
      <span className="min-w-0">
        <span className="block text-fg">{label}</span>
        <span className="block text-label text-fg-subtle">{detail}</span>
      </span>
    </>
  )
  const cls = 'flex w-full gap-2 py-1.5 text-left text-label leading-snug'
  return (
    <li data-testid={testId} data-item={id} className="border-b border-line/60">
      {onClick ? <button type="button" className={cn(cls, 'hover:bg-hover/50')} onClick={onClick} title="Go to the field">{body}</button> : <div className={cls}>{body}</div>}
    </li>
  )
}

function FindingList({ findings, follow, testId }: { findings: readonly Finding[]; follow: (l: Target) => void; testId: string }) {
  if (findings.length === 0) return null
  return (
    <ul className="border-t border-line" data-testid={testId}>
      {findings.map((f) => (
        <li key={f.id} data-severity={f.severity} className="flex items-start gap-2 border-b border-line/60 py-1.5 text-label leading-snug">
          <CircleAlert className={cn('mt-0.5 size-3.5 shrink-0', f.severity === 'error' ? 'text-fault' : 'text-warn')} aria-hidden />
          <span className="min-w-0 text-fg-muted">
            {f.message}
            {f.partIds[0] && !f.partIds[0].startsWith('frame') && <> <LinkButton onClick={() => follow({ to: 'part', partId: f.partIds[0]! })}>Open part</LinkButton></>}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** A calculated value with its unit and formula, or why there is none. */
function CalcReadout({ label, c, unit, scale = 1, digits = 2, testId }: { label: string; c: Calc; unit: string; scale?: number; digits?: number; testId?: string }) {
  if (c.value === null) return <Readout label={label} value={<span data-testid={testId} data-missing="true" className="text-fg-subtle">not available</span>} title={c.reason} mono={false} />
  return <Readout label={label} value={<span data-testid={testId}>{(c.value * scale).toFixed(digits)}</span>} unit={unit} title={c.formula} />
}

const ELECTRICAL_RULES = new Set(['battery-cells', 'esc-current', 'esc-outputs', 'battery-current'])

function AnalysisView({ project, doc, a }: { project: Project; doc: AssemblyDocument; a: Analysis }) {
  const follow = useTargetFollow(project.id)
  const appVersion = useSystem((s) => s.status?.app.version)
  const [exporting, setExporting] = useState(false)
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === REPORTS_VIEW ? REPORTS_VIEW : 'engineering'
  const components = useComponentIndex()
  const assets = useAssets((s) => s.assets)
  async function exportDesign() {
    const api = window.api?.analysis
    if (!api) return setExportStatus('Export is available in the desktop app.')
    setExporting(true)
    setExportStatus(null)
    try {
      const design = aeroDesign(project.name, doc, buildFrame(project.frameType, doc.frame, doc.motors), components, assets, DEFAULT_AERO_SPEED_MS)
      const result = await api.exportDesign({ json: JSON.stringify(design, null, 2), name: `${project.name} design for ML model` })
      setExportStatus(!result.ok ? result.error.message : result.data ? `Saved ${result.data.path}` : null)
    } catch (e) {
      setExportStatus((e as Error).message)
    } finally {
      setExporting(false)
    }
  }
  async function exportCsv() {
    const api = window.api?.analysis
    if (!api) return setExportStatus('Export is available in the desktop app.')
    setExporting(true)
    setExportStatus(null)
    try {
      const csv = analysisCsv(a, { projectName: project.name, frameType: project.frameType, appVersion, vibration: vibrationReport(a.arms), exportedAt: new Date().toISOString() })
      const result = await api.exportCsv({ csv, name: `${project.name} engineering analysis` })
      setExportStatus(!result.ok ? result.error.message : result.data ? `Saved ${result.data.path}` : null)
    } finally {
      setExporting(false)
    }
  }
  return (
    // In the Analysis view the root is the report the PDF prints (see reports.css).
    <div data-testid="analysis-page" className={cn(view === REPORTS_VIEW && 'analysis-report')}>
      <PageHeader title={`${project.name} · Engineering Analysis`} actions={<>
        {exportStatus && <span className="max-w-[28rem] truncate text-caption text-fg-muted" role="status" title={exportStatus} data-testid="analysis-export-status">{exportStatus}</span>}
        <Button size="sm" variant="ghost" disabled={exporting} onClick={() => { void exportDesign() }} data-testid="analysis-export-design"
          title="The build as the aerodynamics ML model's design file (drone-aero-design v1, JSON): every part except the propellers with its kind, shape and place, plus rotor centres, propeller size and take-off mass">
          <Braces /> Export for ML model
        </Button>
        <Button size="sm" variant="primary" disabled={exporting} onClick={() => { void exportCsv() }} data-testid="analysis-export-csv"
          title="Every value on this page, plus the rotor positions and airframe solids the aerodynamics analyser needs, as one CSV (one value per row)">
          <Download /> {exporting ? 'Exporting…' : 'Export CSV'}
        </Button>
        <HelpTip topic="Engineering Analysis">
          Read-only: every value is worked out from the saved build by the same calculations the workshop, the Electrical Designer and the flight simulator use. Hover a value for its source or formula. Export CSV writes all of it, one value per row, for the aerodynamics analyser or another simulator. Export for ML model saves the build as the aerodynamics model's design file (JSON).
        </HelpTip>
      </>} />
      <div className="mx-auto w-full max-w-[1600px] px-6 pb-10 pt-4">
        <Tabs value={view} onValueChange={(v) => setParams(v === REPORTS_VIEW ? { view: REPORTS_VIEW } : {}, { replace: true })}>
        <TabsList aria-label="Engineering Analysis views" className="report-screen-only mb-5">
          <TabsTrigger value="engineering" data-testid="analysis-view-engineering">Engineering Analysis</TabsTrigger>
          <TabsTrigger value={REPORTS_VIEW} data-testid="analysis-view-reports">Analysis</TabsTrigger>
        </TabsList>
        <TabsContent value={REPORTS_VIEW}><ReportsPanel project={project} doc={doc} a={a} /></TabsContent>
        <TabsContent value="engineering">
        <div className="grid max-w-[1200px] items-start gap-x-10 gap-y-8 @min-[880px]:grid-cols-2">
          <div className="min-w-0 space-y-8">
            <ReadinessSection a={a} follow={follow} />
            <BalanceSection a={a} />
            <ElectricalSection a={a} follow={follow} />
            <Section title="Scenarios" testId="analysis-scenarios" collapsible defaultOpen={false}
              persistKey="analysis.scenarios" summary={<span className="text-fg-muted">Results are not stored</span>}>
              <p className="border-t border-line py-2 text-label leading-relaxed text-fg-muted">
                Scenario results are not stored. Run them on the <Link className={proseLink} to={`/scenarios/${project.id}`} data-testid="analysis-scenarios-link">Scenarios page</Link>.
              </p>
            </Section>
          </div>
          <div className="min-w-0 space-y-8">
            <MassSection a={a} follow={follow} />
            <PropulsionSection a={a} follow={follow} />
            <AeroDataSection a={a} projectId={project.id} />
          </div>
        </div>
        <p className="mt-6 text-caption text-fg-subtle">{doc.parts.length} part{doc.parts.length === 1 ? '' : 's'} in this build · <Link className={proseLink} to={`/workshop/${project.id}`}>Open the workshop</Link></p>
        </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}

// ---- 1. Mass properties --------------------------------------------------------------------------------

function MassSection({ a, follow }: { a: Analysis; follow: (l: Target) => void }) {
  const { mp } = a.mass
  const mm = (m: number) => num(m, 'mm', 1)
  return (
    <Section title="Mass properties" testId="analysis-mass">
      <Readouts>
        <Readout label="Total mass" value={<span data-testid="analysis-mass-total">{num(mp.totalMassKg, 'g', 1)}</span>} unit="g" title="Σ of the mass of every part that has one (massProperties, src/domain/mass.ts)" />
        <Readout label="Weight" value={(mp.totalMassKg * STANDARD_GRAVITY).toFixed(2)} unit="N" title="m × 9.80665 m/s² (standard gravity)" />
      </Readouts>
      {mp.missingMass.length > 0 && (
        <p className="mt-2 text-label leading-relaxed text-warn" data-testid="analysis-mass-missing">
          Incomplete: no mass for{' '}
          {mp.missingMass.map((m, i) => (
            <span key={m.id}>
              {i > 0 && ', '}
              <LinkButton onClick={() => follow(m.id.startsWith('frame') ? { to: 'frame-mass' } : { to: 'part', partId: m.id })}>{m.name}</LinkButton>
            </span>
          ))}
          . The centre of mass and inertia leave {mp.missingMass.length === 1 ? 'it' : 'them'} out.
        </p>
      )}
      <SubHeading>Centre of mass</SubHeading>
      {mp.com && a.comOffsetM !== null ? (
        <Readouts>
          {(['X', 'Y', 'Z'] as const).map((axis, i) => (
            <Readout key={axis} label={axis} value={<span data-testid={`analysis-com-${axis.toLowerCase()}`}>{mm(mp.com![i]!)}</span>} unit="mm" title="CoM = Σ mᵢ rᵢ / Σ mᵢ, body axes (X forward, Y left, Z up), origin at the frame centre, bottom of the arms (the top of the bottom plate on a two-plate frame)" />
          ))}
          <Readout label="Horizontal offset" value={<span data-testid="analysis-com-offset">{mm(a.comOffsetM)}</span>} unit="mm" title="Distance from the frame's vertical axis: √(X² + Y²) (horizontalOffset)" />
        </Readouts>
      ) : (
        <Missing testId="analysis-com-none">Not available: no part has a mass yet. Enter masses in the workshop.</Missing>
      )}
      <SubHeading title="Inertia tensor about the centre of mass, body axes (X forward, Y left, Z up)">
        Inertia about CoM <span className="font-normal text-fg-subtle">kg·m²</span>
      </SubHeading>
      {mp.inertia ? (
        <>
          <table className="num w-full border-t border-line text-right text-label" data-testid="analysis-inertia">
            <tbody>
              {[[mp.inertia[0], mp.inertia[3], mp.inertia[4]], [mp.inertia[3], mp.inertia[1], mp.inertia[5]], [mp.inertia[4], mp.inertia[5], mp.inertia[2]]].map((row, r) => (
                <tr key={r} className="hover:bg-hover">
                  {row.map((v, c) => <td key={c} className={cn('py-1', r === c ? 'text-fg' : 'text-fg-muted')} data-testid={`analysis-inertia-${r}${c}`} title={`Σ [Rᵢ Iᵢ Rᵢᵀ + mᵢ(|dᵢ|² E − dᵢ dᵢᵀ)] about the CoM`}>{v.toFixed(6)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          {a.principal && (
            <>
              <SubHeading className="mt-3" title="Eigenvalues of the tensor, ascending, by the Jacobi method (principalAxes, src/domain/mass.ts); the axes are in body coordinates, right-handed">
                Principal moments <span className="font-normal text-fg-subtle">kg·m²</span>
              </SubHeading>
              <table className="num w-full border-t border-line text-right text-label" data-testid="analysis-principal">
                <tbody>
                  {a.principal.moments.map((l, i) => (
                    <tr key={i} className="hover:bg-hover">
                      <td className="py-1 text-left text-fg-muted">I{i + 1}</td>
                      <td className="py-1" data-testid={`analysis-principal-${i + 1}`}>{l.toFixed(6)}</td>
                      <td className="py-1 text-fg-subtle" title="Principal axis (x, y, z) in body axes">{a.principal!.axes[i]!.map((c) => c.toFixed(3)).join(' / ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </>
      ) : (
        <Missing>Not available: needs at least one part with a mass.</Missing>
      )}
    </Section>
  )
}

// ---- 2. Hover balance ----------------------------------------------------------------------------------

function BalanceSection({ a }: { a: Analysis }) {
  const { hover, motors } = a.mass
  return (
    <Section title="Hover balance" testId="analysis-balance">
      {!hover ? (
        <Missing testId="analysis-balance-none">Not available: the centre of mass is unknown until a part has a mass.</Missing>
      ) : !hover.feasible ? (
        <p className="border-t border-line py-2 text-label leading-relaxed text-fault" data-testid="analysis-hover-infeasible">{hover.reason}</p>
      ) : (
        <table className="num w-full border-t border-line text-label" data-testid="analysis-hover-table">
          <tbody>
            {motors.map((m, i) => {
              const over = hover.share[i]! > 1 + a.tolerancePct / 100
              return (
                <tr key={m.partId} className="hover:bg-hover">
                  <td className="py-1 text-fg-muted">{m.name}</td>
                  <td className="py-1 text-right" title="Least-squares thrust with no roll or pitch moment about the CoM (hoverBalance)" data-testid={`analysis-hover-thrust-${i + 1}`}>{num(hover.thrustN[i]!, 'gf', 0)} <span className="text-fg-subtle">gf</span></td>
                  <td className={cn('py-1 text-right', over ? 'text-warn' : 'text-fg')} title="Share of the mean hover thrust" data-testid={`analysis-hover-share-${i + 1}`}>{(hover.share[i]! * 100).toFixed(1)} <span className="text-fg-subtle">%</span></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <Readouts>
        <Readout label="Tolerance (max over mean)" value={<span data-testid="analysis-tolerance">{a.tolerancePct}</span>} unit="%" title="Your hover-share margin (workshop Mass panel setting): a motor above the mean by more than this is flagged" />
      </Readouts>
      {a.hoverFindings.length === 0 && hover?.feasible && <p className="py-1.5 text-label text-ok" data-testid="analysis-balance-ok">Every motor is within the tolerance.</p>}
      <FindingList findings={a.hoverFindings} follow={() => undefined} testId="analysis-balance-findings" />
    </Section>
  )
}

// ---- 3. Propulsion -------------------------------------------------------------------------------------

function PropulsionSection({ a, follow }: { a: Analysis; follow: (l: Target) => void }) {
  const noAltitude = a.conditions.ambientAltitudeM === null
  const altitudeOnlyMissing = noAltitude && a.thrust.state === 'unknown' && a.thrust.detail.startsWith('Enter the ambient altitude')
  return (
    <Section title="Propulsion" testId="analysis-propulsion">
      <Readouts>
        <Readout label="Air density" value={a.airDensityKgM3 === null ? <span className="text-fg-subtle">not available</span> : <span data-testid="analysis-air">{a.airDensityKgM3.toFixed(3)}</span>} unit={a.airDensityKgM3 === null ? undefined : 'kg/m³'} mono={a.airDensityKgM3 !== null} title="Standard atmosphere at the ambient altitude (and air temperature, if entered) of the flight conditions (airDensityFor)" />
      </Readouts>
      <p className={cn('py-1.5 text-label leading-relaxed', a.thrust.state === 'warning' ? 'text-warn' : a.thrust.state === 'unknown' ? 'text-fg-subtle' : 'text-fg')} data-testid="analysis-thrust" data-state={a.thrust.state} title="Full throttle, all motors sharing the sagging pack, each motor's thrust scaled from its reference density to the flight's (thrustIndicator, src/features/flight/indicators.ts)">
        {a.thrust.state === 'unknown' ? 'Not available: ' : ''}{a.thrust.detail}
      </p>
      {noAltitude && (
        <p className="py-1 text-label leading-relaxed text-warn" data-testid="analysis-altitude-missing">
          Ambient altitude is not entered.{' '}
          <LinkButton onClick={() => follow({ to: 'flight-field', elementId: 'flight-altitude' })}>Enter it under Flight setup</LinkButton>.
        </p>
      )}
      {a.maxThrust ? (
        <>
          <Readouts>
            <Readout label="Maximum T/W" value={<span data-testid="analysis-tw">{a.maxThrust.thrustToWeight.toFixed(2)}</span>} title="Total full-throttle thrust ÷ (m·g) (maxThrust, src/features/flight/indicators.ts)" />
            <Readout label="Total thrust" value={num(a.maxThrust.totalThrustN, 'N', 2)} unit="N" title="Σ k_T,i (ρ/ρ_ref,i) ω_i² at the sagging pack voltage" />
            <Readout label="Pack voltage at full throttle" value={a.maxThrust.packVoltageV.toFixed(2)} unit="V" title="Solves V + R_pack · Σ I_supply(V) = V_oc" />
            <Readout label="Pack current at full throttle" value={a.maxThrust.packCurrentA.toFixed(1)} unit="A" title="Σ of the motors' supply currents" />
          </Readouts>
          <SubHeading>Per motor at full throttle</SubHeading>
          <table className="num w-full text-right text-label" data-testid="analysis-motor-max">
            <thead>
              <tr className="border-b border-line text-fg-subtle"><th className="py-1 text-left font-normal">Motor</th><th className="font-normal">Thrust</th><th className="font-normal">Speed</th><th className="font-normal" title="Motor current; the pack supplies the supply current">Current</th></tr>
            </thead>
            <tbody>
              {a.maxThrust.motors.map((m, i) => (
                <tr key={m.partId} className="hover:bg-hover" data-testid="analysis-motor-max-row">
                  <td className="py-1 text-left text-fg-muted">{a.motorDensities[i]?.name ?? m.partId}</td>
                  <td title="k_T (ρ/ρ_ref) ω²">{num(m.thrustN, 'N', 2)} <span className="text-fg-subtle">N</span></td>
                  <td>{num(m.omegaRadS, 'rpm', 0)} <span className="text-fg-subtle">rpm</span></td>
                  <td title={`Supply current from the pack: ${m.supplyCurrentA.toFixed(1)} A`}>{m.motorCurrentA.toFixed(1)} <span className="text-fg-subtle">A</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : !altitudeOnlyMissing && (
        <p className="mb-1 mt-2 text-caption leading-relaxed text-fg-subtle" data-testid="analysis-motor-max-none">
          Maximum T/W and each motor&apos;s maximum thrust and current: not available until the data above is complete.
        </p>
      )}
      <SubHeading>Reference density per motor</SubHeading>
      {a.motorDensities.length === 0 ? (
        <Missing>No motor mounts on this frame.</Missing>
      ) : (
        <table className="w-full text-label" data-testid="analysis-densities">
          <thead>
            <tr className="border-b border-line text-fg-subtle"><th className="py-1 text-left font-normal">Motor</th><th className="py-1 text-right font-normal" title="The air density the motor's thrust data was taken at">Reference density</th></tr>
          </thead>
          <tbody>
            {a.motorDensities.map((m) => (
              <tr key={m.partId} className="hover:bg-hover" data-testid="analysis-density-row">
                <td className="py-1 text-fg-muted">{m.name}</td>
                <td className="py-1 text-right" title={m.density?.source}>
                  {m.density ? (
                    <><span className="num">{m.density.kgM3.toPrecision(4)}</span> <span className="text-fg-subtle">kg/m³ · {m.density.from === 'condition' ? 'named in the data’s condition' : `entered for ${m.density.source}`}</span></>
                  ) : (
                    <span className="text-warn" data-testid="analysis-density-missing">not available: no source states it (see Ready to fly)</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  )
}

// ---- 3b. Aerodynamics and geometry: what the analyser and other simulators need ----------------------

const rpm = (w: number | null) => (w === null ? null : (w * 60) / (2 * Math.PI))
const dash = <span className="text-fg-subtle">–</span>

function AeroDataSection({ a, projectId }: { a: Analysis; projectId: string }) {
  const s = a.aero
  const shapes = a.airframe.reduce<Record<string, number>>((n, b) => ({ ...n, [b.shape.type]: (n[b.shape.type] ?? 0) + 1 }), {})
  return (
    <Section title="Aerodynamics and geometry" testId="analysis-aero">
      <p className="mb-1 text-caption leading-relaxed text-fg-subtle">
        The inputs of the aerodynamics analyser and of other simulators. Body axes: X forward, Y left, Z up. They are in the CSV export; the{' '}
        <Link className={proseLink} to={`/analysis/${projectId}?view=reports`}>Aerodynamics report</Link> (the Analysis tab) runs the analyser on them.
      </p>
      {s.missing.length > 0 ? (
        <ul className="border-t border-line" data-testid="analysis-aero-missing">
          {s.missing.map((m) => <li key={m} className="flex items-start gap-2 border-b border-line/60 py-1.5 text-label leading-snug text-warn"><CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />{m}</li>)}
        </ul>
      ) : (
        <p className="flex items-center gap-2 border-t border-line py-2 text-label text-ok" data-testid="analysis-aero-ready"><CircleCheck className="size-3.5" /> Everything the aerodynamics analyser needs is known.</p>
      )}
      <Readouts>
        <Readout label="Take-off mass" value={s.massKg === null ? <span className="text-fg-subtle">not available</span> : num(s.massKg, 'kg', 3)} unit={s.massKg === null ? undefined : 'kg'} />
        <Readout label="Propeller (diameter × pitch)" value={s.propDiameterIn === null ? <span className="text-fg-subtle">not available</span> : `${s.propDiameterIn.toFixed(1)} × ${s.propPitchIn === null ? '?' : s.propPitchIn.toFixed(1)}`} unit={s.propDiameterIn === null ? undefined : 'in'} title="From the linked propeller component of the first rotor" />
        <Readout label="Blades" value={s.blades ?? <span className="text-fg-subtle">not stated</span>} mono={s.blades !== null} />
        {s.mixedProps && <Readout label="Mixed propellers" value={<span className="text-warn">yes: the analyser uses the first size</span>} mono={false} />}
        <Readout label="Air density used" value={s.airDensityKgM3 === null ? <span className="text-fg-subtle">not available</span> : s.airDensityKgM3.toFixed(3)} unit={s.airDensityKgM3 === null ? undefined : 'kg/m³'}
          title={s.airDensityFrom === 'thrust-data' ? 'No ambient altitude entered: the density the thrust data was taken at' : 'The flight conditions\' standard atmosphere'} />
        <Readout label="Airframe solids (propellers left out)" value={Object.entries(shapes).map(([k, v]) => `${v} ${k}`).join(', ') || '–'} mono={false} />
        <Readout label="Projected area X / Y / Z" value={a.areas.area.map((v) => (v * 1e4).toFixed(1)).join(' / ')} unit="cm²" title="Union of the solids projected on the plane normal to each body axis (projectedAreas)" />
      </Readouts>
      <SubHeading>Rotors</SubHeading>
      <div className="overflow-x-auto">
        <table className="num w-full text-right text-label" data-testid="analysis-rotors">
          <thead>
            <tr className="border-b border-line text-fg-subtle">
              <th className="py-1 text-left font-normal">Motor</th>
              <th className="font-normal" title="Propeller hub, body axes">X / Y / Z mm</th>
              <th className="font-normal">Spin</th>
              <th className="font-normal" title="Propeller diameter × pitch">Prop in</th>
              <th className="font-normal" title="Hover thrust (hoverBalance)">Hover N</th>
              <th className="font-normal" title="√(T_hover / k_T)">Hover rpm</th>
              <th className="font-normal" title="Full throttle (maxThrust)">Max rpm</th>
            </tr>
          </thead>
          <tbody>
            {a.rotors.map((r) => (
              <tr key={r.id} className="hover:bg-hover" data-testid="analysis-rotor-row">
                <td className="py-1 text-left text-fg-muted">{r.number} · {r.name}</td>
                <td>{r.position.map((v) => (v * 1000).toFixed(0)).join(' / ')}</td>
                <td>{r.spin.toUpperCase()}</td>
                <td>{r.propDiameterM === null ? dash : `${(r.propDiameterM / 0.0254).toFixed(1)}×${r.propPitchM === null ? '?' : (r.propPitchM / 0.0254).toFixed(1)}`}</td>
                <td>{r.hoverThrustN === null ? dash : r.hoverThrustN.toFixed(2)}</td>
                <td>{rpm(r.hoverOmegaRadS)?.toFixed(0) ?? dash}</td>
                <td>{rpm(r.maxOmegaRadS)?.toFixed(0) ?? dash}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  )
}

// ---- 4. Electrical -------------------------------------------------------------------------------------

function ElectricalSection({ a, follow }: { a: Analysis; follow: (l: Target) => void }) {
  const r = a.electrical
  const findings = [...a.wiringFindings, ...a.assemblyFindings.filter((f) => ELECTRICAL_RULES.has(f.rule))]
  const load = a.loadCase
  return (
    <Section title="Electrical" testId="analysis-electrical">
      <p className="mb-1 text-caption leading-relaxed text-fg-subtle">
        Load case of the Electrical Designer&apos;s start: {load.mode === 'max' ? 'each motor at its stated maximum current' : 'each motor at a set current'}, battery at {load.battery === 'nominal' ? 'nominal voltage' : 'full charge'}, conductors at {load.conductorTempC} °C.{' '}
        <LinkButton onClick={() => follow({ to: 'electrical' })}>Change it in the Electrical Designer</LinkButton>
      </p>
      {r.problem || !r.battery ? (
        <Missing testId="analysis-electrical-none">Not available: {r.problem ?? 'there is no battery in the wiring.'}{' '}<LinkButton onClick={() => follow({ to: 'electrical' })}>Open the Electrical Designer</LinkButton></Missing>
      ) : (
        <Readouts>
          <CalcReadout label={`${r.battery.name}, open circuit`} c={r.battery.openCircuit} unit="V" testId="analysis-voc" />
          <CalcReadout label="Current drawn" c={r.battery.current} unit="A" digits={1} testId="analysis-current" />
          <CalcReadout label="Terminal voltage under load" c={r.battery.terminal} unit="V" testId="analysis-terminal" />
          <CalcReadout label="Total loss (battery and power cables)" c={r.totalLoss} unit="W" digits={1} testId="analysis-loss" />
          {r.ratings.map((x, i) => (
            <Readout key={`${x.partId}-${i}`} label={`${x.name} · ${x.what}`} mono={false} title={x.current.value === null ? x.current.reason : x.rated.value === null ? x.rated.reason : undefined}
              value={<span data-testid="analysis-rating" data-within={String(x.within)} className={cn(x.within === false && 'text-fault')}>{x.current.value === null ? 'not available' : `${x.current.value.toFixed(1)} A`} of {x.rated.value === null ? 'not available' : `${x.rated.value.toFixed(1)} A`}</span>} />
          ))}
        </Readouts>
      )}
      {findings.length === 0 ? <p className="py-1.5 text-label text-ok">No electrical findings.</p> : <FindingList findings={findings} follow={follow} testId="analysis-electrical-findings" />}
    </Section>
  )
}

// ---- 5. Readiness --------------------------------------------------------------------------------------

function ReadinessSection({ a, follow }: { a: Analysis; follow: (l: Target) => void }) {
  const c = a.conditions
  const cutoff = c.cutoffValue === null ? null : `${c.cutoffValue} ${c.cutoffType === 'voltageV' ? 'V' : 'mAh'}`
  return (
    <Section title="Readiness" testId="analysis-readiness" count={(a.ready.length + a.conditionBlockers.length) || undefined}>
      <SubHeading className="mt-0">Ready to fly</SubHeading>
      {a.ready.length === 0 ? (
        <p className="flex items-center gap-2 border-t border-line py-2 text-label text-ok" data-testid="analysis-ready-ok"><CircleCheck className="size-3.5" /> Every value the simulation needs is stated or entered.</p>
      ) : (
        <ul className="border-t border-line" data-testid="analysis-ready-list">
          {a.ready.map((item) => <Item key={item.id} testId="analysis-ready-item" id={item.id} label={item.label} detail={item.detail} onClick={item.link ? () => follow(item.link!) : undefined} />)}
        </ul>
      )}
      <SubHeading>Flight conditions</SubHeading>
      <Readouts>
        <Readout label="Ambient altitude" value={c.ambientAltitudeM === null ? <span className="text-fg-subtle">not entered</span> : c.ambientAltitudeM} unit={c.ambientAltitudeM === null ? undefined : 'm'} mono={c.ambientAltitudeM !== null} />
        <Readout label="Air temperature" value={c.temperatureC === null ? <span className="text-fg-subtle">standard atmosphere</span> : c.temperatureC} unit={c.temperatureC === null ? undefined : '°C'} mono={c.temperatureC !== null} />
        <Readout label={`Battery cut-off (${c.cutoffType === 'voltageV' ? 'pack voltage' : 'charge drawn'})`} value={cutoff ?? <span className="text-fg-subtle">not entered</span>} mono={cutoff !== null} />
      </Readouts>
      {a.conditionBlockers.length === 0 ? (
        <p className="flex items-center gap-2 py-1.5 text-label text-ok" data-testid="analysis-conditions-ok"><CircleCheck className="size-3.5" /> The flight conditions are entered.</p>
      ) : (
        <ul data-testid="analysis-conditions-missing">
          {a.conditionBlockers.map((item) => <Item key={item.id} testId="analysis-condition-item" id={item.id} label={item.label} detail={item.detail} onClick={item.link ? () => follow(item.link!) : undefined} />)}
        </ul>
      )}
    </Section>
  )
}
