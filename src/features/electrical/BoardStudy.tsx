import { Plus, Trash2 } from 'lucide-react'
import { lazy, memo, Suspense, useMemo, useState } from 'react'
import type { BoardDesign, BoardImport } from '../../../electron/ipc/board'
import type { Wire } from '../../../electron/ipc/contract'
import { Button } from '@/components/ui/button'
import { fieldClass } from '@/components/ui/field'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { calculateBoardPower, type BoardPowerResult } from '@/domain/board-power'
import { calculate, DEFAULT_LOAD_CASE } from '@/domain/electrical'
import type { WiringPart } from '@/domain/wiring'

const Preview = lazy(() => import('./BoardPreview').then((module) => ({ default: module.BoardPreview })))
const emptyLoad = () => ({ positivePad: '', returnPad: '', current: '', esc: '' })
export const emptyStudy = () => ({
  voltage: '', copper: '', temp: '20', positivePad: '', returnPad: '', loads: [emptyLoad()],
  converter: false, input: '', efficiency: '',
})
type Study = ReturnType<typeof emptyStudy>
type Load = Study['loads'][number]
type Estimate = Extract<BoardPowerResult, { ok: true }>

const numeric = (s: string) => s.trim() === '' ? NaN : Number(s.replace(',', '.'))
const fmt = (n: number, digits = 2) => n.toLocaleString('en-US', { maximumFractionDigits: digits, useGrouping: false })
const field = cn(fieldClass, 'num w-full disabled:text-fg-muted')

function NumberInput({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="min-w-0 space-y-1 text-fg-muted">
      <span className="block">{label}</span>
      <input className={field} data-testid={`board-${id}`} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  )
}

function Pad({ id, label, value, pads, onChange }: {
  id: string; label: string; value: string; pads: BoardDesign['pads']; onChange: (value: string) => void
}) {
  // A large board can have tens of thousands of pads. Keep each active picker bounded.
  if (pads.length > 300) {
    const query = value.toLowerCase()
    const options = pads.filter((p) => p.id.toLowerCase().includes(query)).slice(0, 100)
    return (
      <div className="min-w-0">
        <input list={id} className={field} placeholder={label} value={value} aria-label={label} data-testid={`board-${id}`}
          onChange={(e) => onChange(e.target.value)} />
        <datalist id={id}>{options.map((p) => <option key={p.id} value={p.id}>{p.net}</option>)}</datalist>
      </div>
    )
  }
  return (
    <Select className="w-full" aria-label={label} data-testid={`board-${id}`} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{label}</option>
      {pads.map((p) => <option key={p.id} value={p.id}>{p.id} · {p.net}</option>)}
    </Select>
  )
}

/** Top projection in board millimetres. Pads are markers and the frame shows extents, not milling geometry. */
const Routes = memo(function Routes({ board, positive, ground, peak }: {
  board: BoardDesign; positive?: string; ground?: string; peak?: number
}) {
  const { widthMm: w, heightMm: h } = board
  const unit = Math.max(w / 330, h / 154)
  const [net, setNet] = useState('')
  const [layer, setLayer] = useState('')
  const layers = useMemo(() => [...new Set(board.tracks.map((t) => t.layer))].sort(), [board])
  const nets = useMemo(() => [...new Set(board.tracks.map((t) => t.net).filter(Boolean))].sort(), [board])
  const focus = nets.includes(net) ? net : ''
  const matches = board.tracks.filter((t) => t.net === focus && (!layer || layer === t.layer))
  const color = (net: string) => net && net === positive ? 'var(--color-accent)' : net && net === ground ? 'var(--color-setpoint)' : 'var(--color-fg-subtle)'
  const detailed = board.tracks.length + board.pads.length <= 4000
  const shown = (net: string) => focus ? net === focus : detailed || net === positive || net === ground
  return (
    <div>
      <svg className="h-44 w-full rounded-sm bg-chrome" role="img" aria-label="Copper tracks and reference labels, top projection"
        viewBox={`${-w / 2 - unit * 10} ${-h / 2 - unit * 10} ${w + unit * 20} ${h + unit * 20}`}>
        <rect x={-w / 2} y={-h / 2} width={w} height={h} fill="#153832" stroke="#41736a" strokeWidth={unit} />
        {board.tracks.map((t, i) => shown(t.net) && (!layer || layer === t.layer) && (
          <line key={i} x1={t.x1} y1={-t.y1} x2={t.x2} y2={-t.y2} strokeLinecap="round" strokeWidth={Math.max(unit, t.widthMm)}
            stroke={peak === i ? 'var(--color-warn)' : color(t.net)}>
            <title>{t.net} · {t.layer} · {fmt(t.lengthMm, 3)} × {fmt(t.widthMm, 3)} mm</title>
          </line>
        ))}
        {board.pads.map((p) => shown(p.net) && (!layer || p.layers.includes(layer)) && (
          <circle key={p.id} cx={p.x} cy={-p.y} r={unit * 4} strokeWidth={unit * 1.8} stroke="#efbe68" fill="var(--color-bg)">
            <title>{p.id} · {p.net} · {p.layers.join(', ')}</title>
          </circle>
        ))}
        {board.components.length <= 80 && board.components.map((c, i) => (
          <text key={i} x={c.x} y={-c.y - unit * 8} textAnchor="middle" fill="white" stroke="#111b1f" strokeWidth={unit * 3}
            paintOrder="stroke" fontFamily="var(--font-mono)" fontSize={unit * 12}><title>{c.ref}</title>{c.ref.length > 10 ? c.ref.slice(0, 9) + '…' : c.ref}</text>
        ))}
      </svg>
      <div className="mt-1 grid grid-cols-2 gap-2">
        <Select aria-label="Copper layer" value={layer} onChange={(e) => setLayer(e.target.value)}>
          <option value="">All copper layers</option>
          {layers.map((l) => <option key={l}>{l}</option>)}
        </Select>
        <input type="search" list="board-nets" className={field} value={net} onChange={(e) => setNet(e.target.value)}
          aria-label="Inspect net" placeholder="Inspect net…" data-testid="board-net" />
        <datalist id="board-nets">
          {nets.filter((n) => n.toLowerCase().includes(net.toLowerCase())).slice(0, 150).map((n) => <option key={n} value={n} />)}
        </datalist>
      </div>
      <p className="mt-1 text-caption text-fg-subtle" data-testid="board-route-length">
        {focus ? `${matches.length} straight segments · ${fmt(matches.reduce((total, t) => total + t.lengthMm, 0), 3)} mm`
          : net ? 'Select an exact net name to isolate its tracks.' : detailed ? 'Board extents' : 'Select a net to see its tracks.'}
        {' · '}<span className="text-accent">Feed +</span> · <span className="text-setpoint">Return</span>{peak !== undefined && <> · <span className="text-warn">Peak density</span></>}
      </p>
    </div>
  )
})

function Bench({ result, feed }: { result: Estimate; feed: number }) {
  const [readings, setReadings] = useState<Record<number, string>>({})
  const volts = result.loads.map((_, i) => numeric(readings[i] ?? ''))
  const valid = volts.every((v) => v > 0 && v <= feed)
  const measuredW = result.loads.reduce((sum, l, i) => sum + l.currentA * volts[i]!, 0)
  const measuredPct = 100 * (measuredW / result.boardInputW)
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer text-accent" data-testid="board-bench">Compare with a bench measurement</summary>
      <p className="text-caption text-fg-muted">Use measured feed voltage and load currents at the same operating point. Measure across each load’s own pads. Editing the case clears these readings.</p>
      {result.loads.map((load, i) => (
        <div key={i} className="grid grid-cols-2 items-end gap-2">
          <NumberInput id={'measured-' + i} label={load.positivePad + ' / ' + load.returnPad + ' (V)'}
            value={readings[i] ?? ''} onChange={(v) => setReadings({ ...readings, [i]: v })} />
          {volts[i]! > 0 && volts[i]! <= feed &&
            <span className="num">Predicted − measured · {fmt(1000 * (load.voltageV - volts[i]!))} mV</span>}
        </div>
      ))}
      {valid ? <p className="num" data-testid="board-comparison">
        From readings · {fmt(measuredPct, 3)}% · {fmt(result.boardInputW - measuredW, 4)} W loss · Prediction error {fmt(result.efficiencyPct - measuredPct, 3)} percentage points
      </p> : <p className="text-fg-muted">Enter a positive voltage up to the feed voltage for each output.</p>}
      <p className="text-caption text-fg-subtle">Assumes all supply current reaches the listed loads. Excludes converter loss, auxiliary loads and instrument uncertainty.</p>
    </details>
  )
}

function Results({ result, board, study }: { result: Estimate; board: BoardDesign; study: Study }) {
  const peak = result.bottleneck
  const track = board.tracks[peak.trackId]!
  return (
    <div className="space-y-2 border-t border-line pt-2" data-testid="board-results" data-selectable>
      <div className="grid grid-cols-3 gap-2">
        {[
          ['Current', fmt(result.currentA) + ' A'],
          ['Copper loss', fmt(result.copperLossW, 4) + ' W'],
          ['Distribution efficiency', fmt(result.efficiencyPct, 3) + '%'],
        ].map(([key, value]) => <div key={key}><span className="text-fg-muted">{key}</span><div className="num mt-0.5">{value}</div></div>)}
      </div>
      {result.loads.map((load, i) => (
        <p key={i} className="break-words">
          {load.positivePad} / {load.returnPad} · <span className="num">{fmt(load.voltageV, 4)} V · {fmt(load.powerW, 3)} W</span>
          <span className="text-fg-muted"> · {fmt(load.positiveDropV * 1000)} mV feed + {fmt(load.returnDropV * 1000)} mV return</span>
        </p>
      ))}
      {result.converter && <p>With power unit · {fmt(result.converter.overallEfficiencyPct, 3)}% overall · {fmt(result.converter.inputCurrentA, 3)} A input · {fmt(result.converter.lossW, 3)} W converter loss</p>}
      <p className="text-warn">Peak density · {peak.net} · {track.layer} · {fmt(track.widthMm, 3)} mm wide · {fmt(peak.densityAmm2)} A/mm²</p>
      {!study.loads.some((load) => load.esc)
        ? <Bench result={result} feed={numeric(study.voltage)} key={JSON.stringify(study)} />
        : <p className="text-caption text-fg-muted">Switch from ESC ratings to measured amps for a bench comparison.</p>}
      <details>
        <summary className="cursor-pointer text-accent">Trace results ({result.segments.length})</summary>
        <div className="mt-2 max-h-40 overflow-auto">
          <table className="num w-full text-right">
            <thead className="sticky top-0 bg-raised text-fg-muted"><tr><th className="text-left">Layer · net</th><th>mm</th><th>mΩ</th><th>A</th><th>A/mm²</th><th>mV</th><th>mW</th></tr></thead>
            <tbody>
              {result.segments.map((s) => <tr key={s.trackId} className="border-t border-line">
                <td className="text-left">{board.tracks[s.trackId]!.layer} · {s.net}</td>
                <td>{fmt(s.lengthMm)}</td><td>{fmt(s.resistanceMohm, 3)}</td><td>{fmt(s.currentA)}</td><td>{fmt(s.densityAmm2)}</td>
                <td>{fmt(s.dropV * 1000, 3)}</td><td>{fmt(s.lossW * 1000, 3)}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

export function BoardStudy({ source, study, onChange, parts, wires }: {
  source: BoardImport; study: Study; onChange: (next: Study) => void; parts: WiringPart[]; wires: Wire[]
}) {
  const { board } = source
  const [preview, setPreview] = useState(false)
  const [search, setSearch] = useState('')
  const terms = search.trim().toLowerCase()
  const markings = useMemo(() => board.silkscreen.filter((s) => s.text.toLowerCase().includes(terms)), [board, terms])
  const blocked = board.unsupportedNets.includes('*')
  const set = (patch: Partial<Study>) => onChange({ ...study, ...patch })
  const update = (i: number, patch: Partial<Load>) => set({ loads: study.loads.map((row, j) => i === j ? { ...row, ...patch } : row) })
  const escs = useMemo(() => calculate(parts, wires, DEFAULT_LOAD_CASE).escs.filter((e) => e.current.value !== null && e.current.value > 0), [parts, wires])
  const pads = useMemo(() => board.pads.filter((p) => p.net), [board])
  const positive = pads.find((p) => p.id === study.positivePad)?.net
  const ground = pads.find((p) => p.id === study.returnPad)?.net
  const result = useMemo(() => {
    if (blocked || !study.positivePad || !study.returnPad || study.loads.some((l) => !l.positivePad || !l.returnPad)) return null
    return calculateBoardPower(board, {
      voltageV: numeric(study.voltage), copperUm: numeric(study.copper), tempC: numeric(study.temp),
      positivePad: study.positivePad, returnPad: study.returnPad,
      loads: study.loads.map((l) => ({
        positivePad: l.positivePad, returnPad: l.returnPad,
        currentA: l.esc ? escs.find((e) => e.partId === l.esc)?.current.value ?? NaN : numeric(l.current),
      })),
      converter: study.converter ? { inputVoltageV: numeric(study.input), efficiencyPct: numeric(study.efficiency) } : undefined,
    })
  }, [study, board, escs, blocked])
  const warnings = [...board.warnings, ...source.asset.warnings]
  const missing = board.components.filter((c) => !c.hasModel).length

  return (
    <>
      <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-[1.2fr_1fr]">
        <div className="min-w-0">
          <div className="mb-2 flex gap-1">
            <Button size="sm" aria-pressed={!preview} variant={preview ? 'ghost' : 'secondary'} data-testid="board-routes" onClick={() => setPreview(false)}>Copper routes</Button>
            <Button size="sm" aria-pressed={preview} variant={preview ? 'secondary' : 'ghost'} data-testid="board-show-3d" onClick={() => setPreview(true)}>3D assembly</Button>
          </div>
          {preview
            ? <div className="relative h-[220px]"><Suspense fallback="Loading 3D model…"><Preview asset={source.asset} /></Suspense></div>
            : <Routes board={board} positive={positive} ground={ground} peak={result?.ok ? result.bottleneck.trackId : undefined} />}
        </div>
        <div className="min-w-0">
          <h3 className="truncate font-semibold" title={board.name}>{board.name}</h3>
          <p className="num my-1">{fmt(board.widthMm, 3)} × {fmt(board.heightMm, 3)} × {fmt(board.thicknessMm, 3)} mm</p>
          <p className="text-caption text-fg-muted">{board.tracks.length} tracks · {board.pads.length} pads · Blender {source.mode === 'mcp' ? 'MCP' : 'headless'}</p>
          {source.asset.hull?.reason && <p className="text-caption text-warn">{source.asset.hull.reason}</p>}
          <p className="mt-2">{board.components.length} footprints {missing > 0 && <span className="text-warn">· {missing} without models</span>}</p>
          <ul className="mt-1 max-h-24 overflow-auto border-t border-line" data-selectable>
            {board.components.map((c, i) => <li key={i} className="flex gap-2 border-b border-line py-1">
              <span className={c.hasModel ? 'num' : 'num text-warn'}>{c.ref}</span>
              <span className="min-w-0 flex-1 break-words">{c.value}</span>
              <span className="text-fg-muted">{c.side} · {fmt(c.rotationDeg)}°</span>
            </li>)}
          </ul>
          <details className="mt-1 text-caption">
            <summary className="cursor-pointer text-accent" data-testid="board-markings">Silkscreen ({board.silkscreen.length}) and source</summary>
            <input className={field} aria-label="Filter silkscreen" placeholder="Find a label…" value={search} onChange={(e) => setSearch(e.target.value)} />
            <ul className="my-1 max-h-28 overflow-auto" data-selectable>
              {markings.slice(0, 200).map((s, i) => <li key={i} className="flex justify-between gap-2 py-0.5"><span className="whitespace-pre-wrap">{s.text}</span>
                <span className="num shrink-0 text-fg-muted">{s.side} · {fmt(s.x)}, {fmt(s.y)} mm</span></li>)}
            </ul>
            {markings.length > 200 && <p>Showing 200 of {markings.length}. Refine the filter to narrow the list.</p>}
            <p data-selectable className="break-all text-fg-muted">Board file SHA-256 · {board.sourceSha256}</p>
          </details>
        </div>
      </div>
      {warnings.length > 0 && <details className="text-warn">
        <summary className="cursor-pointer">Import warnings ({warnings.length}) · {warnings[0]?.slice(0, 80)}</summary>
        <ul className="max-h-28 list-disc overflow-auto break-words pl-4" data-selectable>{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
      </details>}
      {blocked && <p role="alert" data-testid="board-blocked" className="text-warn">DC estimate unavailable. Resolve the reported design-rule or connectivity issues and import again.</p>}
      {!blocked && <>
        <div className="space-y-2 border-t border-line pt-2">
          <h3 className="font-semibold">DC distribution</h3>
          <div className="grid grid-cols-3 gap-2">
            <NumberInput id="voltage" label="Feed voltage (V)" value={study.voltage} onChange={(voltage) => set({ voltage })} />
            <NumberInput id="copper" label="Copper thickness (µm)" value={study.copper} onChange={(copper) => set({ copper })} />
            <NumberInput id="temp" label="Copper temperature (°C)" value={study.temp} onChange={(temp) => set({ temp })} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Pad id="positive" label="Feed +" value={study.positivePad} pads={pads} onChange={(positivePad) => set({ positivePad })} />
            <Pad id="return" label="Feed return" value={study.returnPad} pads={pads} onChange={(returnPad) => set({ returnPad })} />
          </div>
          <label className="flex items-center gap-2 text-fg-muted">
            <input type="checkbox" checked={study.converter} onChange={(e) => set({ converter: e.target.checked })} />
            Include upstream power unit
          </label>
          {study.converter && <div className="grid grid-cols-2 gap-2">
            <NumberInput id="input" label="Input voltage (V)" value={study.input} onChange={(input) => set({ input })} />
            <NumberInput id="efficiency" label="Converter efficiency at load (%)" value={study.efficiency} onChange={(efficiency) => set({ efficiency })} />
          </div>}
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">Output pads and loads</h3>
            <Button size="sm" onClick={() => set({ loads: [...study.loads, emptyLoad()] })} disabled={study.loads.length >= 24}><Plus /> Add load</Button>
          </div>
          {study.loads.map((load, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_28px] items-center gap-2 max-sm:[&>*:nth-child(3)]:col-start-1 sm:grid-cols-[1fr_1fr_1fr_80px_28px]">
              <Pad id={`load-positive-${i}`} label={`Load ${i + 1} +`} value={load.positivePad} pads={pads} onChange={(positivePad) => update(i, { positivePad })} />
              <Pad id={`load-return-${i}`} label={`Load ${i + 1} return`} value={load.returnPad} pads={pads} onChange={(returnPad) => update(i, { returnPad })} />
              <Select aria-label={`Load ${i + 1} current source`} value={load.esc} onChange={(e) => update(i, { esc: e.target.value })}>
                <option value="">Enter amps</option>
                {escs.map((e) => <option key={e.partId} value={e.partId} disabled={study.loads.some((l, j) => j !== i && l.esc === e.partId)}>{e.name} · max</option>)}
              </Select>
              <input inputMode="decimal" className={field} aria-label={`Load ${i + 1} current in A`} data-testid={`board-current-${i}`}
                placeholder="A" value={load.esc ? String(escs.find((e) => e.partId === load.esc)?.current.value ?? '') : load.current}
                disabled={!!load.esc} onChange={(e) => update(i, { current: e.target.value })} />
              <Button size="icon" variant="ghost" aria-label={`Remove load ${i + 1}`} disabled={study.loads.length === 1}
                onClick={() => set({ loads: study.loads.filter((_, j) => i !== j) })}><Trash2 /></Button>
            </div>
          ))}
          <p className="text-caption text-fg-subtle">Use supply current in amps. Wired ESCs with known motor ratings provide their summed motor maxima, excluding ESC losses.</p>
        </div>
        {result?.ok ? <Results board={board} result={result} study={study} /> : <p className={result ? 'text-warn' : 'text-fg-muted'} role="status">
          {result?.problem ?? 'Select both feed and load pad pairs to check the current path.'}
        </p>}
      </>}
      <p className="text-caption leading-relaxed text-fg-subtle">DC estimates use trace centerlines, uniform copper and ideal contacts. Planes and vias need separate analysis. Verify fabrication rules, heating, switching behavior and current ratings before manufacture.</p>
    </>
  )
}
