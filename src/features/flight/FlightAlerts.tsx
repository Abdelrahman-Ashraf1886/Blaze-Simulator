import type { ComponentProps } from 'react'
import { Loading } from '@/components/loading'
import { ReadyLine } from '@/components/ready-line'
import { Button } from '@/components/ui/button'
import { damageNote, damageSeverity } from './damage-notes'
import { FlightBlockerChecklist } from './FlightSetup'
import type { FlightFrame } from './frame'
import type { FlightBlocker } from './readiness'
import { SensorNotice } from './sensors/SensorSection'

export function UnrealUnverifiedNote() {
  return <p role="status" className="text-fg-subtle">Unreal is showing an authored level. Its surfaces are not checked against the collision model.</p>
}

type SensorMode = ComponentProps<typeof SensorNotice>['mode']

type FlightAlertsProps = {
  /** Nothing stands between the user and Start flight. */
  ready?: boolean
  projectId: string
  blockers: readonly FlightBlocker[]
  onFlightField: () => void
  frame: Pick<FlightFrame, 'damage' | 'damageDropped'>
  partNames?: ReadonlyMap<string, string>
  locked: boolean
  sensorMode: SensorMode
  messages: {
    engineBlock: string | null
    landingWarning?: string | null
    sitlError?: string
    localUnrealError?: string
    unrealUnverified?: boolean
    recordingError?: string
    exportError?: string
    tuningError: string | null
    loadingTuning: boolean
    unsupported?: string[]
    onRetryTuning: () => void
    runSensorMode: SensorMode
  }
}

const emptyNames = new Map<string, string>()

export function FlightAlerts({ ready = false, projectId, blockers, onFlightField, frame, partNames = emptyNames, locked, sensorMode, messages }: FlightAlertsProps) {
  const { damage, damageDropped = 0 } = frame
  return (
    <div className="divide-y divide-line text-label text-fg-muted [&>*]:py-1.5">
      {messages.sitlError && <p role="alert" className="whitespace-pre-wrap break-words text-fault">{messages.sitlError}</p>}
      {messages.localUnrealError && <p role="alert" className="break-words text-warn">Showing low graphics. {messages.localUnrealError}</p>}
      {messages.recordingError && <p role="alert" className="break-words text-fault">Recording stopped: {messages.recordingError}</p>}
      {messages.exportError && <p role="alert" className="break-words text-fault">{messages.exportError}</p>}
      {messages.tuningError && <p role="alert" className="break-words text-fault">Saved tuning: {messages.tuningError}{' '}
        <Button variant="link" type="button" onClick={messages.onRetryTuning}>Retry</Button>
      </p>}
      {messages.engineBlock && <p role="status" className="text-warn" data-testid="flight-engine-block">{messages.engineBlock}</p>}
      {messages.landingWarning && <p role="status" className="text-warn" data-testid="flight-terrain-landing-warning">{messages.landingWarning}</p>}
      {messages.unsupported && messages.unsupported.length > 0 && (
        <p className="text-warn" role="status">Attitude hold cannot use these saved overrides: {messages.unsupported.join(', ')}. Choose a PX4 mode to apply them.</p>
      )}
      {blockers.length > 0 && <FlightBlockerChecklist projectId={projectId} blockers={blockers} onFlightField={onFlightField} />}
      {damage && damage.length > 0 && (
        <section aria-label="Damage" data-testid="flight-damage-notes">
          <div className="flex items-baseline justify-between gap-2 text-caption font-medium text-fg">
            <span>Damage ({damage.length})</span>
            {damageDropped > 0 && <span className="num text-fg-subtle">+{damageDropped} omitted</span>}
          </div>
          <ul role="log" aria-label="Damage events" className="mt-1 max-h-36 space-y-1 overflow-y-auto">
            {damage.map((event, index) => {
              const severity = damageSeverity(event.kind)
              const tone = severity === 'fault' ? 'text-fault' : severity === 'warn' ? 'text-warn' : 'text-ok'
              return (
                <li key={`${event.timeS}-${event.partId}-${event.kind}-${index}`} className="flex items-baseline gap-2 leading-snug">
                  <span className="num shrink-0 text-caption text-fg-subtle">{event.timeS.toFixed(2)} s</span>
                  <span className={tone}>{damageNote(event, partNames)}</span>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {messages.unrealUnverified && <UnrealUnverifiedNote />}
      {!messages.tuningError && messages.loadingTuning && <Loading>Loading saved tuning…</Loading>}
      {locked && messages.runSensorMode !== sensorMode && <SensorNotice mode={messages.runSensorMode} compact />}
      {ready && <ReadyLine ok testId="flight-ready" detail="Ready to fly: every value the simulation needs is stated or entered.">
        Ready to fly
      </ReadyLine>}
    </div>
  )
}
