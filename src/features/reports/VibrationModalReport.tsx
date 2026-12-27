import { Activity, Layers, Lightbulb, LineChart, RotateCw, TriangleAlert, Waves, Weight } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import type { Project } from '../../../electron/ipc/contract'
import { proseLink } from '@/components/ui/button'
import { DEFAULT_ARM_MATERIAL, vibrationReport, type ArmMaterial, type ArmResult, type ModeResult } from '@/domain/vibration'
import type { Analysis } from '../analysis/analysis'
import { Block, Callout, Facts, Stat, Tiles } from './blocks'
import { RatingChip } from './rating'

const f0 = (v: number | null | undefined, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : v.toFixed(d))
const rpmOf = (hz: number | null) => (hz === null ? null : hz * 60)

function MaterialField({ label, unit, value, onChange, testId }: { label: string; unit: string; value: number; onChange: (v: number) => void; testId: string }) {
  const [text, setText] = useState(String(value))
  const n = Number(text)
  const ok = Number.isFinite(n) && n > 0
  return (
    <label className="flex flex-col gap-1 text-label text-fg-muted">
      {label}
      <span className="flex h-8 w-32 items-center rounded-sm border border-field-line bg-well pr-2 focus-within:border-accent">
        <input className="num min-w-0 flex-1 bg-transparent px-2 text-fg outline-none" inputMode="decimal" value={text} aria-invalid={!ok} data-testid={testId}
          onChange={(e) => setText(e.target.value)} onBlur={() => { if (ok) onChange(n); else setText(String(value)) }}
          onKeyDown={(e) => { if (e.key === 'Enter' && ok) onChange(n) }} />
        <span className="text-fg-subtle">{unit}</span>
      </span>
    </label>
  )
}

export function VibrationModalReport({ project, a }: { project: Project; a: Analysis }) {
  const [material, setMaterial] = useState<ArmMaterial>(DEFAULT_ARM_MATERIAL)
  const report = useMemo(() => vibrationReport(a.arms, material), [a.arms, material])
  const custom = material !== DEFAULT_ARM_MATERIAL
  const scaleRange = (r: { value: number; low: number; high: number }, value: number) => ({ value, low: (r.low / r.value) * value, high: (r.high / r.value) * value })
  const worst = report.arms.reduce<ArmResult | null>((w, r) => {
    const s = (x: ArmResult) => Math.min(...x.modes.map((m) => m.nearest?.marginPct ?? Infinity))
    return !w || s(r) < s(w) ? r : w
  }, null)
  const missing = [...new Set(report.arms.flatMap((r) => r.missing))]

  // The same modes the summary rates: the first bending modes (the second vertical mode is the arm alone).
  const modes = report.arms.flatMap((r) => r.modes.filter((m) => m.mode !== 'vertical-2'))
  const count = (q: string) => modes.filter((m) => m.rating === q).length
  const minSafety = report.arms.reduce<number | null>((lo, r) => (r.static.safetyFactor ? Math.min(lo ?? Infinity, r.static.safetyFactor.value) : lo), null)
  const tipMm = report.arms.reduce<number | null>((hi, r) => (r.static.maxDeflectionMm !== null && r.static.maxDeflectionMm !== undefined ? Math.max(hi ?? 0, r.static.maxDeflectionMm) : hi), null)

  return (
    <div data-testid="vibration-report" className="rep-stack">
      <Block className="report-screen-only" title="Arm material" icon={Layers}
        aside={custom && <button type="button" className={`${proseLink} text-label`} onClick={() => setMaterial(DEFAULT_ARM_MATERIAL)}>Use the researched CFRP values</button>}>
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
          <MaterialField label="Flexural modulus" unit="GPa" value={material.modulusPa.value / 1e9} testId="vib-modulus"
            onChange={(v) => setMaterial((m) => ({ ...m, modulusPa: scaleRange(m.modulusPa, v * 1e9), label: 'user-entered arm material' }))} />
          <MaterialField label="Density" unit="kg/m³" value={material.densityKgM3} testId="vib-density"
            onChange={(v) => setMaterial((m) => ({ ...m, densityKgM3: v, label: 'user-entered arm material' }))} />
          <MaterialField label="Flexural strength" unit="MPa" value={material.strengthPa.value / 1e6} testId="vib-strength"
            onChange={(v) => setMaterial((m) => ({ ...m, strengthPa: scaleRange(m.strengthPa, v * 1e6), label: 'user-entered arm material' }))} />
          <p className="min-w-[14rem] flex-1 text-caption text-fg-subtle">{material.label}. Change the values for another arm material; the report updates at once.</p>
        </div>
      </Block>

      <Block className="rep-hero" title="Summary" icon={Activity} aside={<RatingChip rating={report.overall} />}>
        <p className="rep-verdict" data-testid="vib-summary">{report.summary}</p>
        <Tiles min={150} className="mt-3">
          <Stat label="Clear of rotor excitation" value={count('good')} unit={`of ${modes.length} modes`} tone="good" caption="First bending modes, all arms" />
          <Stat label="Crossed while throttling" value={count('average')} unit="modes" tone={count('average') ? 'average' : 'good'} />
          <Stat label="Near a hover excitation" value={count('poor')} unit="modes" tone={count('poor') ? 'poor' : 'good'} />
          <Stat label="Lowest safety factor" value={minSafety === null ? '–' : minSafety.toFixed(1)} tone={minSafety === null ? 'unknown' : minSafety < 2 ? 'poor' : 'good'}
            caption={tipMm === null ? undefined : `Tip deflection up to ${tipMm.toFixed(2)} mm at full throttle`} />
        </Tiles>
        <div className="mt-3">
          <Facts items={[
            ['Arms', String(a.arms.length)], ['Width', `${f0(a.frame.armWidth * 1000, 1)} mm`], ['Thickness', `${f0(a.frame.armThickness * 1000, 1)} mm`],
            ['Motor diagonal', `${f0(a.frame.motorDiagonal * 1000)} mm`], ['Modulus', `${(material.modulusPa.value / 1e9).toFixed(0)} GPa (${(material.modulusPa.low / 1e9).toFixed(0)}–${(material.modulusPa.high / 1e9).toFixed(0)})`],
            ['Density', `${material.densityKgM3.toFixed(0)} kg/m³`], ['Strength', `${(material.strengthPa.value / 1e6).toFixed(0)} MPa`],
          ]} />
        </div>
        {(a.aero.airDensityFrom === 'thrust-data' || missing.length > 0) && (
          <div className="mt-3 space-y-2">
            {a.aero.airDensityFrom === 'thrust-data' && <Callout tone="average" icon={TriangleAlert}>No ambient altitude is entered, so rotor speeds use the air density the thrust data was taken at.</Callout>}
            {missing.length > 0 && (
              <Callout tone="average" icon={TriangleAlert} testId="vib-missing">
                Missing: {missing.join('; ')}. Complete them in the <Link className={proseLink} to={`/workshop/${project.id}`}>workshop</Link> and the Flight setup.
              </Callout>
            )}
          </div>
        )}
      </Block>

      <Block title="Suggestions" icon={Lightbulb} aside={report.suggestions.length > 0 && <span className="text-caption text-fg-subtle">{report.suggestions.length} changes</span>}>
        {report.suggestions.length === 0 ? <p className="text-label text-fg-muted">No change is needed: every rated arm mode is clear of the rotor excitation and the arms are strong enough at full throttle.</p> : (
          <div className="rep-cards" data-testid="vib-suggestions">
            {report.suggestions.map((sg, n) => (
              <article key={sg.id} className="rep-card">
                <div className="flex items-start gap-2"><span className="rep-card-rank">{n + 1}</span><span className="rep-card-title">{sg.change}</span></div>
                <div className="rep-fromto"><b>{sg.from}</b><span aria-hidden>→</span><b>{sg.to}</b></div>
                <p className="text-label text-fg-muted">{sg.effect}</p>
                <p className="rep-watch">Watch for: {sg.tradeOff}</p>
              </article>
            ))}
          </div>
        )}
      </Block>

      {worst && (
        <Block title={`Campbell diagram · ${worst.name}`} icon={LineChart}>
          <p className="mb-2 text-caption text-fg-subtle">Arm natural frequencies (bands show the modulus range) against the rotor&apos;s once-per-revolution (1P) and blade-pass (BP) lines. The green band is hover to full throttle: a crossing inside it is a resonance the drone flies through.</p>
          <Campbell arm={worst} />
        </Block>
      )}

      <Block title="Natural frequencies" icon={Waves} wide>
        <div className="rep-scroll">
          <table className="rep-table text-label" data-testid="vib-modes">
            <thead><tr><th>Arm</th><th>Mode</th><th className="n">Frequency</th><th className="n">Range</th><th>Nearest hover excitation</th><th>Rating</th></tr></thead>
            <tbody>
              {report.arms.flatMap((arm) => arm.modes.map((m, i) => (
                <tr key={arm.id + m.mode} className={m.rating === 'poor' ? 'rep-row-poor' : m.rating === 'average' ? 'rep-row-average' : undefined}>
                  <td className="font-medium text-fg">{i === 0 ? arm.name : ''}</td>
                  <td title={m.why}>{m.label}</td>
                  <td className="n">{f0(m.frequencyHz.value, 1)} Hz</td>
                  <td className="n text-fg-subtle">{f0(m.frequencyHz.low)}–{f0(m.frequencyHz.high)} Hz</td>
                  <td>{m.nearest ? <>{m.nearest.source} {f0(m.nearest.frequencyHz)} Hz · <span className="num">{f0(m.nearest.marginPct)}%</span> away</> : '–'}</td>
                  <td><RatingChip rating={m.rating} /></td>
                </tr>
              )))}
            </tbody>
          </table>
        </div>
        <ModeNotes modes={report.arms.flatMap((r) => r.modes.filter((m) => m.rating === 'poor' || m.rating === 'average').map((m) => ({ arm: r.name, m })))} />
      </Block>

      <Block title="Rotor excitation" icon={RotateCw}>
          <div className="rep-scroll">
            <table className="rep-table text-label" data-testid="vib-excitation">
              <thead><tr><th>Arm</th><th className="n">Hover rpm</th><th className="n">Max rpm</th><th className="n">1P Hz</th><th className="n">Blades</th><th className="n">BP Hz</th><th className="n">Tip mass</th><th className="n">Free length</th></tr></thead>
              <tbody>
                {report.arms.map((r) => (
                  <tr key={r.id}>
                    <td className="font-medium text-fg">{r.name}</td>
                    <td className="n">{f0(rpmOf(r.excitation.hover1PHz))}</td>
                    <td className="n">{f0(rpmOf(r.excitation.max1PHz))}</td>
                    <td className="n">{f0(r.excitation.hover1PHz)}–{f0(r.excitation.max1PHz)}</td>
                    <td className="n">{r.input.blades ?? '2*'}</td>
                    <td className="n">{f0(r.excitation.hoverBPHz)}–{f0(r.excitation.maxBPHz)}</td>
                    <td className="n">{r.input.tipMassKg === null ? '–' : `${f0(r.input.tipMassKg * 1000)} g`}</td>
                    <td className="n">{f0(r.input.lengthM * 1000, 1)} mm</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-caption text-fg-subtle">1P and BP ranges run from hover to full throttle.{report.arms.some((r) => r.input.blades === null) && ' * Blade count assumed.'}</p>
        </Block>

        <Block title="Static loads" icon={Weight}>
          <div className="rep-scroll">
            <table className="rep-table text-label" data-testid="vib-static">
              <thead><tr><th>Arm</th><th className="n">Stiffness vert / lat</th><th className="n">Tip deflection hover / max</th><th className="n">Root stress</th><th className="n">Safety factor</th></tr></thead>
              <tbody>
                {report.arms.map((r) => {
                  const sf = r.static.safetyFactor
                  return (
                    <tr key={r.id} className={sf && sf.low < 2 ? 'rep-row-poor' : undefined}>
                      <td className="font-medium text-fg">{r.name}</td>
                      <td className="n">{f0(r.stiffness.verticalNPerM / 1000, 1)} / {f0(r.stiffness.lateralNPerM / 1000, 1)} N/mm</td>
                      <td className="n">{f0(r.static.hoverDeflectionMm, 2)} / {f0(r.static.maxDeflectionMm, 2)} mm</td>
                      <td className="n">{f0(r.static.maxStressMPa, 1)} MPa</td>
                      <td className={`n ${sf && sf.low < 2 ? 'rep-poor' : ''}`}>{sf ? `${f0(sf.value, 1)} (${f0(sf.low, 1)}–${f0(sf.high, 1)})` : '–'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-caption text-fg-subtle">Root stress and safety factor at full-throttle thrust.</p>
        </Block>

      <Block title="Method and limits">
        <ul className="rep-list text-label text-fg-muted">
          <li>First bending: k = 3EI/L³ with the motor and propeller as tip mass and 33/140 of the arm&apos;s own mass (Rayleigh). Second vertical mode: Euler–Bernoulli cantilever, β₂L = 4.694, arm alone.</li>
          <li>A mode within 15 % of a hover excitation is rated poor, one a throttle sweep to full crosses (±10 %) average, otherwise good.</li>
          {report.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      </Block>
    </div>
  )
}

function ModeNotes({ modes }: { modes: { arm: string; m: ModeResult }[] }) {
  if (modes.length === 0) return null
  const seen = new Set<string>()
  const unique = modes.filter(({ m }) => (seen.has(m.mode + m.why) ? false : (seen.add(m.mode + m.why), true)))
  return <div className="mt-3 space-y-2">{unique.map(({ arm, m }) => <Callout key={arm + m.mode} tone={m.rating === 'poor' ? 'poor' : 'average'} icon={TriangleAlert}><b>{m.label}:</b> {m.why}</Callout>)}</div>
}

/** Campbell diagram: frequency against rotor speed, as an inline SVG (prints in the PDF). */
function Campbell({ arm }: { arm: ArmResult }) {
  const W = 640, H = 300, L = 48, R = 16, T = 12, B = 34
  const blades = arm.input.blades ?? 2
  const hoverRpm = rpmOf(arm.excitation.hover1PHz)
  const maxRpm = rpmOf(arm.excitation.max1PHz)
  const modes = arm.modes.filter((m) => m.mode !== 'vertical-2')
  const xMax = Math.max(1000, (maxRpm ?? (hoverRpm ?? 0) * 1.8) * 1.1, ...modes.map((m) => m.frequencyHz.high * 60 * 1.1 / blades))
  const yMax = Math.max(...modes.map((m) => m.frequencyHz.high * 1.15), (blades * xMax) / 60 * 0.6)
  const x = (rpm: number) => L + (rpm / xMax) * (W - L - R)
  const y = (hz: number) => H - B - (Math.min(hz, yMax) / yMax) * (H - T - B)
  const ticks = (max: number) => {
    const step = 10 ** Math.floor(Math.log10(max / 4))
    const s = [1, 2, 5, 10].map((k) => k * step).find((k) => max / k <= 6) ?? step * 10
    return Array.from({ length: Math.floor(max / s) + 1 }, (_, i) => i * s)
  }
  const lineEnd = (k: number) => { const rpm = Math.min(xMax, (yMax * 60) / k); return { x2: x(rpm), y2: y((k * rpm) / 60) } }
  const colors = ['var(--color-accent)', 'var(--color-setpoint)']
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="rep-chart" role="img" aria-label="Campbell diagram" data-testid="vib-campbell">
      {hoverRpm !== null && <rect x={x(hoverRpm)} y={T} width={Math.max(2, x(maxRpm ?? hoverRpm) - x(hoverRpm))} height={H - T - B} fill="var(--color-ok)" opacity={0.12} />}
      {ticks(xMax).map((t) => <g key={`x${t}`}><line x1={x(t)} x2={x(t)} y1={T} y2={H - B} stroke="var(--color-line)" /><text x={x(t)} y={H - B + 14} textAnchor="middle">{t >= 1000 ? `${t / 1000}k` : t}</text></g>)}
      {ticks(yMax).map((t) => <g key={`y${t}`}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--color-line)" /><text x={L - 6} y={y(t) + 3} textAnchor="end">{t}</text></g>)}
      <text x={(L + W - R) / 2} y={H - 4} textAnchor="middle">Rotor speed (rpm)</text>
      <text x={12} y={(T + H - B) / 2} textAnchor="middle" transform={`rotate(-90 12 ${(T + H - B) / 2})`}>Frequency (Hz)</text>
      {modes.map((m, i) => (
        <g key={m.mode}>
          <rect x={L} width={W - L - R} y={y(m.frequencyHz.high)} height={Math.max(1, y(m.frequencyHz.low) - y(m.frequencyHz.high))} fill={colors[i]} opacity={0.15} />
          <line x1={L} x2={W - R} y1={y(m.frequencyHz.value)} y2={y(m.frequencyHz.value)} stroke={colors[i]} strokeWidth={1.5} />
          <text x={W - R - 4} y={y(m.frequencyHz.value) - 4} textAnchor="end" style={{ fill: colors[i] }}>{m.label} {m.frequencyHz.value.toFixed(0)} Hz</text>
        </g>
      ))}
      <line x1={x(0)} y1={y(0)} {...lineEnd(1)} stroke="var(--color-fg-muted)" strokeWidth={1.5} />
      <line x1={x(0)} y1={y(0)} {...lineEnd(blades)} stroke="var(--color-fg-muted)" strokeWidth={1.5} strokeDasharray="5 3" />
      <text x={lineEnd(1).x2 - 4} y={lineEnd(1).y2 + 12} textAnchor="end">1P</text>
      <text x={lineEnd(blades).x2 + 4} y={lineEnd(blades).y2 + 12}>BP ({blades}×)</text>
      <line x1={L} x2={L} y1={T} y2={H - B} stroke="var(--color-line-strong)" />
      <line x1={L} x2={W - R} y1={H - B} y2={H - B} stroke="var(--color-line-strong)" />
    </svg>
  )
}
