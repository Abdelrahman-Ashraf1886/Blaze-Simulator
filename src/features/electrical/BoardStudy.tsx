import { Plus, Trash2 } from 'lucide-react'
import { lazy, memo, Suspense, useEffect, useMemo, useState } from 'react'
import type { BoardDesign, BoardImport } from '../../../electron/ipc/board'
import type { BoardPath, Wire } from '../../../electron/ipc/contract'
import { Loading } from '@/components/loading'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { fieldClass } from '@/components/ui/field'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { studyWithPorts } from '@/domain/board-ports'
import type { BoardPowerCase, BoardPowerResult, BoardSegmentPower } from '@/domain/board-power'
import { calculate, DEFAULT_LOAD_CASE } from '@/domain/electrical'
import type { WiringPart } from '@/domain/wiring'
import { BoardDynamics } from './BoardDynamics'

const Preview = lazy(() => import('./BoardPreview').then((module) => ({ default: module.BoardPreview })))
const emptyLoad = () => ({ positivePad: '', returnPad: '', current: '', esc: '' })
export const emptyStudy = () => ({
  voltage: '', copper: '', temp: '20', positivePad: '', returnPad: '', loads: [emptyLoad()],
  converter: false, input: '', efficiency: '',
  stack: false, plating: '', pitch: '0.5', terminalLayer: 'F.Cu' as 'F.Cu' | 'B.Cu',
})
type Study = ReturnType<typeof emptyStudy>
type Load = Study['loads'][number]
type Estimate = Extract<BoardPowerResult, { ok: true }>

const numeric = (s: string) => s.trim() === '' ? NaN : Number(s.replace(',', '.'))
const fmt = (n: number, digits = 2) => n.toLocaleString('en-US', { maximumFractionDigits: digits, useGrouping: false })
const counted = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's')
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
  board: BoardDesign; positive?: string; ground?: string; peak?: BoardSegmentPower
}) {
  const { widthMm: w, heightMm: h } = board
  const unit = Math.max(w / 330, h / 154)
  const [net, setNet] = useState('')
  const [layer, setLayer] = useState('')
  const layers = useMemo(() => board.layers?.map(l => l.name) ?? [...new Set(board.tracks.map(t => t.layer))].sort(), [board])
  const nets = useMemo(() => [...new Set([...board.tracks, ...board.pads, ...(board.vias ?? []), ...(board.pours ?? [])]
    .map(t => t.net).filter(Boolean))].sort(), [board])
  const focus = nets.includes(net) ? net : ''
  const color = (net: string) => net && net === positive ? 'var(--color-accent)' : net && net === ground ? 'var(--color-setpoint)' : 'var(--color-fg-subtle)'
  const detailed = board.tracks.length + board.pads.length + (board.vias?.length ?? 0) + (board.pours?.length ?? 0) <= 4000
  const shown = (net: string) => focus ? net === focus : detailed || net === positive || net === ground
  const tracks = board.tracks.filter(t => shown(t.net) && (!layer || layer === t.layer))
  const pads = board.pads.filter(p => shown(p.net) && (!layer || p.layers.includes(layer) || p.layers.includes('*.Cu')))
  const pours = board.pours?.filter(p => shown(p.net) && (!layer || layer === p.layer)) ?? []
  const vias = board.vias?.filter(v => shown(v.net) && (!layer || v.layers.includes(layer))) ?? []
  const peakTrack = peak && board.tracks[peak.trackId]
  const peakVisible = peak && shown(peak.net) && (!layer || peakTrack?.layer === layer || peak.layer?.split(' → ').includes(layer))
  // Guard the DOM even for a single net containing tens of thousands of
  // objects. Never display a partial route that could look like an open net.
  const crowded = tracks.length + pads.length + vias.length + pours.length > 4000
  return (
    <div>
      <svg className="h-44 w-full rounded-sm bg-chrome" role="img" aria-label="Copper tracks and reference labels, top projection"
        viewBox={`${-w / 2 - unit * 10} ${-h / 2 - unit * 10} ${w + unit * 20} ${h + unit * 20}`}>
        <rect x={-w / 2} y={-h / 2} width={w} height={h} fill="#153832" stroke="#41736a" strokeWidth={unit} />
        {!crowded && pours.map((p, i) => (
          <path key={i} fill={color(p.net)} fillOpacity=".45" fillRule="evenodd"
            d={[p.outer, ...p.holes].map(r => 'M' + r.map(([x, y]) => x + ',' + -y).join('L') + 'Z').join('')}>
            <title>{p.net} · {p.layer} · filled copper</title>
          </path>
        ))}
        {!crowded && tracks.map((t, i) => (
          <line key={i} x1={t.x1} y1={-t.y1} x2={t.x2} y2={-t.y2} strokeLinecap="round" strokeWidth={Math.max(unit, t.widthMm)}
            stroke={peakTrack === t ? 'var(--color-warn)' : color(t.net)}>
            <title>{t.net} · {t.layer} · {fmt(t.lengthMm, 3)} × {fmt(t.widthMm, 3)} mm</title>
          </line>
        ))}
        {!crowded && vias.map((v, i) => (
          <circle key={i} cx={v.x} cy={-v.y} r={(v.diameterMm + v.drillMm) / 4}
            fill="var(--color-bg)" stroke={color(v.net)} strokeWidth={(v.diameterMm - v.drillMm) / 2}>
            <title>{v.net} · via · {v.drillMm} mm drill</title>
          </circle>
        ))}
        {!crowded && pads.map(p => (
          <circle key={p.id} cx={p.x} cy={-p.y} r={unit * 4} strokeWidth={unit * 1.8} stroke="#efbe68" fill="var(--color-bg)">
            <title>{p.id} · {p.net} · {p.layers.join(', ')}</title>
          </circle>
        ))}
        {!crowded && peakVisible && peak.trackId < 0 && peak.xMm !== undefined && peak.yMm !== undefined &&
          <circle cx={peak.xMm} cy={-peak.yMm} r={unit * 7} fill="none" stroke="var(--color-warn)" strokeWidth={2 * unit} />}
        {board.components.length <= 80 && board.components.map((c, i) => (
          <text key={i} x={c.x} y={-c.y - unit * 8} textAnchor="middle" fill="white" stroke="#111b1f" strokeWidth={unit * 3}
            paintOrder="stroke" fontFamily="var(--font-mono)" fontSize={unit * 12}><title>{c.ref}</title>{c.ref.length > 10 ? c.ref.slice(0, 9) + '…' : c.ref}</text>
        ))}
      </svg>
      {crowded && <p className="text-caption text-warn">More than 4,000 items. Narrow the layer or net to draw the copper. Calculations use the full layout.</p>}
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
        {focus ? `${counted(tracks.length, 'straight segment')} · ${fmt(tracks.reduce((total, t) => total + t.lengthMm, 0), 3)} mm`
          : net ? 'Select an exact net name to isolate its tracks.' : detailed ? 'Board extents' : 'Select a net to see its tracks.'}
        {(detailed || focus) && <>{' · '}{counted(vias.length, 'via')} · {counted(pours.length, 'fill')}</>}
        {' · '}<span className="text-accent">Feed +</span> · <span className="text-setpoint">Return</span>{!crowded && peakVisible && <> · <span className="text-warn">Peak density</span></>}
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
  const layer = (s: BoardSegmentPower) => s.layer ?? board.tracks[s.trackId]?.layer
  const rows = useMemo(() => result.segments.length > 200
    ? result.segments.toSorted((a, b) => b.lossW - a.lossW).slice(0, 200) : result.segments, [result])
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
      {result.mesh && <p data-testid="board-mesh" className="text-caption text-fg-muted">Meshed rails · {fmt(result.mesh.pitchMm, 4)} mm refined grid · {result.mesh.nodes} nodes · {result.mesh.edges} links · worst terminal drop change {fmt(100 * result.mesh.relativeChange)}%. Refinement checks terminal drops only. Local density can be sensitive to grid spacing.</p>}
      <p className="text-warn">Peak density · {peak.net} · {layer(peak)} · {peak.kind ?? 'track'}
        {peak.xMm !== undefined && peak.yMm !== undefined && <> at ({fmt(peak.xMm, 3)}, {fmt(peak.yMm, 3)}) mm</>}
        {peak.trackId >= 0 && <> · {fmt(board.tracks[peak.trackId]!.widthMm, 3)} mm wide</>} · {fmt(peak.densityAmm2)} A/mm²</p>
      {!study.loads.some((load) => load.esc)
        ? <Bench result={result} feed={numeric(study.voltage)} key={JSON.stringify(study)} />
        : <p className="text-caption text-fg-muted">Switch from ESC ratings to measured amps for a bench comparison.</p>}
      <details>
        <summary className="cursor-pointer text-accent">Copper elements ({result.segments.length})</summary>
        {rows.length < result.segments.length && <p className="text-caption text-fg-muted">Showing the 200 highest losses. Totals include all elements.</p>}
        <div className="mt-2 max-h-40 overflow-auto">
          <table className="num w-full text-right">
            <thead className="sticky top-0 bg-raised text-fg-muted"><tr><th className="text-left">Layer · net</th><th>mm</th><th>mΩ</th><th>A</th><th>A/mm²</th><th>mV</th><th>mW</th></tr></thead>
            <tbody>
              {rows.map((s, id) => <tr key={id} className="border-t border-line">
                <td className="text-left">{layer(s)} · {s.net} · {s.kind ?? 'track'}
                  {s.xMm !== undefined && s.yMm !== undefined && <span className="block text-fg-muted">{fmt(s.xMm, 3)}, {fmt(s.yMm, 3)} mm</span>}</td>
                <td>{fmt(s.lengthMm)}</td><td>{fmt(s.resistanceMohm, 3)}</td><td>{fmt(s.currentA)}</td><td>{fmt(s.densityAmm2)}</td>
                <td>{fmt(s.dropV * 1000, 3)}</td><td>{fmt(s.lossW * 1000, 3)}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </details>
      <BoardDynamics result={result} feedV={numeric(study.voltage)} tempC={numeric(study.temp)} />
    </div>
  )
}

export function BoardStudy({ source, study, onChange, parts, wires, mounts, onApply }: {
  mounts: string[]
  onApply: ((feed: BoardPath) => void) | undefined
  source: BoardImport; study: Study; onChange: (next: Study) => void; parts: WiringPart[]; wires: Wire[]
}) {
  const { board } = source
  const [preview, setPreview] = useState(false)
  const [search, setSearch] = useState('')
  const terms = search.trim().toLowerCase()
  const markings = useMemo(() => board.silkscreen.filter((s) => s.text.toLowerCase().includes(terms)), [board, terms])
  const blocked = board.unsupportedNets.includes('*')
  const escs = useMemo(() => calculate(parts, wires, DEFAULT_LOAD_CASE).escs.filter((e) => e.current.value !== null && e.current.value > 0), [parts, wires])
  const pads = useMemo(() => board.pads.filter((p) => p.net), [board])
  const positive = pads.find((p) => p.id === study.positivePad)?.net
  const ground = pads.find((p) => p.id === study.returnPad)?.net
  const load = useMemo<BoardPowerCase | null>(() => {
    if (blocked || !study.positivePad || !study.returnPad || study.loads.some((l) => !l.positivePad || !l.returnPad)) return null
    return {
      voltageV: numeric(study.voltage), copperUm: numeric(study.copper), tempC: numeric(study.temp),
      sheetPitchMm: numeric(study.pitch), platingUm: numeric(study.plating), terminalLayer: study.terminalLayer, useStackCopper: study.stack,
      positivePad: study.positivePad, returnPad: study.returnPad,
      loads: study.loads.map((l) => ({
        positivePad: l.positivePad, returnPad: l.returnPad,
        currentA: l.esc ? escs.find((e) => e.partId === l.esc)?.current.value ?? NaN : numeric(l.current),
      })),
      converter: study.converter ? { inputVoltageV: numeric(study.input), efficiencyPct: numeric(study.efficiency) } : undefined,
    }
  }, [study, escs, blocked])
  const manual = study.loads.length > 1 || !!board.pours?.some(p => p.net === positive || p.net === ground)
    || board.tracks.length + board.pads.length + (board.vias?.length ?? 0) > 1000
  // Keep the answer tied to the selected board and values (including any
  // derived ESC ratings). Hide it on the first edit and cancel stale solves.
  type Result = ReturnType<typeof studyWithPorts>
  type Job = { board: BoardDesign; load: BoardPowerCase; key: string }
  const key = JSON.stringify(load)
  const [request, setRequest] = useState<Job | null>(null)
  const [answer, setAnswer] = useState<{ job: Job; result: Result } | null>(null)
  const set = (patch: Partial<Study>) => {
    setRequest(null)
    setAnswer(null)
    onChange({ ...study, ...patch })
  }
  const update = (i: number, patch: Partial<Load>) => set({ loads: study.loads.map((row, j) => i === j ? { ...row, ...patch } : row) })
  const job = manual && request?.key === key && request.board === board ? request : null
  const pending = !!job && answer?.job !== job
  useEffect(() => {
    if (!job || !pending) return
    const fail = () => setAnswer({ job, result: { ok: false, problem: 'The copper solver could not run. Check the application build.' } })
    let worker: Worker | undefined
    try {
      worker = new Worker(new URL('./board-worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = ({ data }: MessageEvent<Result>) => setAnswer({ job, result: data })
      worker.onerror = fail
      worker.postMessage({ board: job.board, load: job.load })
    } catch {
      fail()
    }
    return () => worker?.terminate()
  }, [job, pending])
  const automatic = useMemo(() => !manual && load ? studyWithPorts(board, load) : null, [manual, board, load])
  const result = job && answer?.job === job ? answer.result : automatic
  // For one source and one sink the fixed-temperature linear network is
  // exactly equivalent to a loop resistance. Multiple independent ESC taps
  // cannot be reduced this way when throttle ratios vary during flight.
  const tap = result?.ok && !result.converter && result.loads.length === 1 ? result.loads[0] : undefined
  const resistance = result?.ok && tap ? result.copperLossW / result.currentA ** 2 : 0
  const matrix = result?.portsOhm
  const drilled = !!board.vias?.length || board.pads.some(p => !!p.drillMm)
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
            ? <div className="relative h-[220px]"><Suspense fallback={<Loading>Loading 3D model…</Loading>}><Preview asset={source.asset} /></Suspense></div>
            : <Routes board={board} positive={positive} ground={ground} peak={result?.ok ? result.bottleneck : undefined} />}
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
        <summary className="cursor-pointer">Import warnings ({warnings.length}) · {warnings[0]!.length > 80 ? warnings[0]!.slice(0, 79) + '…' : warnings[0]}</summary>
        <ul className="max-h-28 list-disc overflow-auto break-words pl-4" data-selectable>{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
      </details>}
      {blocked && <p role="alert" data-testid="board-blocked" className="text-warn">DC estimate unavailable. Resolve the reported design-rule or connectivity issues and import again.</p>}
      {!blocked && <>
        <div className="space-y-2 border-t border-line pt-2">
          <h3 className="font-semibold">DC distribution</h3>
          <div className="grid grid-cols-3 gap-2">
            <NumberInput id="voltage" label="Feed voltage (V)" value={study.voltage} onChange={(voltage) => set({ voltage })} />
            {study.stack ? <p className="text-caption text-fg-muted">Copper thickness from CAD</p>
              : <NumberInput id="copper" label="Copper thickness (µm)" value={study.copper} onChange={(copper) => set({ copper })} />}
            <NumberInput id="temp" label="Copper temperature (°C)" value={study.temp} onChange={(temp) => set({ temp })} />
          </div>
          {board.layers?.every(l => l.copperUm) && <Checkbox data-testid="board-stack" checked={study.stack} onChange={e => set({ stack: e.target.checked })}>
            Use imported foil · {board.layers.map(l => l.name + ' ' + l.copperUm + ' µm').join(' · ')}
          </Checkbox>}
          {board.layers && (drilled || !!board.pours?.length) && <div className="grid grid-cols-3 gap-2">
            {drilled && <NumberInput id="plating" label="Barrel plating (µm)" value={study.plating} onChange={plating => set({ plating })} />}
            {board.pads.some(p => !!p.drillMm) && <label className="min-w-0 space-y-1 text-fg-muted">
              <span className="block">Through-hole contacts</span>
              <Select className="w-full" data-testid="board-terminal" value={study.terminalLayer}
                onChange={e => set({ terminalLayer: e.target.value === 'B.Cu' ? 'B.Cu' : 'F.Cu' })}>
                <option value="F.Cu">Front</option><option value="B.Cu">Back</option>
              </Select>
            </label>}
            {!!board.pours?.length && <NumberInput id="pitch" label="Coarse grid (mm)" value={study.pitch} onChange={pitch => set({ pitch })} />}
          </div>}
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
        {manual && load && <Button size="sm" data-testid="board-solve" onClick={() => setRequest(pending ? null : { board, load, key })}>
          {pending ? 'Cancel calculation' : 'Solve copper network'}
        </Button>}
        {result?.ok && <div className="space-y-1 border-t border-line pt-2">
          {tap && resistance > 0 && Number.isFinite(resistance) ? <>
            <Button size="sm" data-testid="board-apply" disabled={!onApply} onClick={() => onApply?.({
              resistanceOhm: resistance, tempC: numeric(study.temp), positivePad: study.positivePad, returnPad: study.returnPad,
              outputPositivePad: tap.positivePad, outputReturnPad: tap.returnPad,
            })}>Use {fmt(resistance * 1000, 3)} mΩ as flight ESC feed</Button>
            <p className="text-caption text-fg-muted">{!onApply && 'Mount the board first. '}All motors share this output. Flight uses fixed-temperature copper only. Contacts, heating and switching stay in the study.</p>
          </> : matrix && result.loads.length === mounts.length ? <>
            <p>Flight mapping at {study.temp} °C · loop resistance with other outputs idle</p>
            {result.loads.map((r, i) => <p key={i}>Load {i + 1} · {r.positivePad} / {r.returnPad} → {mounts[i]} · {fmt(matrix[i]![i]! * 1000, 3)} mΩ</p>)}
            <Button size="sm" data-testid="board-apply-ports" disabled={!onApply} onClick={() => onApply?.({
              portsOhm: matrix, tempC: numeric(study.temp), positivePad: study.positivePad, returnPad: study.returnPad,
              outputs: result.loads.map(({ positivePad, returnPad }, i) => ({ mountId: mounts[i]!, positivePad, returnPad })),
            })}>Use {mounts.length} ESC outputs in flight</Button>
            <p className="text-caption text-fg-muted">{!onApply && 'Mount the board first. '}Assign pads in motor mount order. The current selector sets the study load only. Flight solves shared and branch drops from actual ESC demand. The bus gauge shows the lowest input voltage.</p>
          </> : <p className="text-caption text-fg-muted">{result.portsError ?? `For flight, disable the converter and select one shared output or one pad pair per motor mount (${mounts.length}).`}</p>}
        </div>}
        {result?.ok ? <Results key={key} board={board} result={result} study={study} /> : <p className={result ? 'text-warn' : 'text-fg-muted'} role="status">
          {result?.problem ?? (pending ? 'Solving copper network…' : load && manual ? 'Run the solver to evaluate this case.' : 'Select both feed and load pad pairs to check the current path.')}
        </p>}
      </>}
      <p className="text-caption leading-relaxed text-fg-subtle">DC estimates use trace centerlines, saved fills, ideal pad contacts and fixed copper temperature. Check fabrication rules, heating, switching behavior and current ratings independently before manufacture.</p>
    </>
  )
}
