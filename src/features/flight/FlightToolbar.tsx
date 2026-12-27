import type { ComponentProps } from 'react'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { FlightCommandControls, FlightInputSelector, FlightPauseControls } from './FlightControls'
import { FLIGHT_MODE_LABELS } from './flight-mode'
import { pauseLabels, type PauseReason } from './flight-controls'
import type { FlightMode } from './frame'

export function FlightModeSelect({ mode, running, device, onMode }: { mode: FlightMode; running: boolean; device: boolean; onMode: (mode: FlightMode) => void }) {
  return <label className="flex items-center gap-1.5">
    Mode
    <Select data-testid="flight-mode" value={mode} disabled={running && mode === 'attitudeHold'}
      onChange={(event) => onMode(event.target.value as FlightMode)}>
      {(Object.keys(FLIGHT_MODE_LABELS) as FlightMode[]).map((option) => (
        <option key={option} value={option} disabled={(running || device) && option === 'attitudeHold' && mode !== 'attitudeHold'}>{FLIGHT_MODE_LABELS[option]}</option>
      ))}
    </Select>
  </label>
}

/** What the run is doing, its mode and its input. */
export function FlightStatusBar({ running, paused, ended, engineError, input, onMode }: {
  running: boolean
  paused: PauseReason | null
  ended: string | null
  engineError: string | null
  input: ComponentProps<typeof FlightInputSelector>
  onMode: (mode: FlightMode) => void
}) {
  const hasError = engineError !== null
  const status = hasError ? 'Error' : ended ?? (
    running ? paused ? `Paused · ${pauseLabels[paused]}` : 'Running' : 'Stopped'
  )
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-label">
    <span role="status" data-testid="flight-status" className={cn('font-medium',
      hasError ? 'text-fault' : ended || !running ? 'text-fg-muted' : paused ? 'text-warn' : 'text-ok')}>{status}</span>
    {hasError && <span role="alert" className="max-w-full break-words text-fault" data-testid="flight-error">Engine: {engineError}</span>}
    <FlightModeSelect mode={input.mode} running={running} device={input.selected !== null} onMode={onMode} />
    <FlightInputSelector {...input} compact />
  </div>
}

export function FlightRunStrip({ pause, command }: {
  pause: ComponentProps<typeof FlightPauseControls>
  command?: ComponentProps<typeof FlightCommandControls>
}) {
  return <div className="relative flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 text-label text-fg-muted">
    <FlightPauseControls {...pause} />
    {command && <FlightCommandControls {...command} />}
  </div>
}
