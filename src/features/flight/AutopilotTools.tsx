import { useEffect, useRef, useState } from 'react'
import { motorNames, type AutopilotRequest, type AutopilotState, type FailureKind } from '../../../electron/ipc/firmware'
import { Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import { fieldClass } from '@/components/ui/field'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { getApi, unwrap } from '@/services/api'

const plural = (count: number, one: string, many = one + 's') => count ? [`${count} ${count === 1 ? one : many}`] : []
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const states = { waiting: 'fails at', failed: 'failed at', restored: 'restored at', refused: 'could not be changed at' }

/** Saved missions and practice failures for the ArduCopter that Blaze runs. */
export function AutopilotTools() {
  const [state, setState] = useState<AutopilotState | null>(null)
  const [message, setMessage] = useState<{ text: string; fault?: boolean }>()
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [deleting, setDeleting] = useState<string>()
  const [motor, setMotor] = useState(1)
  const [delayS, setDelayS] = useState(0)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const result = await getApi().viewport.autopilot({ type: 'state' }).catch(() => undefined)
      if (!mounted.current) return
      if (result?.ok) setState(result.data)
      timer = setTimeout(() => void poll(), 1_000)
    }
    void poll()
    return () => { mounted.current = false; clearTimeout(timer) }
  }, [])
  const run = async (request: AutopilotRequest, done?: string) => {
    setBusy(true)
    setMessage(undefined)
    try {
      const next = unwrap(await getApi().viewport.autopilot(request))
      if (!mounted.current) return
      setState(next)
      if (done) setMessage({ text: done })
      if (request.type === 'saveMission') setName('')
    } catch (error) {
      if (mounted.current) setMessage({ text: error instanceof Error ? error.message : 'ArduCopter did not answer.', fault: true })
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  if (!state) return null
  const disabled = busy || !state.ready
  const last = (kind: FailureKind, which?: number) => state.failures.findLast((entry) => entry.kind === kind && entry.motor === which)?.state
  const failure = (kind: FailureKind, label: string, which?: number) => {
    const current = last(kind, which)
    const active = current === 'failed' || current === 'waiting'
    return <Button size="sm" disabled={disabled || (kind === 'gps' && !state.hasGps)} data-testid={`fail-${kind}`} aria-label={`${active ? current === 'waiting' ? 'Cancel' : 'Restore' : 'Fail'} ${label}`}
      onClick={() => void run({ type: 'failure', kind, motor: which, failed: !active, delayS: active ? 0 : delayS })}>
      {current === 'failed' ? 'Restore' : current === 'waiting' ? 'Cancel' : 'Fail'}
    </Button>
  }
  return <div className="space-y-4 px-3 pb-3" data-testid="autopilot-tools">
    {message && <p role={message.fault ? 'alert' : 'status'} className={message.fault ? 'text-fault' : 'text-fg-muted'}>{message.text}</p>}
    <Section title="Missions" count={state.missions.length}>
      <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); if (name.trim()) void run({ type: 'saveMission', name: name.trim() }, 'Mission saved.') }}>
        <input className={cn(fieldClass, 'flex-1')} aria-label="Mission name" placeholder="Mission name" maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />
        <Button size="sm" type="submit" disabled={disabled || !name.trim()}>Save mission</Button>
      </form>
      <p className="mt-1 text-fg-muted">Saves the waypoints, geofence and rally points that ArduCopter has now.</p>
      <ul className="mt-2 space-y-2">
        {state.missions.map((mission) => <li key={mission.id} className="flex items-center gap-2" data-testid="saved-mission">
          <span className="min-w-0 flex-1"><span className="block truncate">{mission.name}</span>
            <span className="text-fg-muted">{[...plural(mission.waypoints, 'waypoint'), ...plural(mission.fence, 'fence point'), ...plural(mission.rally, 'rally point')].join(', ')}</span></span>
          {deleting === mission.id ? <>
            <Button size="sm" disabled={busy} onClick={() => { setDeleting(undefined); void run({ type: 'deleteMission', id: mission.id }) }}>Delete</Button>
            <Button size="sm" variant="ghost" onClick={() => setDeleting(undefined)}>Keep</Button>
          </> : <>
            <Button size="sm" disabled={disabled} onClick={() => void run({ type: 'loadMission', id: mission.id }, `${mission.name} is in ArduCopter. Read the mission in your ground station to see it. It has not started.`)}>Load</Button>
            <Button size="sm" variant="ghost" aria-label={`Delete ${mission.name}`} disabled={busy} onClick={() => setDeleting(mission.id)}>Delete…</Button>
          </>}
        </li>)}
      </ul>
    </Section>
    <Section title="Practice failures">
      <div className="space-y-2">
        <label className="flex items-center justify-between gap-2">Fails
          <Select value={delayS} onChange={(event) => setDelayS(Number(event.target.value))}>
            <option value={0}>Now</option>
            <option value={10}>After 10 s</option>
            <option value={30}>After 30 s</option>
          </Select>
        </label>
        <div className="flex items-center justify-between gap-2"><span>GPS{!state.hasGps && ' (this drone has none)'}</span>{failure('gps', 'GPS')}</div>
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2">Motor
            <Select value={motor} onChange={(event) => setMotor(Number(event.target.value))}>
              {motorNames.map((label, index) => <option key={label} value={index + 1}>{label}</option>)}
            </Select>
          </label>{failure('motor', `${motorNames[motor - 1]} motor`, motor)}
        </div>
        <div className="flex items-center justify-between gap-2"><span>Radio link</span>{failure('radio', 'radio link')}</div>
        {state.failures.length > 0 && <ol className="text-fg-muted" aria-label="Failures in this flight">
          {state.failures.map((entry, index) => <li key={index}>{entry.label} {states[entry.state]} {time(entry.at)}</li>)}
        </ol>}
        <p className="text-fg-muted">A new flight starts with everything working.</p>
      </div>
    </Section>
  </div>
}
