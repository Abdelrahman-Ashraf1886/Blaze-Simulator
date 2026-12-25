import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router'
import type { AssemblyDocument, Project } from '../../../electron/ipc/contract'
import { Loading, LoadingPage } from '@/components/loading'
import { PageHeader } from '@/components/page-header'
import { EmptyState, Readout, Readouts, Section } from '@/components/section'
import { ThrustFactorReadout } from '@/components/thrust-factor-readout'
import { useComponents } from '@/stores/components'
import { useProjects } from '@/stores/projects'
import { useSystem } from '@/stores/system'
import { buildFrame } from '@/three/frame-geometry'
import { useAssembly } from '../workshop/assembly-store'
import { useAssets } from '../workshop/asset-store'
import { useComponentIndex } from '../workshop/component-index'
import { useFollow } from '../flight/field-links'
import { readDetailedPhysics } from '@/lib/prefs'
import { conditionsOf, enginePayload, flightGate } from '../flight/readiness'
import { StepTestPanel } from './StepTestPanel'
import { thrustFactorReadout } from '@/domain/thrust-curve'
import { TuningPanel } from './TuningPanel'

export default function TuningPage() {
  const { projectId } = useParams()
  const projects = useProjects((s) => s.projects)
  const loading = useProjects((s) => s.loading)
  const error = useProjects((s) => s.error)
  useEffect(() => { void useProjects.getState().load() }, [])
  if (!projectId) return <>
    <PageHeader title="Tuning" />
    <div className="mx-auto w-full max-w-[1600px] px-6 pb-10 pt-5">
      <Section title="Open a project" count={projects.length}>
        {error ? <EmptyState>{error}</EmptyState> : projects.length === 0 ? <EmptyState>{loading ? <Loading /> : 'No projects yet. Create one on the Dashboard.'}</EmptyState> :
          <ul className="border-t border-line">{projects.map((p) => <li key={p.id} className="border-b border-line/60"><Link to={`/tuning/${p.id}`} className="block py-2 text-body hover:text-accent">{p.name}</Link></li>)}</ul>}
      </Section>
    </div>
  </>
  const project = projects.find((p) => p.id === projectId)
  if (!project) return <>
    <PageHeader title="Tuning" />
    <div className="px-6 pt-5"><EmptyState>{error ?? (loading ? <Loading /> : 'This project no longer exists.')}</EmptyState></div>
  </>
  return <LoadTuning key={project.id} project={project} />
}

function LoadTuning({ project }: { project: Project }) {
  const doc = useAssembly((s) => s.projectId === project.id ? s.doc : null)
  const assemblyError = useAssembly((s) => s.projectId === project.id ? s.error : null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    async function load() {
      await useAssembly.getState().flush()
      if (!alive) return
      if (useAssembly.getState().projectId !== project.id || !useAssembly.getState().doc) await useAssembly.getState().load(project.id)
      if (!alive) return
      await Promise.all([useComponents.getState().load(), useAssets.getState().load()])
      if (!alive) return
      const componentError = useComponents.getState().error
      if (componentError) throw new Error(componentError)
      setReady(true)
    }
    void load().catch((e: unknown) => { if (alive) setError((e as Error).message) })
    return () => { alive = false }
  }, [project.id])

  if (error || assemblyError || !ready || !doc) return <>
    <PageHeader title={`${project.name} · Tuning`} />
    {error || assemblyError ? <div className="px-6 pt-5"><EmptyState>{error ?? assemblyError}</EmptyState></div> : <LoadingPage>Loading build…</LoadingPage>}
  </>
  return <ProjectTuning project={project} doc={doc} />
}

function ProjectTuning({ project, doc }: { project: Project; doc: AssemblyDocument }) {
  const follow = useFollow(project.id)
  const components = useComponentIndex()
  const assets = useAssets((s) => s.assets)
  const engineReady = useSystem((s) => s.engine?.state === 'connected')
  const geo = useMemo(() => buildFrame(project.frameType, doc.frame, doc.motors), [doc, project.frameType])
  const [detailed] = useState(readDetailedPhysics)
  const payload = useMemo(() => enginePayload(doc, geo, components, assets, undefined, detailed), [doc, geo, components, assets, detailed])
  const conditions = conditionsOf(doc)
  const gate = useMemo(() => flightGate(payload, conditions), [payload, conditions])
  const sensorsOn = conditions.sensors != null && conditions.sensors.mode !== 'off'

  return <>
    <PageHeader title={`${project.name} · Tuning`} />
    <div className="mx-auto w-full max-w-[1600px] px-6 pb-10 pt-5">
      <TuningPanel projectId={project.id} gainsAffectFlights sensorsOn={sensorsOn} collapseSecondaryGroups renderStepTest={(tuning) => (
        <div className="space-y-3">
          <Section title="Step test readiness">
            {tuning.saved && <ThrustFactorReadout value={thrustFactorReadout(payload.ok ? payload.payload.thrustFit : null, tuning.saved)} testId="thrust-factor" />}
            {gate.ok ? <Readouts>
              <Readout label="Air density" value={gate.input.airDensityKgM3.toFixed(3)} unit="kg/m³" />
              <Readout label="Battery cut-off" value={gate.input.cutoff.value} unit={gate.input.cutoff.type === 'voltageV' ? 'V' : 'mAh'} />
            </Readouts> : (
              <ul className="border-t border-line text-label">
                {gate.blockers.map(({ id, label, detail, link }) => (
                  <li key={id} className="border-b border-line/60 py-2">
                    {link ? <button type="button" className="text-left text-accent underline-offset-2 hover:underline focus:underline" onClick={() => follow(link)}>{label}</button> : label}
                    <p className="text-fg-muted">{detail}</p>
                  </li>
                ))}
              </ul>
            )}
            {!engineReady && <p className="pt-2 text-label text-warn">The engine is not connected.</p>}
          </Section>
          <StepTestPanel projectId={project.id} gate={gate} engineReady={engineReady} sensorMode={conditions.sensors?.mode} {...tuning} />
        </div>
      )} />
    </div>
  </>
}
