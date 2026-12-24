import { identifyPlayStation } from '../input/playstation'
import { DeviceButtonControls } from './device-buttons-view'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { fieldClass } from '@/components/ui/field'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import type { DeviceHandle } from '../input/gamepads'
import { MIS_TAKEOFF_ALT_M, flightCommandActions, flightPauseAction, pauseLabels, type InputBlocker, type PauseReason } from './flight-controls'
import type { AutoCommand, FlightMode, Px4Sticks } from './frame'

export interface FlightInputOption extends DeviceHandle {
  mapping?: '' | 'standard'
  calibrated: boolean
}

export const keyboardOnlyHint = 'Attitude hold uses keyboard only. Choose a PX4 mode for a device.'

export function FlightInputSelector({ options, selected, locked, mode, onChange, buttons, compact = false }: {
  options: readonly FlightInputOption[]
  selected: DeviceHandle | null
  locked: boolean
  mode: FlightMode
  buttons?: { enabled: boolean; onChange: (enabled: boolean) => void }
  compact?: boolean
  onChange: (selected: FlightInputOption | null) => void
}) {
  const current = options.find(({ id, index }) => id === selected?.id && index === selected.index)
  const selectedValue = current ? String(current.connection) : selected ? 'disconnected' : 'keyboard'
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <label className="flex min-w-0 items-center gap-2">
        Input source
        <Select data-testid="flight-input-source" className={compact ? 'max-w-32 @min-[1250px]:max-w-64' : 'max-w-64'}
          disabled={locked} value={selectedValue}
          onChange={(event) => onChange(options.find(({ connection }) => String(connection) === event.target.value) ?? null)}>
          <option value="keyboard">Keyboard</option>
          {options.map(({ connection, id, index, calibrated }) => (
            <option key={connection} value={connection}>{identifyPlayStation(id) ?? id} · Index {index}{calibrated ? '' : ' · Needs calibration'}</option>
          ))}
          {selected && !current && <option value="disconnected">{selected.id} · Disconnected</option>}
        </Select>
      </label>
      {current?.mapping === 'standard' && identifyPlayStation(current.id) && buttons && <DeviceButtonControls {...buttons} compact={compact} />}
      {current && !current.calibrated && <Link className="text-accent" to="/input">Calibrate in Input devices</Link>}
      {mode === 'attitudeHold' && !compact && <span className="text-fg-muted">{keyboardOnlyHint}</span>}
    </div>
  )
}

export function StickReadout({ sticks }: { sticks: Px4Sticks | null }) {
  return <span className="num" data-testid="flight-device-sticks">{sticks
    ? `Forward ${sticks.forward} · right ${sticks.right} · yaw right ${sticks.yawRight} · throttle ${sticks.throttle}`
    : 'Live sticks unavailable'}</span>
}

export function FlightPauseControls({ paused, blocker, device, sticks, onToggle }: {
  paused: PauseReason | null
  blocker: InputBlocker | null
  device: boolean
  sticks: Px4Sticks | null
  onToggle: () => void
}) {
  const action = flightPauseAction(paused, blocker, onToggle)
  return (
    <>
      <Button size="sm" data-testid="flight-pause" disabled={action.disabled} onClick={action.run}>
        {action.label}
      </Button>
      {device && <StickReadout sticks={sticks} />}
      {paused && blocker && paused !== blocker && <span>{pauseLabels[blocker]}</span>}
    </>
  )
}

export function FlightCommandControls({ command, height, paused, onHeight, onCommand }: {
  command: AutoCommand | null
  height: string | null
  paused: boolean
  onHeight: (height: string | null) => void
  onCommand: (command: AutoCommand | null) => void
}) {
  const { invalidAltitude, actions } = flightCommandActions(command, height, paused, onCommand)
  return (
    <>
      <label className="flex items-center gap-2">
        Takeoff altitude (m above start)
        <input type="number" step="any" defaultValue={height ?? ''} data-testid="flight-takeoff-altitude" aria-invalid={invalidAltitude}
          className={cn(fieldClass, 'num w-20')} placeholder={String(MIS_TAKEOFF_ALT_M)}
          aria-describedby="flight-takeoff-default" title={`Empty uses MIS_TAKEOFF_ALT (${MIS_TAKEOFF_ALT_M} m)`}
          onChange={(event) => onHeight(event.currentTarget.validity.badInput ? null : event.currentTarget.value)} />
      </label>
      <span>Default {MIS_TAKEOFF_ALT_M} m</span>
      <span id="flight-takeoff-default" className="sr-only">Empty uses MIS_TAKEOFF_ALT ({MIS_TAKEOFF_ALT_M} m)</span>
      {invalidAltitude && <span role="status">Enter a positive altitude.</span>}
      {Object.values(actions).map(({ label, disabled, run }) => (
        <Button key={label} variant={label === 'Takeoff' ? 'primary' : 'secondary'} size="sm" disabled={disabled} onClick={run}
          title={label === 'Manual' ? 'Use Manual to return to the selected mode.' : undefined}
          aria-describedby={label === 'Manual' ? 'flight-manual-hint' : undefined}>{label}</Button>
      ))}
      <span id="flight-manual-hint" className="sr-only">Use Manual to return to the selected mode.</span>
    </>
  )
}
