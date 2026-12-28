import { firmware, type AutopilotPlan, type Profile, type Stack } from '../../../electron/ipc/firmware'
import { Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { fieldClass } from '@/components/ui/field'
import { Select } from '@/components/ui/select'
import { Segmented, SegmentButton } from '@/components/ui/toolbar'
import { cn } from '@/lib/utils'
import { FlightInputSelector } from './FlightControls'
import { FlightModeSelect } from './FlightToolbar'
import { groundStationHint, type AutopilotChoice } from './flight-choices'
import { PixhawkFirmware } from './PixhawkFirmware'
import { boardOfComponent, stackRefusal } from '@/domain/boards'
import { getApi } from '@/services/api'
import { useEffect, useState, type ComponentProps } from 'react'

const sensorLabels = {
  imu: 'IMU',
  compass: 'Compass',
  barometer: 'Barometer',
  gps: 'GPS',
  positionEstimator: 'Position estimation',
} as const
export type AutopilotSensors = Record<keyof typeof sensorLabels, boolean>

/** A way back when a setting from the ground station stops the drone from flying. */
function SavedSettings({ projectId }: { projectId: string }) {
  const [count, setCount] = useState(0)
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    let active = true
    void getApi().viewport.autopilotSettings(projectId).then((result) => { if (active && result.ok) setCount(result.data) }).catch(console.error)
    return () => { active = false }
  }, [projectId])
  if (!count) return null
  if (!asking) return <Button size="sm" onClick={() => setAsking(true)}>Reset autopilot settings</Button>
  return <div className="flex flex-wrap items-center gap-2">
    <span>Forget {count === 1 ? 'the setting' : `the ${count} settings`} changed in your ground station?</span>
    <Button size="sm" onClick={() => void getApi().viewport.autopilotSettings(projectId, true).then((result) => { if (result.ok) { setCount(result.data); setAsking(false) } }).catch(console.error)}>Reset</Button>
    <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>Keep</Button>
  </div>
}

const isCustom = (stack: Stack) => stack === 'custom' || stack === 'esp32'

export function AutopilotSetup({ choice, onChange, plan, sensors, onSensorChange, projectId, exportDisabled, onExport, input, onMode, record, flightController }: {
  choice: AutopilotChoice
  onChange: (choice: AutopilotChoice) => void
  /** What the choice starts, or what still has to be done first. */
  plan: AutopilotPlan | string
  sensors: AutopilotSensors
  onSensorChange: (key: keyof AutopilotSensors, checked: boolean) => void
  projectId: string
  exportDisabled: boolean
  onExport: () => void
  input: ComponentProps<typeof FlightInputSelector>
  onMode: ComponentProps<typeof FlightModeSelect>['onMode']
  record?: { checked: boolean; onChange: (checked: boolean) => void }
  /** The project's flight controller, which decides what a real board can run. */
  flightController?: { name: string; componentId?: string }
}) {
  const { on, profile } = choice
  const { stack, mode } = profile
  const hardware = mode === 'HITL'
  const board = boardOfComponent(flightController?.componentId)
  // SITL runs on this computer, so only a real board limits the choice.
  const refused = hardware && board ? (Object.keys(firmware) as Stack[]).flatMap((key) => {
    const why = stackRefusal(board, key)
    return why ? [{ key, ...why }] : []
  }) : []
  const missing = (['compass', 'gps', 'positionEstimator'] as const).filter((key) => !sensors[key])
  const update = (patch: Partial<Profile>) => onChange({ on, profile: { ...profile, propellersOff: false, ...patch } })
  return <div className="space-y-3">
    <Checkbox role="switch" checked={on} onChange={(event) => onChange({ on: event.currentTarget.checked, profile })}>Use an autopilot</Checkbox>
    {!on ? <div className="space-y-2 text-label text-fg-muted">
      <p>Vinci flies the drone with its own controller. You steer with the keyboard or a gamepad.</p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <FlightModeSelect mode={input.mode} running={false} device={input.selected !== null} onMode={onMode} />
        <FlightInputSelector {...input} compact />
      </div>
    </div> : <div className="space-y-3 text-label text-fg-muted">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Segmented label="Autopilot type">
          {(['SITL', 'HITL'] as const).map((next) => <SegmentButton key={next} pressed={mode === next}
            onClick={() => { if (next !== mode) update({ mode: next, port: next === 'SITL' ? firmware[stack].port : '', board: '', build: undefined, auxiliary: false }) }}>{next}</SegmentButton>)}
        </Segmented>
        <label className="flex items-center gap-2">Flight stack
          <Select data-testid="autopilot-stack" value={stack} onChange={(event) => {
            const next = event.target.value as Stack
            update({ stack: next, port: hardware ? '' : firmware[next].port, board: '', build: undefined, auxiliary: false, rtk: false })
          }}>
            {Object.entries(firmware).filter(([key]) => key === stack || !refused.some((r) => r.key === key)).map(([key, { name }]) => <option key={key} value={key}>{name}</option>)}
          </Select>
        </label>
      </div>
      <p>{hardware ? 'Your real flight board flies the simulated drone.' : 'The flight stack runs on this computer.'} It has full control. {groundStationHint(profile)}</p>
      {refused.length > 0 && <Section title={`Not for the ${board!.name}`} collapsible defaultOpen={refused.some((r) => r.key === stack)} persistKey="flight.setup.refusedStacks" summary={refused.map((r) => firmware[r.key].name).join(', ')}>
        <ul className="space-y-1" data-testid="autopilot-refused">
          {refused.map(({ key, detail, url }) => <li key={key} className={key === stack ? 'text-warn' : undefined}>
            {firmware[key].name}: {detail} {url && <a className="text-accent hover:underline" href={url} target="_blank" rel="noreferrer">Source</a>}
          </li>)}
        </ul>
      </Section>}
      {hardware ? <div className="space-y-2">
        <label className="flex items-center justify-between gap-3">{stack === 'ardupilot' ? 'This computer’s address on the board’s network' : 'Board’s serial port'}
          <input className={cn(fieldClass, 'num w-44')} data-testid="autopilot-port" value={profile.port} maxLength={80}
            placeholder={stack === 'ardupilot' ? '192.168.10.20:9002' : 'COM3'} onChange={(event) => update({ port: event.target.value })} />
        </label>
        <p>{stack === 'ardupilot' ? 'The board needs ArduPilot’s Simulation on Hardware firmware, with the parameters for the sensors below.'
          : stack === 'px4' ? 'The board needs PX4 with hardware-in-the-loop turned on.' : 'The board needs firmware that speaks the Blaze link.'}</p>
        <p className="text-warn">Vinci has not been tested with a real board yet.</p>
        <Checkbox checked={profile.propellersOff ?? false} onChange={(event) => update({ propellersOff: event.currentTarget.checked })}>
          The propellers are off the real drone
        </Checkbox>
      </div> : stack !== 'ardupilot' && <div className="space-y-2">
        <label className="flex items-center justify-between gap-3">Your {firmware[stack].name} connects to 127.0.0.1, port
          <input className={cn(fieldClass, 'num w-24')} data-testid="autopilot-port" value={profile.port} maxLength={5} onChange={(event) => update({ port: event.target.value })} />
        </label>
        {stack === 'px4' && <Checkbox checked={profile.rtk ?? false} onChange={(event) => update({ rtk: event.currentTarget.checked })}>RTK GPS (centimetre position)</Checkbox>}
      </div>}
      {isCustom(stack) && <Checkbox checked={profile.auxiliary ?? false} onChange={(event) => update({ auxiliary: event.currentTarget.checked })}>
        Include slow sensors (needs Blaze Aux in your firmware)
      </Checkbox>}
      {typeof plan === 'string' && <p role="status" data-testid="autopilot-blocked" className="text-warn">{plan}</p>}
      <Section title="Sensors" collapsible defaultOpen={false} persistKey="flight.setup.autopilotSensors"
        summary={`${Object.values(sensors).filter(Boolean).length} of ${Object.keys(sensorLabels).length} on`}>
        <fieldset className="flex flex-wrap gap-x-3 gap-y-1">
          <legend className="sr-only">Sensors the autopilot gets</legend>
          {(Object.keys(sensorLabels) as (keyof AutopilotSensors)[]).map((key) => (
            <Checkbox key={key} labelClassName="gap-1.5" checked={sensors[key]} onChange={(event) => onSensorChange(key, event.target.checked)}>{sensorLabels[key]}</Checkbox>
          ))}
        </fieldset>
      </Section>
      {stack === 'ardupilot' && !hardware && missing.length > 0 &&
        <p data-testid="autopilot-no-missions">ArduCopter refuses waypoint missions until you turn on {new Intl.ListFormat('en').format(missing.map((key) => sensorLabels[key]))} under Sensors.</p>}
      <Section title="Advanced" collapsible defaultOpen={false} persistKey="flight.setup.autopilotAdvanced">
        <div className="space-y-2">
          {record && <Checkbox checked={record.checked} onChange={(event) => record.onChange(event.currentTarget.checked)}>Record camera and depth pictures</Checkbox>}
          <Button size="sm" disabled={exportDisabled} onClick={onExport}>Export autopilot model</Button>
          {stack === 'ardupilot' && !hardware && <SavedSettings key={projectId} projectId={projectId} />}
          <PixhawkFirmware />
        </div>
      </Section>
    </div>}
  </div>
}
