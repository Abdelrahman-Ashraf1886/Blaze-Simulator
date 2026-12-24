import type { ComponentProps } from 'react'
import { Section } from '@/components/section'
import { ThrustFactorReadout } from '@/components/thrust-factor-readout'
import { Button } from '@/components/ui/button'
import { NumberField } from '@/components/number-field'
import { Checkbox } from '@/components/ui/checkbox'
import { HelpTip } from '@/components/ui/help-tip'
import { Select } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TWIN_WORLDS, TWIN_WORLD_IDS, type TwinWorldId } from '@/domain/twin-worlds'
import { formatBytes } from '@/lib/utils'
import { LiveGraphs } from '../telemetry/LiveGraphs'
import { DebugPanel } from './DebugPanel'
import { FlightAlerts } from './FlightAlerts'
import { FlightSetup } from './FlightSetup'
import { FirmwarePanel } from './FirmwarePanel'
import { PixhawkFirmware } from './PixhawkFirmware'

const panelTabs = { setup: 'Setup', autopilot: 'Autopilot', recording: 'Recording', debug: 'Debug' } as const
export type FlightPanelTab = keyof typeof panelTabs
export const isFlightPanelTab = (value: unknown): value is FlightPanelTab => typeof value === 'string' && Object.hasOwn(panelTabs, value)

const autopilotSensorLabels = {
  imu: 'IMU',
  compass: 'Compass',
  barometer: 'Barometer',
  gps: 'GPS',
  positionEstimator: 'Position estimation',
} as const
export type AutopilotSensors = Record<keyof typeof autopilotSensorLabels, boolean>

type SidePanelProps = {
  projectId: string
  tab: FlightPanelTab
  onTabChange: (tab: FlightPanelTab) => void
  setup: ComponentProps<typeof FlightSetup>
  world: {
    id?: TwinWorldId; locked: boolean; onChange: (value: string) => void
    localAir: boolean; setLocalAir: (value: boolean) => void
    gustSeed?: number; setGustSeed: (value?: number) => void
    movingActors: boolean; setMovingActors: (value: boolean) => void
  }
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
  alerts: ComponentProps<typeof FlightAlerts>['messages']
}

export function FlightSidePanel({ projectId, tab, onTabChange, setup, world, thrustFactor, bench, autopilot, recording, debug, partNames, alerts }: SidePanelProps) {
  return (
    <aside aria-label="Flight panel" className="relative min-h-0 min-w-0 shrink-0 scroll-pt-16 border-t border-line bg-panel px-4 py-3 @min-[800px]:col-start-2 @min-[800px]:row-start-1 @min-[800px]:row-end-3 @min-[800px]:overflow-y-auto @min-[800px]:border-l @min-[800px]:border-t-0">
      <FlightAlerts projectId={projectId} blockers={setup.blockers} onFlightField={() => onTabChange('setup')}
        frame={debug.frame} partNames={partNames} locked={setup.locked} sensorMode={setup.conditions.sensors?.mode} messages={alerts} />
      <Tabs value={tab} onValueChange={(value) => { if (isFlightPanelTab(value)) onTabChange(value) }}>
        <TabsList aria-label="Flight panel" className="-mx-4 gap-2 overflow-x-auto bg-panel px-4 @min-[800px]:sticky @min-[800px]:top-0 @min-[800px]:z-10">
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
            {world.id === 'alamein' && <fieldset disabled={world.locked} className="min-w-0 space-y-1">
              <Checkbox checked={world.movingActors} onChange={(e) => world.setMovingActors(e.currentTarget.checked)}>
                Moving bus and people
              </Checkbox>
              {world.movingActors && <p>Open World overview to see them all. Built-in 3D view only, so local Unreal stays closed. SITL flights leave them out.</p>}
              <Checkbox checked={world.localAir} onChange={(e) => world.setLocalAir(e.currentTarget.checked)}>
                Local airflow (experimental)
              </Checkbox>
              {world.localAir && <>
                <p>Set Wind for shelter around Engineering. Enable Ground effect for raised surfaces. Applies to this session only.</p>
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
