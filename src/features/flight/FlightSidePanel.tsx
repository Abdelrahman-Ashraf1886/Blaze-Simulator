import { CircleCheck } from 'lucide-react'
import type { ComponentProps } from 'react'
import { Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import { NumberField } from '@/components/number-field'
import { Checkbox } from '@/components/ui/checkbox'
import { HelpTip } from '@/components/ui/help-tip'
import { Select } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { DetailedPhysics } from '@/domain/detailed-physics'
import { TRAFFIC, trafficLevels, unrealShowsTraffic, type TrafficLevel } from '@/domain/movers'
import { TWIN_WORLDS, TWIN_WORLD_IDS, type TwinWorldId } from '@/domain/twin-worlds'
import { LiveGraphs } from '../telemetry/LiveGraphs'
import { DebugPanel } from './DebugPanel'
import { damageNote, damageSeverity } from './damage-notes'
import { FlightBlockerChecklist, FlightSetup } from './FlightSetup'
import { FirmwarePanel } from './FirmwarePanel'
import { PixhawkFirmware } from './PixhawkFirmware'
import { SensorNotice } from './sensors/SensorSection'

const panelTabs = { setup: 'Setup', autopilot: 'Autopilot', recording: 'Recording', debug: 'Debug' } as const
export type FlightPanelTab = keyof typeof panelTabs
export type CampusView = 'follow' | 'onboard' | 'preview'
export const UnrealUnverifiedNote = () =>
  <p role="status" className="text-fg-subtle">Unreal is showing an authored level. Its surfaces are not checked against the collision model.</p>
export const isFlightPanelTab = (value: unknown): value is FlightPanelTab => typeof value === 'string' && Object.hasOwn(panelTabs, value)

const autopilotSensorLabels = {
  imu: 'IMU',
  compass: 'Compass',
  barometer: 'Barometer',
  gps: 'GPS',
  positionEstimator: 'Position estimation',
} as const
const detailedLabels = {
  escResponse: 'ESC delay and ramp',
  rotorAirflow: 'Rotor airflow',
  boardHeating: 'PCB heating',
} as const satisfies Record<keyof DetailedPhysics, string>
export type AutopilotSensors = Record<keyof typeof autopilotSensorLabels, boolean>

type SidePanelProps = {
  projectId: string
  tab: FlightPanelTab
  onTabChange: (tab: FlightPanelTab) => void
  setup: ComponentProps<typeof FlightSetup>
  world: {
    id?: TwinWorldId; locked: boolean; onChange: (value: string) => void
    localAir: boolean; setLocalAir: (value: boolean) => void
    campusShelter: boolean; setCampusShelter: (value: boolean) => void
    gustSeed?: number; setGustSeed: (value?: number) => void
    traffic: TrafficLevel; setTraffic: (value: TrafficLevel) => void
    campusView?: CampusView; setCampusView: (value: CampusView) => void
  }
  detailed: { value: DetailedPhysics; hasBoard: boolean; locked: boolean; onChange: (value: DetailedPhysics) => void }
  thrustFactor?: string
  bench: ComponentProps<typeof FirmwarePanel>
  autopilot: {
    sensors: AutopilotSensors
    onSensorChange: (key: keyof AutopilotSensors, checked: boolean) => void
    exportDisabled: boolean
    onExport: () => void
  }
  recording: {
    enabled: boolean
    onChange: (enabled: boolean) => void
    runBytes?: number
    totalBytes?: number
    graphs: ComponentProps<typeof LiveGraphs>
  }
  debug: ComponentProps<typeof DebugPanel>
  partNames?: ReadonlyMap<string, string>
  alerts: {
    engineBlock: string | null
    landingWarning?: string | null
    startingSitl: boolean
    sitlError?: string
    localUnrealError?: string
    unrealUnverified?: boolean
    recordingError?: string
    exportError?: string
    tuningError: string | null
    loadingTuning: boolean
    unsupported?: string[]
    onRetryTuning: () => void
    runSensorMode: ComponentProps<typeof SensorNotice>['mode']
  }
}

const bytes = (size?: number) => size === undefined ? '—' : `${size.toLocaleString()} B`

const emptyNames = new Map<string, string>()

export function FlightSidePanel({ projectId, tab, onTabChange, setup, world, detailed, thrustFactor, bench, autopilot, recording, debug, partNames, alerts }: SidePanelProps) {
  const sensorMode = setup.conditions.sensors?.mode
  const damage = debug.frame.damage
  const damageDropped = debug.frame.damageDropped ?? 0
  const names = partNames ?? emptyNames
  return (
    <aside aria-label="Flight panel" className="w-full min-w-0 shrink-0 overflow-y-auto border-t border-line bg-chrome px-4 py-3 @min-[800px]:h-full @min-[800px]:w-[min(40%,400px)] @min-[800px]:border-l @min-[800px]:border-t-0">
      <div className="space-y-2 text-label text-fg-muted empty:hidden">
        {setup.blockers.length > 0 ? (
          <FlightBlockerChecklist projectId={projectId} blockers={setup.blockers} onFlightField={() => onTabChange('setup')} />
        ) : (
          <p className="flex items-center gap-2 text-ok" data-testid="flight-ready">
            <CircleCheck className="size-3.5 shrink-0" aria-hidden /> Ready to fly: every value the simulation needs is stated or entered.
          </p>
        )}
        {alerts.engineBlock && <p className="text-warn" data-testid="flight-engine-block">{alerts.engineBlock}</p>}
        {alerts.landingWarning && <p role="status" className="text-warn" data-testid="flight-terrain-landing-warning">{alerts.landingWarning}</p>}
        {alerts.startingSitl && <p role="status">Starting ArduCopter. The first launch downloads the Windows runtime.</p>}
        {alerts.sitlError && <p role="alert" className="whitespace-pre-wrap text-fault">{alerts.sitlError}</p>}
        {alerts.localUnrealError && <p role="alert" className="text-fault">{alerts.localUnrealError}</p>}
        {alerts.unrealUnverified && <UnrealUnverifiedNote />}
        {alerts.recordingError && <p role="alert" className="text-fault">Recording stopped: {alerts.recordingError}</p>}
        {alerts.exportError && <p role="alert" className="text-fault">{alerts.exportError}</p>}
        {alerts.tuningError ? <p role="alert" className="text-fault">Saved tuning: {alerts.tuningError}{' '}
          <button className="text-accent" type="button" onClick={alerts.onRetryTuning}>Retry</button>
        </p> : alerts.loadingTuning ? <p role="status">Loading saved tuning…</p> : null}
        {alerts.unsupported && alerts.unsupported.length > 0 && (
          <p className="text-warn" role="status">Attitude hold cannot use these saved overrides: {alerts.unsupported.join(', ')}. Choose a PX4 mode to apply them.</p>
        )}
        {setup.locked && alerts.runSensorMode !== sensorMode && <SensorNotice mode={alerts.runSensorMode} compact />}
        {damage && damage.length > 0 && (
          <section aria-label="Damage" data-testid="flight-damage-notes" className="border-t border-line pt-2">
            <div className="flex items-baseline justify-between gap-2 text-caption font-medium text-fg">
              <span>Damage ({damage.length})</span>
              {damageDropped > 0 && <span className="num text-fg-subtle">+{damageDropped} omitted</span>}
            </div>
            <ul role="status" className="mt-1 max-h-36 space-y-1 overflow-y-auto">
              {damage.map((event, index) => {
                const severity = damageSeverity(event.kind)
                const tone = severity === 'fault' ? 'text-fault' : severity === 'warn' ? 'text-warn' : 'text-ok'
                return (
                  <li key={`${event.timeS}-${event.partId}-${event.kind}-${index}`} className="flex items-baseline gap-2 leading-snug">
                    <span className="num shrink-0 text-caption text-fg-subtle">{event.timeS.toFixed(2)} s</span>
                    <span className={tone}>{damageNote(event, names)}</span>
                  </li>
                )
              })}
            </ul>
          </section>
        )}
      </div>
      <Tabs value={tab} onValueChange={(value) => { if (isFlightPanelTab(value)) onTabChange(value) }}>
        <TabsList aria-label="Flight panel" className="gap-2 overflow-x-auto px-0.5">
          {Object.entries(panelTabs).map(([value, label]) => <TabsTrigger className="mb-0" key={value} value={value}>{label}</TabsTrigger>)}
        </TabsList>
        <TabsContent value="setup" className="space-y-3 pt-3">
          <div className="space-y-1 text-label text-fg-muted">
            <div className="flex items-center gap-2">
              <label htmlFor="flight-world">World</label>
              <Select id="flight-world" value={world.id ?? ''} disabled={world.locked} onChange={(event) => world.onChange(event.target.value)}>
                <option value="">Project environment</option>
                {TWIN_WORLD_IDS.map((id) => <option key={id} value={id}>{TWIN_WORLDS[id].name}</option>)}
              </Select>
            </div>
            {world.id && <p>{TWIN_WORLDS[world.id].description}</p>}
            {world.id === 'alamein-v9' && <fieldset disabled={world.locked} className="min-w-0 space-y-1">
  <div className="flex items-center gap-2">
                <label htmlFor="campus-traffic">Moving buses and students</label>
                <Select id="campus-traffic" value={world.traffic} onChange={(event) => world.setTraffic(event.target.value as TrafficLevel)}>
                  {trafficLevels(world.id).map((level) => <option key={level} value={level}>{TRAFFIC[level].label}</option>)}
                </Select>
              </div>
              {world.traffic !== 'off' && <p>They are solid and show up in range and LiDAR readings. SITL and exported models keep the campus static.</p>}
              <p>This world has its own 3D view. Embedded Unreal and campus airflow work only with AAST New Alamein.</p>
            </fieldset>}
            {world.id === 'alamein' && <fieldset disabled={world.locked} className="min-w-0 space-y-1">
              {world.campusView === undefined
                ? <p>The embedded Unreal campus requires the Windows viewer. This device uses the lightweight preview.</p>
                : <div className="flex items-center gap-2">
                  <label htmlFor="campus-renderer">Local view</label>
                  <Select id="campus-renderer" value={world.campusView} onChange={(event) => world.setCampusView(event.target.value as CampusView)}>
                    <option value="follow">Unreal · Follow</option>
                    <option value="onboard">Unreal · Onboard</option>
                    <option value="preview">Lightweight preview</option>
                  </Select>
                </div>}
              <div className="flex items-center gap-2">
                <label htmlFor="campus-traffic">Moving buses and students</label>
                <Select id="campus-traffic" value={world.traffic} onChange={(event) => world.setTraffic(event.target.value as TrafficLevel)}>
                  {trafficLevels(world.id).map((level) => <option key={level} value={level}>{TRAFFIC[level].label}</option>)}
                </Select>
              </div>
              {world.traffic !== 'off' && <p>They are solid and show up in range and LiDAR readings. SITL and exported models keep the campus static.</p>}
              {world.campusView && !unrealShowsTraffic(world.id, world.traffic) && <p>This traffic shows in the lightweight preview only.</p>}
              <Checkbox checked={world.localAir} onChange={(e) => world.setLocalAir(e.currentTarget.checked)}>
                Campus airflow
              </Checkbox>
              {world.localAir && <>
                <p>Needs Wind to be set. Buildings shelter what is behind them. Turn on Ground effect for raised surfaces.</p>
                <Checkbox checked={world.campusShelter} onChange={(e) => world.setCampusShelter(e.currentTarget.checked)}>
                  Shelter behind the other campus buildings too
                </Checkbox>
                <NumberField<number | undefined> id="flight-local-gust-seed" key={world.gustSeed ?? 'off'}
                  label="Extra gust seed" placeholder="Off" width={110} initial={String(world.gustSeed ?? '')}
                  parse={(text) => {
                    const raw = text.trim()
                    if (!raw) return { ok: true, value: undefined }
                    if (!/^\d+$/.test(raw) || Number(raw) > 0xffffffff) return { ok: false, message: 'Enter 0–4294967295 or leave blank.' }
                    return { ok: true, value: Number(raw) }
                  }} onCommit={world.setGustSeed} />
              </>}
            </fieldset>}
          </div>
          <FlightSetup {...setup} />
          <Section title="Detailed physics" actions={<HelpTip topic="Detailed physics">
            On by default. Also used by Scenarios and Tuning. ESC timing, blade shape and board cooling are typical values, not measured on your parts.
          </HelpTip>}>
            <fieldset disabled={detailed.locked} className="flex flex-wrap gap-x-3 gap-y-1 text-label text-fg-muted">
              <legend className="sr-only">Detailed physics</legend>
              {(Object.keys(detailedLabels) as (keyof DetailedPhysics)[]).map((key) => (
                <Checkbox key={key} labelClassName="gap-1.5" checked={detailed.value[key]} disabled={key === 'boardHeating' && !detailed.hasBoard}
                  onChange={(event) => detailed.onChange({ ...detailed.value, [key]: event.target.checked })}>{detailedLabels[key]}</Checkbox>
              ))}
            </fieldset>
          </Section>
          {thrustFactor && <p className="text-label text-fg-muted" data-testid="thrust-factor">{thrustFactor}</p>}
        </TabsContent>
        <TabsContent value="autopilot" forceMount className="space-y-3 pt-3 text-label text-fg-muted data-[state=inactive]:hidden">
          <FirmwarePanel {...bench} />
          <PixhawkFirmware />
          <Section title="External autopilot sensors" actions={<HelpTip topic="External autopilot sensors">
            Match the sensors connected to the simulated Pixhawk. Waypoints in this profile require an IMU, compass, GPS and position estimation.
          </HelpTip>}>
            <fieldset disabled={bench.active} className="mb-3 flex flex-wrap gap-x-3 gap-y-1">
              <legend className="sr-only">Sensors available to PX4 or ArduPilot</legend>
              {(Object.keys(autopilotSensorLabels) as (keyof AutopilotSensors)[]).map((key) => (
                <Checkbox key={key} labelClassName="gap-1.5" checked={autopilot.sensors[key]}
                  onChange={(event) => autopilot.onSensorChange(key, event.target.checked)}>{autopilotSensorLabels[key]}</Checkbox>
              ))}
            </fieldset>
            <Button size="sm" disabled={autopilot.exportDisabled} onClick={autopilot.onExport}>Export autopilot model</Button>
          </Section>
        </TabsContent>
        <TabsContent value="recording" className="space-y-3 pt-3 text-label text-fg-muted">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Checkbox checked={recording.enabled} onChange={(event) => recording.onChange(event.target.checked)}>Record runs</Checkbox>
            <span>This run <span className="num">{bytes(recording.runBytes)}</span></span>
            <span>On disk <span className="num">{bytes(recording.totalBytes)}</span></span>
          </div>
          {/* The graph cards title themselves with h3. */}
          {tab === 'recording' && <><h2 className="sr-only">Live graphs</h2><LiveGraphs {...recording.graphs} /></>}
        </TabsContent>
        <TabsContent value="debug" className="pt-3"><DebugPanel {...debug} /></TabsContent>
      </Tabs>
    </aside>
  )
}
