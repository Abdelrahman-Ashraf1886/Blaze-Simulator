import { CircleAlert, Download, Gauge, Lightbulb, ListChecks, PieChart, Play, ShieldCheck, TriangleAlert } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import type { AeroAccuracy, AeroMeasure, AeroReport, AeroRunResult, AssemblyDocument, Project } from '../../../electron/ipc/contract'
import { Button, proseLink } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { buildFrame } from '@/three/frame-geometry'
import { aeroDesign } from '../analysis/aero-design'
import { DEFAULT_AERO_SPEED_MS, type Analysis } from '../analysis/analysis'
import { useAssets } from '../workshop/asset-store'
import { useComponentIndex } from '../workshop/component-index'
import { Block, Callout, Delta, Facts, ShareBar, Stat, Tiles } from './blocks'
import { RatingChip } from './rating'

/** The last run per project, kept while the app is open so switching tabs does not lose it. */
export const lastRuns = new Map<string, { result: AeroRunResult; design: string; at: string }>()

const PART_NAMES: Record<string, string> = { body: 'Body', payload: 'Payload', mast: 'Mast and GPS', arms: 'Arms', motors: 'Motors', legs: 'Legs', gear: 'Landing gear' }
const MEASURES: [keyof AeroReport['measures'], string, string, string][] = [
  ['drag_area_m2', 'Drag area', 'm²', 'Lower is better'],
  ['downwash_loss_pct', 'Thrust lost to downwash', '%', 'Rotor wash hitting the airframe'],
  ['hover_efficiency_g_per_w', 'Hover efficiency', 'g/W', 'Before motor losses; higher is better'],
  ['rotor_interference_pct', 'Rotor interference', '%', 'Thrust lost to neighbouring rotors'],
]
/** NASA wind tunnel drag area / rotor disc area of four real quadcopters (the analyser's REAL table). */
const NASA: [string, number][] = [['SUI Endurance', 0.062], ['3DR Iris+', 0.092], ['DJI Phantom 3', 0.11], ['3DR Solo', 0.115]]

/** The analyser's one-line verdict (drone_aero/analyse.py `verdict`). */
export function verdict(r: AeroReport): string {
  const word: Record<string, string> = { drag_area_m2: 'drag', downwash_loss_pct: 'downwash loss', hover_efficiency_g_per_w: 'hover efficiency', rotor_interference_pct: 'rotor interference' }
  const rated = Object.entries(r.measures).filter(([, v]) => v.rating !== 'not rated') as [string, AeroMeasure][]
  const join = (g: string[]) => (g.length < 2 ? g.join('') : `${g.slice(0, -1).join(', ')} and ${g[g.length - 1]}`)
  const parts = (['good', 'average', 'poor'] as const).flatMap((q) => {
    const g = rated.filter(([, v]) => v.rating === q).map(([k]) => word[k] ?? k)
    return g.length ? [`${join(g)} ${g.length === 1 ? 'is' : 'are'} ${q}`] : []
  })
  const text = parts.join('; ')
  const top = Object.entries(r.measures.drag_area_m2.by_part_pct ?? {})[0]
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.${top ? ` The largest source of drag is the ${(PART_NAMES[top[0]] ?? top[0]).toLowerCase()}, at ${top[1]}% of the total.` : ''}`
}

export function AerodynamicsReport({ project, doc, a }: { project: Project; doc: AssemblyDocument; a: Analysis }) {
  const components = useComponentIndex()
  const assets = useAssets((s) => s.assets)
  const cached = lastRuns.get(project.id)
  const [speedText, setSpeedText] = useState(String(cached ? cached.result.report.conditions.speed_ms : DEFAULT_AERO_SPEED_MS))
  const [trained, setTrained] = useState(cached ? cached.result.model.trained : true)
  const [run, setRun] = useState(cached ?? null)
  const [busy, setBusy] = useState<'run' | 'inputs' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const speed = Number(speedText)
  const speedOk = Number.isFinite(speed) && speed >= 1 && speed <= 60
  // The ML model's design file (the same one "Export for ML model" saves), or why there is none.
  const built = useMemo(() => {
    try {
      const d = aeroDesign(project.name, doc, buildFrame(project.frameType, doc.frame, doc.motors), components, assets, speedOk ? speed : DEFAULT_AERO_SPEED_MS)
      return { design: JSON.stringify(d), problem: null }
    } catch (e) {
      return { design: null, problem: (e as Error).message }
    }
  }, [project.name, project.frameType, doc, components, assets, speed, speedOk])
  const air = a.aero.airDensityKgM3
  const missing = built.problem && !a.aero.missing.length ? [built.problem] : a.aero.missing
  const ready = missing.length === 0 && built.design !== null
  const stale = run !== null && (run.design !== built.design || run.result.model.trained !== trained)

  async function analyse() {
    const api = window.api?.analysis
    if (!api) return setError('The analyser runs in the desktop app.')
    setBusy('run')
    setError(null)
    try {
      const r = await api.runAero({ design: built.design!, speedMs: speed, formulas: !trained, ...(air && air >= 0.5 && air <= 1.6 ? { airDensity: air } : {}) })
      if (!r.ok) return setError(r.error.message)
      const entry = { result: r.data, design: built.design!, at: new Date().toLocaleString() }
      lastRuns.set(project.id, entry)
      setRun(entry)
    } finally {
      setBusy(null)
    }
  }

  async function exportInputs() {
    const api = window.api?.analysis
    if (!api) return
    setBusy('inputs')
    setNote(null)
    try {
      const r = await api.exportInputs({ design: built.design! })
      setNote(!r.ok ? r.error.message : r.data ? `Wrote design.json, airframe.stl and spec.json to ${r.data.path}` : null)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div data-testid="aero-report" className="rep-stack">
      <Block className="report-screen-only rep-controls" title="Run the analyser" icon={Play}
        aside={note && <span className="max-w-[24rem] truncate text-caption text-fg-muted" role="status" title={note}>{note}</span>}>
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
          <label className="flex flex-col gap-1 text-label text-fg-muted">
            Forward speed
            <span className="flex h-8 w-28 items-center rounded-sm border border-field-line bg-well pr-2 focus-within:border-accent">
              <input className="num min-w-0 flex-1 bg-transparent px-2 text-fg outline-none" inputMode="decimal" value={speedText} onChange={(e) => setSpeedText(e.target.value)} aria-invalid={!speedOk} data-testid="aero-speed" />
              <span className="text-fg-subtle">m/s</span>
            </span>
          </label>
          <Checkbox checked={trained} onChange={(e) => setTrained(e.target.checked)} labelClassName="text-label">Use the trained ML model</Checkbox>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" disabled={!ready || busy !== null} onClick={() => { void exportInputs() }}
              title="Writes the design file, the airframe as one closed solid (STL, propellers left out) and the analyser's spec.json, for the analyser's own command line or other tools">
              <Download /> {busy === 'inputs' ? 'Writing…' : 'Export inputs'}
            </Button>
            <Button size="sm" variant="primary" disabled={!ready || !speedOk || busy !== null} onClick={() => { void analyse() }} data-testid="aero-run"
              disabledReason={!ready ? 'Complete the build first (see below).' : !speedOk ? 'Enter a speed from 1 to 60 m/s.' : null}>
              <Play /> {busy === 'run' ? 'Analysing…' : run ? 'Analyse again' : 'Run the analyser'}
            </Button>
          </div>
        </div>
      </Block>

      {!ready && (
        <Block title="The build is not ready for the analyser" icon={CircleAlert} testId="aero-missing">
          <div className="space-y-2">
            {missing.map((m) => <Callout key={m} tone="average" icon={CircleAlert}>{m}</Callout>)}
            <p className="text-label text-fg-muted">Fix these in the <Link className={proseLink} to={`/workshop/${project.id}`}>workshop</Link>; the <Link className={proseLink} to={`/analysis/${project.id}`}>Engineering Analysis</Link> lists what is known.</p>
          </div>
        </Block>
      )}
      {error && <Callout tone="poor" icon={TriangleAlert} testId="aero-error">{error}</Callout>}
      {stale && <div className="report-screen-only"><Callout tone="average" icon={TriangleAlert}>The build or the settings changed since this report was made. Run the analyser again to update it.</Callout></div>}
      {run ? <Report result={run.result} at={run.at} /> : ready && !error && (
        <Block>
          <p className="py-2 text-label text-fg-muted">Run the analyser to get the aerodynamics report: drag, downwash loss, hover efficiency, rotor interference and suggested improvements, each recalculated before it is listed.</p>
        </Block>
      )}
    </div>
  )
}

const toneOf = (r: AeroMeasure['rating']) => (r === 'not rated' ? 'unknown' : r)
const shareTone = (pct: number) => (pct >= 30 ? 'poor' : pct >= 20 ? 'average' : 'info')

function Report({ result, at }: { result: AeroRunResult; at: string }) {
  const r = result.report
  const c = r.conditions
  const drag = r.measures.drag_area_m2
  const hover = r.measures.hover_efficiency_g_per_w
  const parts = Object.entries(drag.by_part_pct ?? {})
  const m = result.model
  const overall = Object.values(r.measures).some((v) => v.rating === 'poor') ? 'poor' : Object.values(r.measures).some((v) => v.rating === 'average') ? 'average' : 'good'
  return (
    <div data-testid="aero-result" className="rep-stack">
      <Block className="rep-hero" title="Summary" icon={Gauge} aside={<RatingChip rating={overall} />}>
        <p className="rep-verdict" data-testid="aero-verdict">{verdict(r)}</p>
        <div className="mt-3">
          <Facts items={[
            ['Speed', `${c.speed_ms} m/s`], ['Nose down', `${c.nose_down_deg}°`], ['Mass', `${c.mass_kg.toFixed(3)} kg`],
            ['Rotors', `${c.rotors} × ${c.propeller_in.toFixed(1)} in`], ['Air', `${c.air_density.toFixed(3)} kg/m³`],
            ['Size', `${r.size_m.map((v) => (v * 1000).toFixed(0)).join(' × ')} mm`],
          ]} />
        </div>
        <p className="mt-3 text-caption text-fg-subtle">
          Analyser {r.analyser_version} · {m.trained
            ? `trained ML model: drag corrected by a Gaussian process trained on ${String(result.accuracy.drag.training_drones ?? '?')} simulated drones; propellers from a network trained on ${String(result.accuracy.propeller.propellers_trained_on ?? '?')} UIUC propellers`
            : 'hand formulas (trained model off)'} · {r.scope} · made {at}
        </p>
      </Block>

      <Block title="Measures" icon={ListChecks} testId="aero-measures">
        <Tiles min={155}>
          {MEASURES.map(([key, label, unit, hint]) => {
            const v = r.measures[key]
            return (
              <Stat key={key} testId="aero-measure" label={label} value={v.value ?? '–'} unit={unit} rating={toneOf(v.rating)}
                caption={<>{v.range ? <>Likely {v.range[0]} – {v.range[1]}</> : 'Not estimated'} · {v.confidence} confidence<br />{hint}</>} />
            )
          })}
        </Tiles>
        <ul className="rep-list mt-3 text-label text-fg-muted">
          {drag.per_disc_area !== undefined && <li>Drag area per rotor disc area: <b className="num text-fg">{drag.per_disc_area}</b>. Real quadcopters in NASA&apos;s wind tunnel: {NASA.map(([n, v]) => `${n} ${v}`).join(', ')}.</li>}
          {hover.figure_of_merit !== undefined && <li>Propeller figure of merit {hover.figure_of_merit}, hover shaft power {hover.shaft_power_w} W ({hover.propeller_data}).</li>}
          {r.measures.rotor_interference_pct.spacing_in_diameters !== undefined && <li>Closest rotors are {r.measures.rotor_interference_pct.spacing_in_diameters} propeller diameters apart.</li>}
          {r.measures.pitching_moment_nm.reason && <li>Pitching moment: {r.measures.pitching_moment_nm.reason}</li>}
        </ul>
      </Block>

      <div className="rep-cols">
        {parts.length > 0 && (
          <Block title="Where the drag comes from" icon={PieChart} testId="aero-drag-parts">
            {parts.map(([k, pct]) => <ShareBar key={k} label={PART_NAMES[k] ?? k} pct={pct} tone={shareTone(pct)} />)}
            <p className="mt-2 text-caption text-fg-subtle">Share of the airframe&apos;s drag area. The Drone Workshop&apos;s drag notes (D) show it part by part.</p>
          </Block>
        )}
        <AccuracySection acc={result.accuracy} />
      </div>

      <Block title="Suggested improvements" icon={Lightbulb} aside={r.improvements.length > 0 && <span className="text-caption text-fg-subtle">{r.improvements.length} recalculated</span>}>
        {r.improvements.length === 0 ? <p className="text-label text-fg-muted">No change on the analyser&apos;s list saved power for this design.</p> : <>
          <div className="rep-cards" data-testid="aero-improvements">
            {r.improvements.map((i, n) => (
              <article key={i.parameter + i.change} className="rep-card" data-testid="aero-improvement">
                <div className="flex items-start gap-2"><span className="rep-card-rank">{n + 1}</span><span className="rep-card-title">{i.change}</span></div>
                <div className="rep-fromto"><b>{i.from}</b><span aria-hidden>→</span><b>{i.to}</b></div>
                <div className="rep-deltas" title={`Drag likely ${i.predicted_effect.drag_area_range_pct[0]}% to ${i.predicted_effect.drag_area_range_pct[1]}%`}>
                  <Delta label="Drag" pct={i.predicted_effect.drag_area_pct} />
                  <Delta label="Hover" pct={i.predicted_effect.hover_power_pct} />
                  <Delta label="Cruise" pct={i.predicted_effect.cruise_power_pct} />
                </div>
                <p className="rep-watch">Watch for: {i.trade_off}</p>
              </article>
            ))}
          </div>
          <p className="mt-2 text-caption text-fg-subtle">Ranked by power saved in hover and at cruise. Each change was recalculated alone, so the savings do not add up.</p>
        </>}
      </Block>

      {r.warnings.length > 0 && (
        <div className="space-y-2" data-testid="aero-warnings">
          {r.warnings.map((w) => <Callout key={w} tone="average" icon={TriangleAlert}>{w}</Callout>)}
        </div>
      )}

      <Block title="Notes and limits">
        <ul className="rep-list text-label text-fg-muted">
          {r.notes.map((n) => <li key={n}>{n}</li>)}
          <li>The airframe is described by the workshop&apos;s collision solids (boxes, cylinders and the hulls of imported models), each labelled with its part kind, not by a detailed CAD model.</li>
        </ul>
      </Block>
    </div>
  )
}

const num = (v: number | null | undefined, unit = '%') => (v === null || v === undefined ? '–' : `${v}${unit}`)

/** How far the numbers can be trusted, for the model that made them and for this design. */
function AccuracySection({ acc }: { acc: AeroAccuracy }) {
  const d = acc.drag
  const fam = acc.this_design
  const trained = acc.model === 'trained'
  const famTone = fam.familiar === null ? 'unknown' : fam.familiar ? 'good' : 'average'
  return (
    <Block title="Accuracy of this report" icon={ShieldCheck} testId="aero-accuracy">
      <Tiles min={150} className="rep-tiles-2">
        <Stat label="Drag, average error" value={<span data-testid="aero-accuracy-drag">±{num(d.test_error_pct)}</span>} tone="info"
          caption={`${d.test_drones ?? '?'} unseen test drones; worst ${num(d.test_worst_pct)}`} />
        <Stat label="This design" value={<span data-testid="aero-accuracy-familiar">{fam.familiar === null ? '–' : fam.familiar ? 'familiar' : 'unfamiliar'}</span>} tone={famTone}
          caption={fam.familiar === null ? 'Formulas do not compare' : `distance ${fam.distance} of ${fam.limit}`} />
        {d.test_range_held_pct !== null && <Stat label="Likely range held" value={num(d.test_range_held_pct)} tone="info" caption="Simulated drag inside the range" />}
        <Stat label="Hover efficiency" value={acc.propeller.hover_efficiency_error_pct !== null ? `±${num(acc.propeller.hover_efficiency_error_pct)}` : 'rough'} tone="info" caption="Unseen propellers (UIUC)" />
      </Tiles>
      <ul className="rep-list mt-3 text-label text-fg-muted">
        <li>Checked against OpenFOAM airflow simulations{d.cross_validated_error_pct !== null && `; ${num(d.cross_validated_error_pct)} with each of ${d.cross_validated_drones ?? '?'} training drones hidden in turn`}.</li>
        <li>Blaze ready-made quads: ±{num(d.blaze_error_pct)}{trained && d.blaze_formula_error_pct !== null && d.blaze_error_pct !== null && d.blaze_formula_error_pct < d.blaze_error_pct ? ` (formulas alone: ±${d.blaze_formula_error_pct}%)` : ''}.</li>
        <li>Real drones in NASA&apos;s wind tunnel had {acc.real_world.under_predicted_pct[0]}–{acc.real_world.under_predicted_pct[1]}% more drag than predicted (cables and fittings are left out).</li>
        <li>Downwash and rotor interference are formulas, not yet checked against simulation.</li>
      </ul>
      <Callout icon={ShieldCheck}>Use it to compare designs: treat differences under {acc.tie_pct}% as a tie.{d.ranking_agreement_pct !== null && ` It picked the lower-drag design in ${d.ranking_agreement_pct}% of test pairs more than 10% apart.`}</Callout>
    </Block>
  )
}
