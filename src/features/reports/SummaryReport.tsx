/**
 * The one-page build summary behind the header's Export report button: name, type, top view, parts,
 * physics, drag and vibration, each cut to the figures that matter. The full Aerodynamics and the
 * Vibration and Modal Analysis reports (Engineering Analysis › Analysis) hold the detail.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FRAME_SPECS, type AeroRunResult, type AssemblyDocument, type Project } from '../../../electron/ipc/contract'
import { STANDARD_GRAVITY } from '@/domain/mass'
import { vibrationReport } from '@/domain/vibration'
import { buildFrame, type FrameGeometry } from '@/three/frame-geometry'
import { aeroDesign } from '../analysis/aero-design'
import { DEFAULT_AERO_SPEED_MS, type Analysis } from '../analysis/analysis'
import { useProjectAnalysis } from '../analysis/use-analysis'
import { useAssets } from '../workshop/asset-store'
import { useComponentIndex } from '../workshop/component-index'
import { effectiveMass, linkedComponent } from '../workshop/links'
import { lastRuns } from './AerodynamicsReport'
import { RatingChip } from './rating'
import './reports.css'

const fx = (v: number | null | undefined, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(d))
const PART_NAMES: Record<string, string> = { body: 'Body', payload: 'Payload', mast: 'Mast and GPS', arms: 'Arms', motors: 'Motors', legs: 'Legs', gear: 'Landing gear' }

/**
 * The header's Export report: renders the summary off-screen (outside #root, so it is all the PDF
 * shows), waits for the drag analysis to finish, then saves it as a PDF and opens it.
 */
export function SummaryPdfExport({ project, onDone }: { project: Project; onDone: (status: string | null) => void }) {
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    if (!settled) return
    const api = window.api?.analysis
    if (!api) return onDone('PDF export is available in the desktop app.')
    let alive = true
    // Two frames so the last section has painted before the page is printed.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      void api.printPdf({ name: `${project.name} summary report`, title: `${project.name} · Summary report`, summary: true })
        .then((r) => { if (alive) onDone(!r.ok ? r.error.message : r.data ? `Saved ${r.data.path}` : null) })
    }))
    return () => { alive = false }
  }, [settled, project.name, onDone])
  return createPortal(
    <div className="summary-print-root analysis-report" aria-hidden data-testid="summary-print-root">
      <SummaryLoader project={project} onSettled={() => setSettled(true)} onError={onDone} />
    </div>,
    document.body,
  )
}

function SummaryLoader({ project, onSettled, onError }: { project: Project; onSettled: () => void; onError: (message: string) => void }) {
  const state = useProjectAnalysis(project)
  useEffect(() => { if (state.state === 'error') onError(state.message) }, [state, onError])
  if (state.state !== 'ready') return null
  return <SummaryReport project={project} doc={state.doc} a={state.analysis} onSettled={onSettled} />
}

type KV = [string, string]
const known = (items: KV[]) => items.filter(([, v]) => v !== '–' && !v.startsWith('–'))

/** Label–value rows, two columns of them side by side. */
function KVList({ items, testId }: { items: KV[]; testId?: string }) {
  return <dl className="sum-kv" data-testid={testId}>{known(items).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
}

function Section({ title, aside, children, testId }: { title: string; aside?: ReactNode; children: ReactNode; testId?: string }) {
  return <section className="sum-sec" data-testid={testId}><h2>{title}{aside && <span className="sum-aside">{aside}</span>}</h2>{children}</section>
}

export function SummaryReport({ project, doc, a, onSettled }: { project: Project; doc: AssemblyDocument; a: Analysis; onSettled?: () => void }) {
  const geo = useMemo(() => buildFrame(project.frameType, doc.frame, doc.motors), [project.frameType, doc.frame, doc.motors])
  const spec = FRAME_SPECS[project.frameType]
  return (
    <div className="summary-report sum" data-testid="summary-report">
      <header className="sum-head">
        <h1 data-testid="summary-name">{project.name}</h1>
        <span data-testid="summary-type">{spec.name} · {spec.rotors} rotors</span>
        <span className="sum-date">Blaze UAV build summary · {new Date().toLocaleDateString()}</span>
      </header>
      <div className="sum-top">
        <TopView geo={geo} a={a} diagonal={doc.frame.motorDiagonal} plate={doc.frame.plateSize} armWidth={doc.frame.armWidth} />
        <PhysicsBlock a={a} doc={doc} />
      </div>
      <ComponentsBlock doc={doc} />
      <div className="sum-cols">
        <DragBlock project={project} doc={doc} a={a} geo={geo} onSettled={onSettled} />
        <VibrationBlock a={a} />
      </div>
    </div>
  )
}

/** Top view in millimetres: forward is up, body X forward, Y left (so screen x = −Y, screen y = −X). */
function TopView({ geo, a, diagonal, plate, armWidth }: { geo: FrameGeometry; a: Analysis; diagonal: number; plate: number; armWidth: number }) {
  const mm = (m: number) => m * 1000
  const fallbackR = (diagonal / 2) * Math.sin(Math.PI / geo.motors.length) * 0.8
  const rotors = geo.motors.map((m, i) => {
    const d = a.rotors[i]?.propDiameterM
    return { m, x: mm(-m.position[1]), y: mm(-m.position[0]), r: mm(d ? d / 2 : fallbackR), known: !!d }
  })
  const extent = Math.max(mm(plate / 2), ...rotors.map((r) => Math.hypot(r.x, r.y) + r.r)) * 1.04
  const fs = extent * 0.11
  return (
    <figure className="sum-topview" data-testid="summary-topview">
      <svg viewBox={`${-extent} ${-extent} ${extent * 2} ${extent * 2}`} role="img" aria-label="Top view of the drone">
        {rotors.map((r) => <line key={`a${r.m.id}`} x1={0} y1={0} x2={r.x} y2={r.y} stroke="var(--color-fg-muted)" strokeWidth={Math.max(mm(armWidth), extent * 0.025)} strokeLinecap="round" />)}
        <rect x={-mm(plate) / 2} y={-mm(plate) / 2} width={mm(plate)} height={mm(plate)} rx={mm(plate) * 0.08} fill="var(--color-fg)" />
        {rotors.map((r) => {
          const color = r.m.spin === 'cw' ? 'var(--color-accent)' : 'var(--color-setpoint)'
          return (
            <g key={r.m.id}>
              <circle cx={r.x} cy={r.y} r={r.r} fill={color} fillOpacity={0.1} stroke={color} strokeWidth={extent * 0.015} strokeDasharray={r.known ? undefined : `${extent * 0.04} ${extent * 0.03}`} />
              <text x={r.x} y={r.y + r.r * 0.6} fontSize={fs} textAnchor="middle" style={{ fill: color }} fontWeight={700}>{r.m.number}{r.m.spin === 'cw' ? '↻' : '↺'}</text>
            </g>
          )
        })}
        <path d={`M 0 ${-extent * 0.32} l ${-extent * 0.07} ${extent * 0.12} h ${extent * 0.14} z`} fill="var(--color-fg)" />
      </svg>
      <figcaption>To scale · ▲ front · ↻ CW ↺ CCW</figcaption>
    </figure>
  )
}

function ComponentsBlock({ doc }: { doc: AssemblyDocument }) {
  const components = useComponentIndex()
  // One row per item to buy: identical parts (same library component, or same name without its number) are counted.
  const rows = new Map<string, { item: string; kind: string; linked: boolean; qty: number; eachKg: number | null }>()
  for (const p of doc.parts) {
    const c = linkedComponent(p, components)
    const item = c?.name ?? p.name.replace(/\s*\d+$/, '')
    const key = `${p.kind}|${item}`
    const row = rows.get(key)
    if (row) row.qty++
    else rows.set(key, { item, kind: p.kind.replace(/-/g, ' '), linked: !!c, qty: 1, eachKg: effectiveMass(p, components)?.valueKg ?? null })
  }
  const frameKg = doc.frameMass?.valueKg ?? null
  const g = (kg: number | null) => (kg === null ? '–' : `${fx(kg * 1000, 1)} g`)
  const total = [...rows.values()].reduce((sum, r) => sum + (r.eachKg ?? 0) * r.qty, frameKg ?? 0) || null
  return (
    <Section title="Components to buy" aside={`${doc.parts.length} parts · ${g(total)}`} testId="summary-components">
      {doc.parts.length === 0 ? <p>No parts yet: add them in the workshop.</p> : (
        <table className="sum-table">
          <thead><tr><th className="n">Qty</th><th>Item</th><th>Kind</th><th className="n">Each</th><th className="n">Total</th></tr></thead>
          <tbody>
            <tr><td className="n">1</td><td>Frame, {FRAME_TEXT(doc)}</td><td>frame</td><td className="n">{g(frameKg)}</td><td className="n">{g(frameKg)}</td></tr>
            {[...rows.values()].map((r) => (
              <tr key={r.kind + r.item}>
                <td className="n">{r.qty}</td>
                <td>{r.item}{r.linked ? '' : <span className="sum-muted"> (not linked)</span>}</td>
                <td>{r.kind}</td>
                <td className="n">{g(r.eachKg)}</td>
                <td className="n">{r.eachKg === null ? '–' : g(r.eachKg * r.qty)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  )
}

const FRAME_TEXT = (doc: AssemblyDocument) => `${fx(doc.frame.motorDiagonal * 1000)} mm diagonal, arms ${fx(doc.frame.armWidth * 1000, 1)}×${fx(doc.frame.armThickness * 1000, 1)} mm, plate ${fx(doc.frame.plateSize * 1000)} mm`

function PhysicsBlock({ a, doc }: { a: Analysis; doc: AssemblyDocument }) {
  const { mp, hover } = a.mass
  const t = a.maxThrust
  const tw = t?.thrustToWeight ?? null
  const hoverN = hover?.feasible && hover.thrustN.length ? hover.thrustN.reduce((s, v) => s + v, 0) / hover.thrustN.length : null
  const maxPerMotor = t && t.motors.length ? t.totalThrustN / t.motors.length : null
  const inertia = mp.inertia
  const cd = doc.bodyDrag?.cd ?? [null, null, null]
  const prop = a.aero.propDiameterIn
  const battery = a.electrical.battery
  const [ax, ay, az] = a.areas.area
  return (
    <Section title="Physics" testId="summary-physics">
      <KVList items={[
        ['Take-off mass', mp.totalMassKg > 0 ? `${fx(mp.totalMassKg * 1000)} g${mp.missingMass.length ? ` (${mp.missingMass.length} parts without mass)` : ''}` : '–'],
        ['Weight', mp.totalMassKg > 0 ? `${fx(mp.totalMassKg * STANDARD_GRAVITY, 2)} N` : '–'],
        ['Thrust to weight', tw === null ? 'needs ambient altitude' : `${fx(tw, 2)} : 1`],
        ['Max thrust', t ? `${fx(t.totalThrustN, 1)} N (${fx(maxPerMotor, 2)} N/motor)` : '–'],
        ['Hover thrust', hoverN === null ? '–' : `${fx(hoverN, 2)} N/motor${maxPerMotor ? `, ${fx((hoverN / maxPerMotor) * 100)}% of max` : ''}`],
        ['CoM x, y, z', mp.com ? `${mp.com.map((v) => fx(v * 1000, 1)).join(', ')} mm` : '–'],
        ['Ixx, Iyy, Izz', inertia ? `${inertia.slice(0, 3).map((v) => fx(v * 1e3, 2)).join(', ')} g·m²` : '–'],
        ['Propeller', prop ? `${fx(prop, 1)}×${fx(a.aero.propPitchIn, 1)} in, ${a.aero.blades ?? '?'} blades` : '–'],
        ['Battery', battery && battery.openCircuit.value !== null ? `${fx(battery.openCircuit.value, 1)} V open circuit` : '–'],
        ['Full throttle', t ? `${fx(t.packVoltageV, 1)} V, ${fx(t.packCurrentA, 1)} A` : '–'],
        ['Air density', a.aero.airDensityKgM3 ? `${fx(a.aero.airDensityKgM3, 3)} kg/m³` : '–'],
        ['Body Cd x, y, z', cd.every((v) => v === null) ? '–' : cd.map((v) => fx(v, 2)).join(', ')],
        ['Area x, y, z', `${[ax, ay, az].map((v) => fx(v * 1e4, 0)).join(', ')} cm²`],
      ]} />
    </Section>
  )
}

type DragRun = { result: AeroRunResult; design: string }

function DragBlock({ project, doc, a, geo, onSettled }: { project: Project; doc: AssemblyDocument; a: Analysis; geo: FrameGeometry; onSettled?: () => void }) {
  const components = useComponentIndex()
  const assets = useAssets((s) => s.assets)
  const design = useMemo(() => {
    try { return JSON.stringify(aeroDesign(project.name, doc, geo, components, assets, DEFAULT_AERO_SPEED_MS)) } catch { return null }
  }, [project.name, doc, geo, components, assets])
  const cached = lastRuns.get(project.id)
  const [run, setRun] = useState<DragRun | null>(cached && cached.design === design ? cached : null)
  const [error, setError] = useState<string | null>(null)
  const ready = a.aero.missing.length === 0 && design !== null
  const noApi = !window.api?.analysis

  useEffect(() => {
    if (!ready || run?.design === design) return
    const api = window.api?.analysis
    if (!api) return
    let alive = true
    const air = a.aero.airDensityKgM3
    void api.runAero({ design: design!, speedMs: DEFAULT_AERO_SPEED_MS, ...(air && air >= 0.5 && air <= 1.6 ? { airDensity: air } : {}) }).then((r) => {
      if (!alive) return
      if (!r.ok) return setError(r.error.message)
      const entry = { result: r.data, design: design!, at: new Date().toLocaleString() }
      lastRuns.set(project.id, entry)
      setRun(entry)
    })
    return () => { alive = false }
  }, [ready, design, run, project.id, a.aero.airDensityKgM3])

  const running = ready && !error && !noApi && run?.design !== design
  useEffect(() => { if (!running) onSettled?.() }, [running, onSettled])

  const [ax] = a.areas.area
  const cd = doc.bodyDrag?.cd ?? [null, null, null]
  const rho = a.aero.airDensityKgM3 ?? 1.225
  const v = DEFAULT_AERO_SPEED_MS
  const cdaFwd = cd[0] !== null ? cd[0] * ax : null
  const report = run?.result.report
  const drag = report?.measures.drag_area_m2
  const parts = Object.entries(drag?.by_part_pct ?? {}).slice(0, 3)
  const dragArea = drag?.value ?? cdaFwd
  const rating = drag ? (drag.rating === 'not rated' ? 'unknown' : drag.rating) : null
  return (
    <Section title="Drag" aside={rating && <RatingChip rating={rating} />} testId="summary-drag">
      <KVList items={[
        ['Drag area (Cd·A)', dragArea === null ? '–' : `${fx(dragArea * 1e4, 1)} cm²${drag ? '' : ` (Cd ${fx(cd[0], 2)})`}`],
        [`Drag at ${v} m/s`, dragArea === null ? '–' : `${fx(0.5 * rho * dragArea * v * v, 2)} N`],
        ['Hover efficiency', report?.measures.hover_efficiency_g_per_w.value != null ? `${report.measures.hover_efficiency_g_per_w.value} g/W` : '–'],
        ['Downwash loss', report?.measures.downwash_loss_pct.value != null ? `${report.measures.downwash_loss_pct.value}%` : '–'],
        ['Drag sources', parts.length ? parts.map(([k, pct]) => `${PART_NAMES[k] ?? k} ${pct}%`).join(', ') : '–'],
        ['Top fix', report?.improvements[0] ? `${report.improvements[0].change} (${report.improvements[0].from} → ${report.improvements[0].to})` : '–'],
      ]} />
      {!report && <p className="sum-muted">{running ? <span data-testid="summary-drag-running">Running the aerodynamics analyser…</span>
        : `Analyser not included: ${error ?? (ready ? 'it runs in the desktop app' : a.aero.missing[0])}`}</p>}
    </Section>
  )
}

function VibrationBlock({ a }: { a: Analysis }) {
  const report = useMemo(() => vibrationReport(a.arms), [a.arms])
  const modes = report.arms.flatMap((r) => r.modes.filter((m) => m.mode !== 'vertical-2'))
  const count = (q: string) => modes.filter((m) => m.rating === q).length
  const minSafety = report.arms.reduce<number | null>((lo, r) => (r.static.safetyFactor ? Math.min(lo ?? Infinity, r.static.safetyFactor.value) : lo), null)
  const lowest = modes.reduce<number | null>((lo, m) => (Number.isFinite(m.frequencyHz.value) ? Math.min(lo ?? Infinity, m.frequencyHz.value) : lo), null)
  const top = report.suggestions[0]
  return (
    <Section title="Vibration" aside={<RatingChip rating={report.overall} />} testId="summary-vibration">
      <KVList items={[
        ['Modes clear', `${count('good')} of ${modes.length} (${count('average')} crossed, ${count('poor')} near hover)`],
        ['Lowest arm mode', `${fx(lowest, 0)} Hz`],
        ['Safety factor', `${fx(minSafety, 1)} at full throttle`],
        ['Arm material', report.material.label],
        ['Top fix', top ? `${top.change} (${top.from} → ${top.to})` : 'none needed'],
      ]} />
    </Section>
  )
}
