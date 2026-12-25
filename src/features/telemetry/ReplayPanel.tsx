import { Triangle } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { DamageEvent, DesktopApi, RecordingHeader, RecordingSampleWindow } from '../../../electron/ipc/contract'
import { Loading } from '@/components/loading'
import { Button } from '@/components/ui/button'
import { HelpTip } from '@/components/ui/help-tip'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { damageNote, damageSeverity, reportPartNames, type DamageSeverity } from '../flight/damage-notes'
import { FlightViewport } from '../flight/FlightViewport'
import { recordedBuild, replayFrame, replayIndexAt, replayTimeAt, replayWindowAt, REPLAY_POSE_CHANNELS } from '../flight/replay-frame'
import { currentEvent, damageMarks, eventTime, stepEvent, type ChosenEvent } from './replay-marks'
import { parseReportRequests } from './report/report-data'
import type { createGraphCursor } from './TelemetryGraph'
import { ReplayEnvironment, ReplayModel } from './ReplayScene'

const SPEEDS = [0.25, 0.5, 1, 2, 4]
const EMPTY_DAMAGE: readonly DamageEvent[] = []
const SEVERITY_CLASS: Record<DamageSeverity, string> = {
  fault: 'text-fault',
  warn: 'text-warn',
  ok: 'text-ok',
}
type RecordingApi = NonNullable<DesktopApi['recording']>

function vehiclePartList(value: unknown): { partId: string }[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) =>
    entry && typeof entry === 'object' && typeof (entry as { partId?: unknown }).partId === 'string'
      ? [{ partId: (entry as { partId: string }).partId }]
      : [],
  )
}

export function ReplayPanel({ id, header, count, api, cursor, verify }: {
  id: string; header: RecordingHeader; count: number; api: RecordingApi; cursor: ReturnType<typeof createGraphCursor>; verify?: ReactNode
}) {
  const cursorTime = useSyncExternalStore(cursor.subscribe, cursor.get)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [loaded, setLoaded] = useState<{ first: number; data?: RecordingSampleWindow; error?: string }>()
  const [damageLog, setDamageLog] = useState<{ id: string; events: DamageEvent[]; integrityError: string | null; error?: string }>()
  const [chosen, setChosen] = useState<(ChosenEvent & { id: string }) | null>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const [trackWidth, setTrackWidth] = useState(0)
  const build = useMemo(() => {
    try {
      return recordedBuild(header)
    } catch {
      return undefined
    }
  }, [header])
  const partNames = useMemo(() => {
    const recorded = parseReportRequests(header)
    return reportPartNames(
      { motors: vehiclePartList(recorded.vehicle?.motors), parts: vehiclePartList(recorded.vehicle?.parts) },
      recorded.damageConfig,
    )
  }, [header])
  const scene = useMemo(() => {
    if (!build) return
    const { vehicle, environment } = build
    // Same framing as flight/camera-view.ts:24–26, using the recorded motor radii.
    const distanceM = Math.max(1.2, ...vehicle.motors.map(({ position: [x, y] }) => 6 * Math.hypot(x, y)))
    return {
      model: <ReplayModel vehicle={vehicle} />, environment: <ReplayEnvironment environment={environment} />,
      follow: { distanceM, heightM: distanceM * 0.7, fovDeg: 45 },
    }
  }, [build])
  const hasPose = REPLAY_POSE_CHANNELS.every((name) => header.channels.some((channel) => channel.name === name))
  const firstS = replayTimeAt(header, 0)
  const lastS = replayTimeAt(header, Math.max(0, count - 1))
  const timeS = Math.min(lastS, Math.max(firstS, cursorTime ?? firstS))
  const index = replayIndexAt(header, count, timeS)
  const { first, fromS, toS } = replayWindowAt(header, count, index)

  useEffect(() => {
    let current = true
    void api.readDamage(id).then(
      (answer) => {
        if (!current) return
        if (answer.ok) {
          const events = [...answer.data.damage].sort((a, b) => a.timeS - b.timeS)
          setDamageLog({ id, events, integrityError: answer.data.integrityError })
        } else {
          setDamageLog({ id, events: [], integrityError: null, error: answer.error.message })
        }
      },
      (error: unknown) => {
        if (current) setDamageLog({ id, events: [], integrityError: null, error: error instanceof Error ? error.message : String(error) })
      },
    )
    return () => { current = false }
  }, [api, id])

  useEffect(() => {
    const node = trackRef.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      // A native range thumb travels from 8 px to width - 8 px.
      setTrackWidth(Math.max(0, Math.floor(entry.contentRect.width) - 16))
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!count || !scene || !hasPose) return
    let current = true
    void api.readSamples({ id, channels: REPLAY_POSE_CHANNELS, fromS, toS }).then(
      (answer) => {
        if (current) setLoaded(answer.ok ? { first, data: answer.data } : { first, error: answer.error.message })
      },
      (error: unknown) => { if (current) setLoaded({ first, error: String(error) }) },
    )
    return () => { current = false }
  }, [api, count, first, fromS, hasPose, id, scene, toS])

  useEffect(() => {
    if (!playing) return
    let frame: number
    let lastMs = performance.now()
    function tick(now: number) {
      const at = Math.min(lastS, Math.max(firstS, cursor.get() ?? firstS))
      const next = Math.min(lastS, at + (now - lastMs) / 1000 * speed)
      lastMs = now
      cursor.set(next)
      if (next >= lastS) setPlaying(false)
      else frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [cursor, firstS, lastS, playing, speed])

  function skip(by: number) {
    setPlaying(false)
    setChosen(null)
    cursor.set(replayTimeAt(header, Math.max(0, Math.min(count - 1, index + by))))
  }

  const activeDamage = damageLog?.id === id ? damageLog : undefined
  const damageEvents = activeDamage?.events ?? EMPTY_DAMAGE
  const damageError = activeDamage?.error
  const damageIntegrityError = activeDamage?.integrityError ?? null
  const activeChosen = chosen?.id === id ? chosen : null
  const marks = useMemo(
    () => damageMarks(damageEvents, firstS, lastS, trackWidth),
    [damageEvents, firstS, lastS, trackWidth],
  )
  const activeIndex = currentEvent(damageEvents, timeS, activeChosen, firstS, lastS)
  const activeEvent = activeIndex >= 0 ? damageEvents[activeIndex] : undefined
  const prevIndex = stepEvent(damageEvents, timeS, activeChosen, -1, firstS, lastS)
  const nextIndex = stepEvent(damageEvents, timeS, activeChosen, 1, firstS, lastS)

  function goToEvent(targetIndex: number) {
    const event = damageEvents[targetIndex]
    if (!event) return
    const at = eventTime(event, firstS, lastS)
    setPlaying(false)
    setChosen({ id, index: targetIndex, timeS: at })
    cursor.set(at)
  }

  const series = loaded?.data?.series
  const row = loaded && series ? Math.max(0, Math.min(index - loaded.first, (series[0]?.points.length ?? 0) - 1)) : 0
  const frame = build && series ? replayFrame(series, row, build.vehicle) : undefined
  const transportReady = count > 0
  const rateHz = Number((1 / (header.samplePeriodSteps * header.stepLengthS)).toPrecision(6))
  const showDamageRow = damageEvents.length > 0 || Boolean(damageError) || Boolean(damageIntegrityError)

  return <section aria-label="Recording replay" className="@container grid min-w-0 gap-2">
    <div className="flex items-center gap-1.5">
      <h3 className="text-title font-semibold">Replay</h3>
      {transportReady && (
        <HelpTip topic="Replay" className="scroll-mt-16">
          Replay holds each sample until the next.{scene && ' The saved build contains collision shapes, so the viewport uses those for its parts.'}
        </HelpTip>
      )}
    </div>
    {scene && frame && <div className="h-80 overflow-hidden rounded-md border border-line">
      <FlightViewport frame={frame} replay={scene} movers={build?.environment?.movers} running={playing} />
    </div>}
    {!scene ? <p className="text-warn">The recorded vehicle build is unavailable.</p>
      : !hasPose || !count ? <p className="text-fg-muted">This run has no recorded 3D pose samples.</p>
      : !frame && !loaded?.error && (loaded ? <p role="status" className="text-fg-muted">No recorded pose at this sample.</p> : <Loading className="text-fg-muted">Loading replay pose…</Loading>)}
    {loaded?.error && <p role="alert" className="text-fault">{loaded.error}</p>}
    {loaded?.data?.integrityError && <p className="text-warn">Replay ends at the last intact sample.</p>}
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" className="scroll-mt-16" disabled={count < 2} onClick={() => {
        if (playing) setPlaying(false)
        else {
          setChosen(null)
          if (cursorTime === null || timeS >= lastS) cursor.set(firstS)
          setPlaying(true)
        }
      }}>{playing ? 'Pause' : 'Play'}</Button>
      <Button size="sm" className="scroll-mt-16" disabled={!transportReady || index === 0} onClick={() => skip(-1)}>Previous sample</Button>
      <Button size="sm" className="scroll-mt-16" disabled={!transportReady || index >= count - 1} onClick={() => skip(1)}>Next sample</Button>
      <label className="flex items-center gap-1.5 text-label text-fg-muted">Speed
        <Select className="scroll-mt-16" value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
          {SPEEDS.map((value) => <option key={value} value={value}>{value}×</option>)}
        </Select>
      </label>
      <div ref={trackRef} className="w-full basis-full @min-[700px]:w-auto @min-[700px]:min-w-[160px] @min-[700px]:flex-1 @min-[700px]:basis-40">
        {marks.length > 0 && (
          <div className="relative mb-0.5 h-6 w-full">
            {marks.map((mark) => {
              const firstEventIndex = mark.events[0]!
              const label = mark.events.map((eventIndex) => damageNote(damageEvents[eventIndex]!, partNames)).join('; ')
              const active = mark.events.includes(activeIndex)
              return (
                <button key={firstEventIndex} type="button" data-testid="replay-damage-mark" tabIndex={-1}
                  aria-pressed={active} aria-label={label} title={label}
                  onClick={() => goToEvent(firstEventIndex)}
                  style={{ left: `calc(8px + ${mark.fraction} * (100% - 16px))` }}
                  className={cn(
                    'absolute top-0 grid size-[22px] -translate-x-1/2 cursor-pointer place-items-center rounded-[var(--radius-sm)] border-0 bg-transparent p-0 hover:bg-hover aria-pressed:bg-selected',
                    'after:pointer-events-none after:absolute after:top-[19px] after:left-1/2 after:h-1.5 after:w-px after:-translate-x-1/2 after:bg-current after:opacity-70',
                    SEVERITY_CLASS[mark.severity],
                  )}>
                  <Triangle aria-hidden="true" strokeWidth={1.75}
                    className={cn('size-3 rotate-180', mark.severity === 'fault' && 'fill-current')} />
                  {mark.events.length > 1 && (
                    <span aria-hidden="true" className={cn(
                      'num pointer-events-none absolute top-0.5 text-caption leading-none font-medium',
                      mark.fraction > 0.9 ? 'right-[18px]' : 'left-[18px]',
                    )}>{mark.events.length}</span>
                  )}
                </button>
              )
            })}
          </div>
        )}
        <input type="range"
          className="block w-full scroll-mt-16 accent-accent"
          aria-label="Replay position" min={firstS} max={lastS} step="any" value={timeS}
          disabled={count < 2} onChange={(event) => { setPlaying(false); setChosen(null); cursor.set(Number(event.target.value)) }} />
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <output className="num text-fg" aria-label="Replay time">{timeS.toFixed(3)} s</output>
        {transportReady && (
          <span className="text-caption text-fg-muted">
            <span className="num text-caption">{rateHz} Hz</span> · held samples
          </span>
        )}
      </div>
      {verify}
    </div>
    {showDamageRow && (
      <div data-testid="replay-damage" className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-line pt-2">
        {damageError ? (
          <p role="alert" className="text-label text-fault">The damage log could not be read: {damageError}</p>
        ) : (
          <>
            {damageEvents.length > 0 && (
              <>
                <h4 className="text-title font-semibold">Damage</h4>
                <span className="num text-fg-muted">
                  {activeIndex >= 0
                    ? `${activeIndex + 1} of ${damageEvents.length}`
                    : `${damageEvents.length} ${damageEvents.length === 1 ? 'event' : 'events'}`}
                </span>
                <Button size="sm" className="scroll-mt-16" aria-label="Previous damage" disabled={prevIndex === null}
                  onClick={() => { if (prevIndex !== null) goToEvent(prevIndex) }}>Previous</Button>
                <Button size="sm" className="scroll-mt-16" aria-label="Next damage" disabled={nextIndex === null}
                  onClick={() => { if (nextIndex !== null) goToEvent(nextIndex) }}>Next</Button>
                <div className={cn('text-label break-words', activeEvent && 'basis-full')} aria-live={playing ? undefined : 'polite'}>
                  {activeEvent && (
                    <>
                      <span className="num text-fg">{activeEvent.timeS.toFixed(3)} s</span>{' '}
                      <span className={cn('font-medium', SEVERITY_CLASS[damageSeverity(activeEvent.kind)])}>
                        {damageNote(activeEvent, partNames)}
                      </span>
                    </>
                  )}
                </div>
              </>
            )}
            {damageIntegrityError && <p className="basis-full text-label text-warn">The damage log is incomplete.</p>}
          </>
        )}
      </div>
    )}
  </section>
}
