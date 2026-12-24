import type { ComponentProps } from 'react'
import { Maximize, Minimize } from 'lucide-react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Select } from '@/components/ui/select'
import { ToolbarGroup } from '@/components/ui/toolbar'
import { cn } from '@/lib/utils'
import { FlightCommandControls, FlightInputSelector, FlightPauseControls } from './FlightControls'
import { FLIGHT_MODE_LABELS } from './flight-mode'
import { pauseLabels, type PauseReason } from './flight-controls'
import type { FlightMode } from './frame'
import { flightPanelId, type useFlightFullScreen } from './use-flight-full-screen'

type FlightScreen = ReturnType<typeof useFlightFullScreen>

export function FlightFullScreenButton({ screen }: { screen: FlightScreen }) {
  return <>
    {screen.unavailable && <span role="status">Full screen is not available.</span>}
    <Button variant="ghost" size="sm" onClick={screen.toggle}>
      {screen.flightFullScreen ? <><Minimize aria-hidden />Exit full screen</> : <><Maximize aria-hidden />Full screen</>}
    </Button>
  </>
}

type ToolbarProps = {
  screen: FlightScreen
  projectId: string
  running: boolean
  paused: PauseReason | null
  ended: string | null
  engineError: string | null
  startDisabled: boolean
  startReason: string | null
  onStart: () => void
  onStop: () => void
  onReset: () => void
  input: ComponentProps<typeof FlightInputSelector>
  onMode: (mode: FlightMode) => void
  sitl?: { starting: boolean; reason: string | null; onStart: () => void }
  recordUnreal?: { checked: boolean; onChange: (checked: boolean) => void }
}

export function FlightToolbar({ screen, projectId, running, paused, ended, engineError, startDisabled, startReason,
  onStart, onStop, onReset, input, onMode, sitl, recordUnreal }: ToolbarProps) {
  const { mode, selected } = input
  const hasError = engineError !== null
  const status = hasError ? 'Error' : ended ?? (
    running ? paused ? `Paused · ${pauseLabels[paused]}` : 'Running' : 'Stopped'
  )
  const statusColor = hasError ? 'text-fault' : ended || !running ? 'text-fg-muted' : paused ? 'text-warn' : 'text-ok'

  return (
    // A divider at the start of a wrapped row falls outside the bar and is clipped.
    <div className="flex shrink-0 flex-wrap items-center gap-2 overflow-x-clip border-b border-line bg-panel py-2 pr-3 text-label">
      <ToolbarGroup role="group" aria-label="Run" className="max-w-full flex-wrap first:pl-3">
        <Button variant={running ? 'secondary' : 'primary'} size="sm" data-testid="flight-start" disabled={startDisabled} disabledReason={startReason} onClick={onStart}>Start</Button>
        <Button size="sm" data-testid="flight-stop" disabled={!running} onClick={onStop}>Stop</Button>
        <Button size="sm" data-testid="flight-reset" onClick={onReset}>Reset</Button>
        <span role="status" data-testid="flight-status" title={status} className={cn(
          'w-48 max-w-full shrink-0 truncate px-1.5 font-medium',
          statusColor,
        )}>{status}</span>
        {hasError && <span role="alert" className="w-52 max-w-full break-words text-fault" data-testid="flight-error">Engine: {engineError}</span>}
      </ToolbarGroup>
      <ToolbarGroup role="group" aria-label="Control" className="-ml-px max-w-full flex-wrap pl-3">
        <label className="flex items-center gap-1.5">
          Mode
          <Select data-testid="flight-mode" value={mode} disabled={running && mode === 'attitudeHold'}
            onChange={(event) => onMode(event.target.value as FlightMode)}>
            {(Object.keys(FLIGHT_MODE_LABELS) as FlightMode[]).map((option) => (
              <option key={option} value={option} disabled={(running || selected !== null) && option === 'attitudeHold' && mode !== 'attitudeHold'}>{FLIGHT_MODE_LABELS[option]}</option>
            ))}
          </Select>
        </label>
        <FlightInputSelector {...input} compact />
      </ToolbarGroup>
      <ToolbarGroup role="group" aria-label="External" className="ml-auto max-w-full flex-wrap border-l-0 pl-3">
        {sitl && <Button size="sm" disabled={sitl.starting} disabledReason={sitl.reason} onClick={sitl.onStart}>{sitl.starting ? 'Starting SITL…' : 'SITL'}</Button>}
        {recordUnreal && <Checkbox labelClassName="gap-1.5" checked={recordUnreal.checked} disabled={sitl?.starting}
          onChange={(event) => recordUnreal.onChange(event.target.checked)}>Record SITL RGB and depth</Checkbox>}
        <Button asChild variant="link"><Link to={`/workshop/${projectId}`}>Workshop</Link></Button>
        {screen.flightFullScreen && <Button variant="ghost" size="sm" aria-expanded={!screen.panelHidden} aria-controls={flightPanelId}
          onClick={() => screen.setPanelShown(screen.panelHidden)}>{screen.panelHidden ? 'Show panel' : 'Hide panel'}</Button>}
        <FlightFullScreenButton screen={screen} />
      </ToolbarGroup>
    </div>
  )
}

export function FlightRunStrip({ pause, command }: {
  pause: ComponentProps<typeof FlightPauseControls>
  command?: ComponentProps<typeof FlightCommandControls>
}) {
  return <div className="relative flex flex-wrap items-center gap-2 border-t border-line bg-panel px-3 py-2 text-label text-fg-muted">
    <FlightPauseControls {...pause} />
    {command && <FlightCommandControls {...command} />}
  </div>
}
