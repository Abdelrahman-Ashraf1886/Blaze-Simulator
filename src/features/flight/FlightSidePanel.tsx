import type { ComponentProps, ReactNode } from 'react'
import { Section } from '@/components/section'
import { ThrustFactorReadout } from '@/components/thrust-factor-readout'
import { Button } from '@/components/ui/button'
import { NumberField } from '@/components/number-field'
import { Checkbox } from '@/components/ui/checkbox'
import { HelpTip } from '@/components/ui/help-tip'
import { Select } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { DetailedPhysics } from '@/domain/detailed-physics'
import { TRAFFIC, trafficLevels, unrealShowsTraffic, type TrafficLevel } from '@/domain/movers'
import { TWIN_WORLDS, TWIN_WORLD_IDS, type TwinWorldId } from '@/domain/twin-worlds'
import { formatBytes } from '@/lib/utils'
import { LiveGraphs } from '../telemetry/LiveGraphs'
import { DebugPanel } from './DebugPanel'
import { flightPanelId } from './use-flight-full-screen'
import { FlightSetup } from './FlightSetup'
import { FirmwarePanel } from './FirmwarePanel'
import { PixhawkFirmware } from './PixhawkFirmware'

const panelTabs = { setup: 'Setup', autopilot: 'Autopilot', recording: 'Recording', debug: 'Debug' } as const
export type FlightPanelTab = keyof typeof panelTabs
export type CampusView = 'follow' | 'onboard' | 'preview'
/** How Unreal draws the V9 campus. The physics is the same. */
export type CampusLook = { night: boolean; effects: boolean }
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
  hidden: boolean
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
    campusLook: CampusLook; setCampusLook: (value: CampusLook) => void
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
  alerts: ReactNode
}

export function FlightSidePanel({ hidden, tab, onTabChange, setup, world, detailed, thrustFactor, bench, autopilot, recording, debug, alerts }: SidePanelProps) {
  return (
    <aside id={flightPanelId} aria-label="Flight panel" className={hidden ? 'hidden' : 'relative min-h-0 min-w-0 shrink-0 scroll-pt-16 border-t border-line bg-panel px-4 py-3 @min-[800px]:col-start-2 @min-[800px]:row-start-1 @min-[800px]:row-end-3 @min-[800px]:overflow-y-auto @min-[800px]:border-l @min-[800px]:border-t-0'}>
      {alerts}
      <Tabs value={tab} onValueChange={(value) => { if (isFlightPanelTab(value)) onTabChange(value) }}>
        <TabsList aria-label="Flight panel" className="-mx-4 gap-2 overflow-x-auto bg-panel px-4 pt-1 @min-[800px]:sticky @min-[800px]:top-0 @min-[800px]:z-10">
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
              {world.campusView !== undefined && <div className="flex items-center gap-2">
                <label htmlFor="campus-renderer">Local view</label>
                <Select id="campus-renderer" value={world.campusView} onChange={(event) => world.setCampusView(event.target.value as CampusView)}>
                  <option value="preview">Campus model</option>
                  <option value="follow">Unreal · Follow</option>
                  <option value="onboard">Unreal · Onboard</option>
                </Select>
              </div>}
              {world.campusView !== undefined && world.campusView !== 'preview' && <>
                <div className="flex items-center gap-2">
                  <label htmlFor="campus-time">Time of day</label>
                  <Select id="campus-time" value={world.campusLook.night ? 'night' : 'day'}
                    onChange={(event) => world.setCampusLook({ ...world.campusLook, night: event.target.value === 'night' })}>
                    <option value="day">Day</option>
                    <option value="night">Night</option>
                  </Select>
                </div>
                <Checkbox checked={world.campusLook.effects} onChange={(event) => world.setCampusLook({ ...world.campusLook, effects: event.currentTarget.checked })}>
                  Dust, birds and leaves
                </Checkbox>
                <p>Unreal needs a viewer built with the V9 flight levels. Without it, use the campus model.</p>
              </>}
              <div className="flex items-center gap-2">
                <label htmlFor="campus-traffic">Moving buses and students</label>
                <Select id="campus-traffic" value={world.traffic} onChange={(event) => world.setTraffic(event.target.value as TrafficLevel)}>
                  {trafficLevels(world.id).map((level) => <option key={level} value={level}>{TRAFFIC[level].label}</option>)}
                </Select>
              </div>
              {world.traffic !== 'off' && <p>They are solid and show up in range and LiDAR readings, in SITL and exported models too.</p>}
              <p>Campus airflow works only with AAST New Alamein.</p>
            </fieldset>}
            {(world.id === 'pine-valley' || world.id === 'old-town') && <fieldset disabled={world.locked} className="min-w-0 space-y-1">
              {world.campusView !== undefined && <div className="flex items-center gap-2">
                <label htmlFor="campus-renderer">Local view</label>
                <Select id="campus-renderer" value={world.campusView} onChange={(event) => world.setCampusView(event.target.value as CampusView)}>
                  <option value="follow">Unreal · Follow</option>
                  <option value="onboard">Unreal · Onboard</option>
                  <option value="preview">Simple model</option>
                </Select>
              </div>}
              {world.id === 'old-town' && <>
                <div className="flex items-center gap-2">
                  <label htmlFor="campus-traffic">Moving traffic</label>
                  <Select id="campus-traffic" value={world.traffic} onChange={(event) => world.setTraffic(event.target.value as TrafficLevel)}>
                    {trafficLevels(world.id).map((level) => <option key={level} value={level}>{TRAFFIC[level].label}</option>)}
                  </Select>
                </div>
                {world.traffic !== 'off' && <p>They are solid and show up in range and LiDAR readings, in SITL and exported models too.</p>}
              </>}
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
          {thrustFactor && <ThrustFactorReadout value={thrustFactor} testId="thrust-factor" />}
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
            <span>This run <span className="num">{formatBytes(recording.runBytes)}</span></span>
            <span>On disk <span className="num">{formatBytes(recording.totalBytes)}</span></span>
          </div>
          {/* The graph cards title themselves with h3. */}
          {tab === 'recording' && <><h2 className="sr-only">Live graphs</h2><LiveGraphs {...recording.graphs} /></>}
        </TabsContent>
        <TabsContent value="debug" className="pt-3"><DebugPanel {...debug} /></TabsContent>
      </Tabs>
    </aside>
  )
}
