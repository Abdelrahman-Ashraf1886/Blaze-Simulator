import { useState } from 'react'
import type { DesktopApi, MeasuredApi, StoredMeasuredLog } from '../../../electron/ipc/contract'
import { Loading } from '@/components/loading'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/field'
import { Select } from '@/components/ui/select'
import { comparablePairs, measuredQuantityLabel, needsRecordingWorld, recordingAxes } from '@/domain/measured-pairs'
import type { TraceGap, UlogWorld } from '@/domain/measured-log'
import { EnvironmentSchema } from '../../../electron/main/engine/protocol'
import { recordedCampus } from '@/features/flight/replay-frame'
import { TWIN_WORLDS } from '@/domain/twin-worlds'
import { MeasuredGraph } from './MeasuredGraph'
import { displayReason, displayUnit, graphSegments, seconds } from './measured-format'
import { data, errorMessage, useMeasuredRequest } from './measured-request'

type Signal = StoredMeasuredLog['summary']['channels'][number]
const nameOf = (signal: Signal) => measuredQuantityLabel(signal.quantity ?? signal.name)
const groups = { measured: 'Measured', estimated: 'Autopilot estimate', command: 'Command' } as const
const kindOf = (signal: Signal) => groups[signal.class]
const preferred = (signals: Signal[]) => signals.find((signal) => signal.samples && (signal.quantity ?? signal.name) === 'state.position.z')
  ?? signals.find((signal) => signal.samples && signal.quantity === 'sensor.gps.altitude') ?? signals[0]

function campusFromStart(startRequest: string) {
  try {
    const start = JSON.parse(startRequest)
    const environment = EnvironmentSchema.safeParse(start?.environment ?? start?.config?.environment)
    if (environment.success) return recordedCampus(environment.data)
  } catch {
    // Start metadata can be absent in older recordings.
  }
}

function Stretches({ title, entries }: { title: string; entries: TraceGap[] }) {
  if (!entries.length) return null
  return <details className="text-label text-fg-muted">
    <summary className="w-fit cursor-pointer">{title} ({entries.length})</summary>
    <ul className="grid gap-1 py-2">
      {entries.map(({ fromS, toS, reason }, index) => <li key={index}>
        <span className="num text-fg">{seconds(fromS)}{fromS !== toS && ` to ${seconds(toS)}`}</span> · {displayReason(reason)}
      </li>)}
    </ul>
  </details>
}

function ChannelDetail({ log, api, signal }: { log: StoredMeasuredLog; api: MeasuredApi; signal: Signal }) {
  const result = useMeasuredRequest(signal.name, () => data(api.samples({ id: log.id, channel: signal.name, maxPoints: 1200 })))
  if (!result) return <Loading>Reading channel…</Loading>
  if (!result.data) return <p role="alert" className="break-words text-fault">{result.error}</p>
  const { samples, gaps, resets, unit } = result.data
  const resetTimes = resets.map(({ timeS, segment, detail }) => ({
    fromS: timeS, toS: timeS, segment, reason: detail,
  }))
  const series = graphSegments(samples, [...gaps, ...resetTimes]).map((segment) =>
    segment.map(({ timeS, value }) => ({ timeS, measured: value, simulated: value })))
  return <div className="grid gap-2">
    {samples.length ? <MeasuredGraph series={series} excluded={gaps} unit={unit} label={`${nameOf(signal)} · ${kindOf(signal)}`} simulated={false} />
      : <p className="text-fg-muted">No samples in this channel.</p>}
    <Stretches title="Gaps" entries={gaps} />
    <Stretches title="Resets" entries={resetTimes} />
  </div>
}

function OffsetField({ log, api, onSaved }: { log: StoredMeasuredLog; api: MeasuredApi; onSaved: (log: StoredMeasuredLog) => void }) {
  const [offset, setOffset] = useState(String(log.clockOffsetS))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; failed?: boolean }>()
  const value = offset.trim() ? Number(offset) : NaN
  const valid = Number.isFinite(value)
  const step = (delta: number) => setOffset(String(Number(((valid ? value : log.clockOffsetS) + delta).toFixed(6))))
  async function save() {
    setBusy(true)
    setMessage(undefined)
    try {
      onSaved(await data(api.setOffset({ id: log.id, clockOffsetS: value })))
      setMessage({ text: 'Time offset saved.' })
    } catch (error) {
      setMessage({ text: errorMessage(error), failed: true })
    } finally {
      setBusy(false)
    }
  }
  return <>
    <form onSubmit={(event) => { event.preventDefault(); if (valid) void save() }} className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1 text-label text-fg-muted">Time offset (seconds)
        <Input size="sm" type="number" step="any" className="num w-40" value={offset} disabled={busy} onChange={(event) => setOffset(event.target.value)} />
      </label>
      <Button size="sm" type="button" disabled={busy} aria-label="Decrease offset by 0.1 seconds" onClick={() => step(-0.1)}>−0.1</Button>
      <Button size="sm" type="button" disabled={busy} aria-label="Increase offset by 0.1 seconds" onClick={() => step(0.1)}>+0.1</Button>
      <Button size="sm" type="submit" disabled={busy || !valid || value === log.clockOffsetS}>Save offset</Button>
    </form>
    <p className="text-label text-fg-muted">You set the offset. The graph uses the saved offset of <span className="num text-fg">{seconds(log.clockOffsetS)}</span>.
      A positive offset matches flight log samples with later times in the simulated run.</p>
    {message && <p role={message.failed ? 'alert' : 'status'} className={message.failed ? 'text-fault' : 'text-fg-muted'}>{message.text}</p>}
  </>
}

function ComparisonResult({ log, api, runId, signal, recordingChannel, world }: {
  log: StoredMeasuredLog; api: MeasuredApi; runId: string; signal: Signal; recordingChannel: string; world?: UlogWorld
}) {
  const result = useMeasuredRequest(JSON.stringify([runId, signal.name, recordingChannel, world, log.clockOffsetS]), () => data(api.compare({
    id: log.id, runId, channel: signal.name, recordingChannel, recordingWorld: world, maxPoints: 2400,
  })))
  if (!result) return <Loading>Comparing traces…</Loading>
  if (!result.data) return <p role="alert" className="break-words text-fault">{result.error}</p>
  const { excluded, series } = result.data
  const unit = displayUnit(signal.unit)
  const metric = (value: number) => `${Number(value.toPrecision(4))}${unit && ` ${unit}`}`
  return <div className="grid gap-3">
    {result.data.status === 'nothing-to-compare' ? <p role="status">Nothing to compare.</p> : <>
      <MeasuredGraph series={series} excluded={excluded} unit={signal.unit} label={`${nameOf(signal)} · ${kindOf(signal)}`} simulated />
      <dl className="flex flex-wrap gap-x-6 gap-y-2">
        {[
          ['Bias', metric(result.data.bias)], ['RMS error', metric(result.data.rmse)],
          ['Largest error', metric(result.data.peakError)], ['Time compared', seconds(result.data.usableDurationS)],
        ].map(([label, value]) => <div key={label}>
          <dt className="text-label text-fg-muted">{label}</dt><dd className="num">{value}</dd>
        </div>)}
      </dl>
      <p className="text-label text-fg-muted">Bias is the simulated value minus the flight log value.</p>
    </>}
    <Stretches title="Excluded stretches" entries={excluded} />
  </div>
}

function RunComparison({ log, desktop, api }: { log: StoredMeasuredLog; desktop: DesktopApi; api: MeasuredApi }) {
  const [runId, setRunId] = useState('')
  const [quantity, setQuantity] = useState('')
  const [chosenWorld, setWorld] = useState<UlogWorld>()
  const runs = useMeasuredRequest(log.projectId, () => desktop.runs.list ? data(desktop.runs.list(log.projectId)) : Promise.resolve([]))
  const available = runs?.data?.filter((run) => !run.open && run.fileName && !run.fileMissing) ?? []
  const run = available.find((item) => item.id === runId)
  const summary = useMeasuredRequest(run?.id ?? '', () => run && desktop.recording ? data(desktop.recording.summary(run.id)) : Promise.resolve(null))
  const header = summary?.data?.header
  const pairs = header ? comparablePairs(log.summary.channels, header) : []
  const signal = pairs.find(({ measured }) => measured.name === quantity)?.measured ?? preferred(pairs.map(({ measured }) => measured))
  const pair = pairs.find(({ measured }) => measured === signal)
  const axes = header ? recordingAxes(header) : undefined
  const campus = header && !axes?.convention ? campusFromStart(header.startRequest) : undefined
  const worldId = axes?.worldId ?? campus?.worldId
  const knownWorld = axes?.convention ?? (campus ? 'enu' : undefined)
  const directions = knownWorld === 'enu' ? 'X east, Y north' : 'X north, Y west'
  const world = knownWorld ?? chosenWorld
  const needsWorld = pair && needsRecordingWorld(pair.measured)

  return <>
    {!runs && <Loading>Loading simulated runs…</Loading>}
    {runs?.error && <p role="alert" className="text-fault">{runs.error}</p>}
    {runs?.data && !available.length && <p className="text-fg-muted">No saved simulated runs for this project.</p>}
    {!!available.length && <div className="flex flex-wrap gap-3">
      <label className="grid min-w-0 gap-1 text-label text-fg-muted">Simulated run
        <Select className="max-w-72" value={run?.id ?? ''} onChange={(event) => {
          setRunId(event.target.value); setQuantity(''); setWorld(undefined)
        }}>
          <option value="">Choose a run</option>
          {available.map((item) => <option key={item.id} value={item.id}>{item.title ?? item.projectName}</option>)}
        </Select>
      </label>
      {!!pairs.length && <label className="grid min-w-0 gap-1 text-label text-fg-muted">Quantity
        <Select className="max-w-72" value={pair?.measured.name} onChange={(event) => setQuantity(event.target.value)}>
          {pairs.map(({ measured }) => <option key={measured.name} value={measured.name}>
            {nameOf(measured)} · {kindOf(measured)}
          </option>)}
        </Select>
      </label>}
      {needsWorld && !knownWorld && <label className="grid min-w-0 gap-1 text-label text-fg-muted">Which directions are X and Y in the simulated run?
        <Select aria-describedby="measured-world-help" value={chosenWorld ?? ''} onChange={(event) => setWorld(event.target.value ? event.target.value as UlogWorld : undefined)}>
          <option value="">Choose directions</option><option value="enu">X east, Y north</option><option value="north-west-up">X north, Y west</option>
        </Select>
      </label>}
    </div>}
    {needsWorld && (knownWorld
      ? <p className="text-label text-fg-muted">{worldId ? TWIN_WORLDS[worldId].name : 'Recorded directions'}: {directions}.</p>
      : <p id="measured-world-help" className="text-label text-fg-muted">Alamein uses X east and Y north. In other worlds the autopilot uses X north and Y west.</p>)}
    {run && !summary && <Loading>Reading simulated run…</Loading>}
    {summary?.error && <p role="alert" className="text-fault">{summary.error}</p>}
    {run && summary?.data?.integrityError && <p role="alert" className="text-fault">{summary.data.integrityError}</p>}
    {run && summary?.data && !summary.data.integrityError && !pairs.length && <p role="status">Nothing to compare. This run has no matching quantities.</p>}
    {run && pair && !summary?.data?.integrityError && (!needsWorld || world) &&
      <ComparisonResult log={log} api={api} runId={run.id} signal={pair.measured} recordingChannel={pair.recording.name} world={world} />}
  </>
}

export function MeasuredLogDetail({ log: original, desktop, api }: { log: StoredMeasuredLog; desktop: DesktopApi; api: MeasuredApi }) {
  const [log, setLog] = useState(original)
  const [name, setName] = useState('')
  const channel = log.summary.channels.find((item) => item.name === name) ?? preferred(log.summary.channels)
  return <>
    <h3 className="break-all text-title font-semibold">{log.filename}</h3>
    {!!log.summary.diagnostics.length && <details className="text-warn">
      <summary className="w-fit cursor-pointer">Warnings ({log.summary.diagnostics.length})</summary>
      <ul className="grid gap-1 py-2">{log.summary.diagnostics.map((warning, index) => <li key={index}>{displayReason(warning)}</li>)}</ul>
    </details>}
    {channel ? <>
      <label className="grid min-w-0 gap-1 text-label text-fg-muted">Channel
        <Select value={channel.name} onChange={(event) => setName(event.target.value)} className="w-full">
          {Object.entries(groups).map(([kind, label]) => {
            const channels = log.summary.channels.filter((item) => item.class === kind)
            return channels.length > 0 && <optgroup key={kind} label={label}>
              {channels.map((item) => <option key={item.name} value={item.name}>{nameOf(item)}</option>)}
            </optgroup>
          })}
        </Select>
      </label>
      <p className="break-words text-label text-fg-muted">Source: {channel.source.topic} {channel.source.field}
        {!!channel.source.instance && ` (instance ${channel.source.instance})`}</p>
      <p className="text-label text-fg-muted">{kindOf(channel)} · {channel.samples.toLocaleString()} samples · {channel.gaps} {channel.gaps === 1 ? 'gap' : 'gaps'} · {channel.resets} {channel.resets === 1 ? 'reset' : 'resets'}</p>
      <ChannelDetail log={log} api={api} signal={channel} />
    </> : <p className="text-fg-muted">No channels in this flight log.</p>}
    {log.readOnly
      ? <p className="text-label text-fg-muted">User-set time offset · <span className="num text-fg">{seconds(log.clockOffsetS)}</span></p>
      : <section aria-label="Compare with a simulated run" className="grid min-w-0 gap-3 border-t border-line pt-3">
        <h3 className="text-title font-semibold">Compare with a simulated run</h3>
        <OffsetField log={log} api={api} onSaved={setLog} />
        <RunComparison log={log} desktop={desktop} api={api} />
      </section>}
  </>
}
