import { useState } from 'react'
import { boardHeating, buckResponse, type BuckCase, type ThermalCase } from '@/domain/board-dynamics'
import type { BoardPowerResult } from '@/domain/board-power'

type Props = { result: Extract<BoardPowerResult, { ok: true }>; feedV: number; tempC: number }
const fmt = (n: number) => Number(n.toPrecision(5)).toLocaleString('en-US', { maximumSignificantDigits: 5 })
const thermalFields = {
  contactMohm: 'Per contact (mΩ)', thermalKPerW: 'Thermal R (K/W)', capacityJPerK: 'Heat capacity (J/K)',
  durationS: 'Load duration (s)', limitC: 'Temperature limit (°C)',
} satisfies Record<keyof ThermalCase, string>
const buckFields = {
  inputV: 'Buck input (V)', frequencyKhz: 'Switching (kHz)', inductanceUh: 'Inductance (µH)',
  capacitanceUf: 'Output C (µF)', esrMohm: 'Capacitor ESR (mΩ)', stepA: 'Added load (A)',
  windowUs: 'Open-loop window (µs)', peakLimitA: 'Peak limit (A)', transferMohm: 'Transfer |Z| at fₛ (mΩ)',
} satisfies Record<keyof BuckCase, string>

function useFields<K extends string>(labels: Record<K, string>, fixed?: Partial<Record<K, number>>) {
  const [entries, setEntries] = useState<Partial<Record<K, string>>>({})
  const keys = Object.keys(labels) as K[]
  const raw = (key: K) => fixed?.[key]?.toString() ?? entries[key]?.trim() ?? ''
  const values = keys.every(key => raw(key) !== '')
    ? Object.fromEntries(keys.map(key => [key, Number(raw(key).replace(',', '.'))])) as Record<K, number> : null
  const fields = <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
    {keys.map(key => (
      <label key={key} className="min-w-0 space-y-1 text-caption text-fg-muted">
        <span className="block">{labels[key]}</span>
        <input inputMode="decimal" className="num h-7 w-full min-w-0 rounded-sm border border-field-line bg-chrome px-2 text-label text-fg focus:border-accent disabled:text-fg-muted"
          data-testid={`board-${key}`} disabled={fixed?.[key] !== undefined}
          value={fixed?.[key] !== undefined ? fmt(fixed[key]!) : entries[key] ?? ''}
          onChange={e => setEntries({ ...entries, [key]: e.target.value })} />
      </label>
    ))}
  </div>
  return { fields, values }
}

function Trend({ values, label, unit }: { values: number[]; label: string; unit: string }) {
  if (values.length < 2) return null
  const lo = Math.min(...values), hi = Math.max(...values)
  const points = values.map((v, i) => `${i * 300 / (values.length - 1)},${hi > lo ? 33 - (v - lo) * 30 / (hi - lo) : 18}`)
  return <figure className="space-y-1">
    <figcaption className="text-caption text-fg-muted">{label} · {fmt(lo)}–{fmt(hi)} {unit}</figcaption>
    <svg viewBox="0 0 300 36" className="h-10 w-full rounded-sm bg-chrome" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points.join(' ')} fill="none" stroke="var(--color-accent)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  </figure>
}

function Heat({ result, feedV, tempC }: Props) {
  const { fields, values } = useFields(thermalFields)
  const h = values && boardHeating(result, feedV, tempC, values)
  return <details className="space-y-2 border-t border-line pt-2">
    <summary className="cursor-pointer text-accent">Contact loss and board heating</summary>
    <p className="text-caption text-fg-muted">Start at {fmt(tempC)} °C ambient. Enter measured thermal properties for this assembly and airflow. Each feed and load pin has one equal, fixed contact resistance. Shared pads carry the summed current.</p>
    {fields}
    {h && (h.ok ? <div data-testid="board-heating" className="num space-y-1" data-selectable>
      <p>After {fmt(values.durationS)} s · {fmt(h.endC)} °C · {fmt(h.minLoadV)} V minimum load · {fmt(h.efficiencyPct)}% delivered</p>
      <p>Contacts {fmt(h.contactW)} W · hot copper {fmt(h.copperW)} W · time constant {fmt(h.tauS)} s</p>
      <Trend values={h.temperatures} label={`Board temperature · 0–${fmt(values.durationS)} s`} unit="°C" />
      {h.steadyC !== null ? <p>Continuous load · {fmt(h.steadyC)} °C</p>
        : <p role="alert" className="text-warn">{h.limitS !== null
          ? `Temperature limit at ${fmt(h.limitS)} s if maintained.` : 'Continuous load exceeds the temperature or voltage range.'}</p>}
    </div> : <p role="alert" className="text-warn">{h.problem}</p>)}
    <p className="text-caption text-fg-subtle">One average temperature with copper feedback. Local hot spots, converter heat, thermal gradients and transient loads need separate measurements.</p>
  </details>
}

function Buck({ result, feedV }: Props) {
  const c = result.converter
  const { fields, values } = useFields(buckFields, c ? { inputV: c.inputPowerW / c.inputCurrentA } : undefined)
  const b = values && buckResponse(result, feedV, values)
  return <details className="space-y-2 border-t border-line pt-2">
    <summary className="cursor-pointer text-accent">Buck ripple, load step and conducted noise</summary>
    <p className="text-caption text-fg-muted">Ideal fixed-duty buck feeding {fmt(feedV)} V at {fmt(result.currentA)} A. The extra current starts at turn-on and scales all loads proportionally. Stop the window before feedback responds. Use the lower of saturation and switch limits.</p>
    {fields}
    <p className="text-caption text-fg-muted">Enter the measured transfer impedance from switch input current to receiver voltage at the switching frequency, including filter and fixture.</p>
    {b && (b.ok ? <div data-testid="board-buck" className="num space-y-1" data-selectable>
      <p>Duty {fmt(b.duty * 100)}% · ripple {fmt(b.rippleA)} A and {fmt(b.rippleV * 1000)} mV peak-to-peak</p>
      <p>Peak inductor {fmt(b.peakA)} A · minimum feed {fmt(b.minFeedV)} V · minimum load {fmt(b.minLoadV)} V</p>
      <Trend values={b.cycleMinima} label="Minimum feed per switching cycle" unit="V" />
      <p>Input fundamental · {fmt(b.fundamentalArms)} A RMS · {fmt(b.interferenceVrms * 1000)} mV RMS · {fmt(b.dbuV)} dBµV</p>
    </div> : <p role="alert" className="text-warn">{b.problem}</p>)}
    <p className="text-caption text-fg-subtle">Independent screen at the original copper temperature. Excludes contacts, control response, switching losses, parasitics and radiated emissions. The fundamental alone cannot establish EMC compliance.</p>
  </details>
}

export function BoardDynamics(props: Props) {
  return <><Heat {...props} /><Buck {...props} /></>
}
