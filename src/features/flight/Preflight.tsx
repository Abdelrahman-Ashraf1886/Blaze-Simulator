import type { ComponentProps, ReactNode } from 'react'
import { Link } from 'react-router'
import { NumberField } from '@/components/number-field'
import { Section } from '@/components/section'
import { ThrustFactorReadout } from '@/components/thrust-factor-readout'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { HelpTip } from '@/components/ui/help-tip'
import { Select } from '@/components/ui/select'
import { Segmented, SegmentButton } from '@/components/ui/toolbar'
import type { DetailedPhysics } from '@/domain/detailed-physics'
import { TRAFFIC, trafficLevels, unrealShowsTraffic, type TrafficLevel } from '@/domain/movers'
import { hasLocalView, isCampus, TWIN_WORLDS, TWIN_WORLD_IDS, type TwinWorldId } from '@/domain/twin-worlds'
import { useDocumentTitle } from '@/lib/use-document-title'
import { cn } from '@/lib/utils'
import { AutopilotSetup } from './AutopilotSetup'
import { worldPhoto, type CampusLook, type CampusView, type PictureHeight, type Graphics } from './flight-choices'
import { FlightSetup } from './FlightSetup'

const detailedLabels = {
  escResponse: 'ESC delay and ramp',
  rotorAirflow: 'Rotor airflow',
  forwardLift: 'Forward-flight lift',
  boardHeating: 'PCB heating',
} as const satisfies Record<keyof DetailedPhysics, string>

export type WorldChoice = {
  id?: TwinWorldId; onChange: (value?: TwinWorldId) => void
  /** Undefined where the Unreal viewer cannot run. */
  graphics?: Graphics; setGraphics: (value: Graphics) => void
  localAir: boolean; setLocalAir: (value: boolean) => void
  campusShelter: boolean; setCampusShelter: (value: boolean) => void
  gustSeed?: number; setGustSeed: (value?: number) => void
  traffic: TrafficLevel; setTraffic: (value: TrafficLevel) => void
  pictureHeight: PictureHeight; setPictureHeight: (value: PictureHeight) => void
  campusView: CampusView; setCampusView: (value: CampusView) => void
  campusLook: CampusLook; setCampusLook: (value: CampusLook) => void
}

const worlds: (TwinWorldId | undefined)[] = [...TWIN_WORLD_IDS].sort((a, b) => Number(b === 'alamein-v9') - Number(a === 'alamein-v9'))
worlds.push(undefined)

/** Everything the user decides before a flight. */
export function Preflight({ projectId, projectName, alerts, world, setup, detailed, thrustFactor, autopilot, recording, start }: {
  projectId: string
  projectName: string
  alerts: ReactNode
  world: WorldChoice
  setup: ComponentProps<typeof FlightSetup>
  detailed: { value: DetailedPhysics; hasBoard: boolean; onChange: (value: DetailedPhysics) => void }
  thrustFactor?: string
  autopilot: ComponentProps<typeof AutopilotSetup>
  recording: { enabled: boolean; onChange: (enabled: boolean) => void }
  start: { reason: string | null; onStart: () => void }
}) {
  useDocumentTitle(`${projectName} · Flight Simulator`)
  return <div className="flex h-full min-h-0 flex-col">
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line bg-panel px-6 py-2">
      <h1 className="min-w-0 break-words text-page font-semibold">{projectName} · Flight Simulator</h1>
      <Button asChild variant="link"><Link to={`/workshop/${projectId}`}>Workshop</Link></Button>
    </header>
    <div className="relative min-h-0 flex-1 scroll-pt-6 overflow-y-auto">
      <div className="mx-auto grid w-full max-w-[1900px] items-start gap-x-8 gap-y-8 px-6 py-5 @min-[760px]:grid-cols-2 @min-[1160px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Step number={1} title="World" className="@min-[760px]:col-span-2 @min-[1160px]:col-span-1"><WorldSection {...world} /></Step>
        <Step number={2} title="Aircraft and conditions">
          {alerts}
          <FlightSetup {...setup} />
          <Section title="Advanced" collapsible defaultOpen={false} persistKey="flight.setup.advanced">
            <div className="space-y-3">
              <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-fg-muted">
                <legend className="mb-1 flex items-center gap-1 text-fg">Detailed physics <HelpTip topic="Detailed physics">
                  On by default. Also used by Scenarios and Tuning. Forward-flight lift needs rotor airflow. It adds the lift a rotor gains from moving through the air and lowers the lift of rotors behind others. ESC timing, blade shape and board cooling are typical values, not measured on your parts.
                </HelpTip></legend>
                {(Object.keys(detailedLabels) as (keyof DetailedPhysics)[]).map((key) => (
                  <Checkbox key={key} labelClassName="gap-1.5" checked={detailed.value[key]} disabled={(key === 'boardHeating' && !detailed.hasBoard) || (key === 'forwardLift' && !detailed.value.rotorAirflow)}
                    onChange={(event) => detailed.onChange({ ...detailed.value, [key]: event.target.checked })}>{detailedLabels[key]}</Checkbox>
                ))}
              </fieldset>
              {thrustFactor && <ThrustFactorReadout value={thrustFactor} testId="thrust-factor" />}
            </div>
          </Section>
        </Step>
        <Step number={3} title="Autopilot"><AutopilotSetup {...autopilot} /></Step>
      </div>
    </div>
    <footer className="flex shrink-0 flex-wrap items-center justify-end gap-x-6 gap-y-2 border-t border-line bg-panel px-6 py-3">
      {start.reason && <p className="mr-auto min-w-0 text-label text-fg-muted" data-testid="flight-start-reason">{start.reason}</p>}
      {!autopilot.choice.on && <Checkbox labelClassName="text-label text-fg-muted" checked={recording.enabled} onChange={(event) => recording.onChange(event.target.checked)}>Record this flight</Checkbox>}
      <Button variant="primary" className="h-9 px-6" data-testid="flight-start" disabledReason={start.reason} onClick={start.onStart}>Start flight</Button>
    </footer>
  </div>
}

function Step({ number, title, className, children }: { number: number; title: string; className?: string; children: ReactNode }) {
  return <section className={cn('min-w-0 space-y-4', className)}>
    <h2 className="flex items-center gap-2 text-title font-semibold"><span className="num text-accent">{number}</span>{title}</h2>
    {children}
  </section>
}

function WorldSection(world: WorldChoice) {
  const { id, graphics } = world
  const unreal = graphics === 'high'
  return <div>
    <fieldset>
      <legend className="sr-only">World</legend>
      <div className="grid grid-cols-2 gap-2 @min-[440px]:grid-cols-3 @min-[600px]:grid-cols-4">
        {worlds.map((option) => {
          const photo = worldPhoto(option, unreal && world.campusLook.night)
          return <label key={option ?? 'project'} className={cn('group block cursor-pointer overflow-hidden rounded-sm border border-line bg-well',
            'has-checked:border-accent has-checked:bg-selected has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent')}>
            <input type="radio" name="flight-world" value={option ?? ''} className="sr-only" checked={id === option} onChange={() => world.onChange(option)} />
            {photo ? <img src={photo} alt="" className="aspect-video w-full object-cover" />
              : <span className="grid aspect-video place-items-center bg-chrome px-3 text-center text-caption text-fg-subtle" aria-hidden>From your workshop</span>}
            <span className="block truncate px-2 py-1.5 text-label font-medium group-has-checked:text-accent">{option ? TWIN_WORLDS[option].name : 'Project environment'}</span>
          </label>
        })}
      </div>
    </fieldset>
    <div className="mt-3 space-y-2 text-label text-fg-muted">
      <p>{id ? TWIN_WORLDS[id].description : 'The ground, obstacles and terrain you set in the workshop.'}</p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {graphics && <div className="flex items-center gap-2">Graphics
          <Segmented label="Graphics">
            <SegmentButton pressed={unreal} onClick={() => world.setGraphics('high')}>High</SegmentButton>
            <SegmentButton pressed={!unreal} title="A simpler picture for slower computers. The flight is the same." onClick={() => world.setGraphics('low')}>Low</SegmentButton>
          </Segmented>
        </div>}
        {unreal && hasLocalView(id) && <label className="flex items-center gap-2">Picture
          <Select id="picture-height" value={world.pictureHeight} onChange={(event) => world.setPictureHeight(event.target.value === '720' ? 720 : 1080)}>
            <option value={1080}>1080p, sharper</option>
            <option value={720}>720p, smoother</option>
          </Select>
        </label>}
        {unreal && hasLocalView(id) && <label className="flex items-center gap-2">Camera
          <Select id="campus-renderer" value={world.campusView} onChange={(event) => world.setCampusView(event.target.value as CampusView)}>
            <option value="follow">Follow</option>
            <option value="onboard">Onboard</option>
          </Select>
        </label>}
        {unreal && id === 'alamein-v9' && <label className="flex items-center gap-2">Time of day
          <Select id="campus-time" value={world.campusLook.night ? 'night' : 'day'}
            onChange={(event) => world.setCampusLook({ ...world.campusLook, night: event.target.value === 'night' })}>
            <option value="day">Day</option>
            <option value="night">Night</option>
          </Select>
        </label>}
        {trafficLevels(id).length > 1 && <label className="flex items-center gap-2">{id === 'old-town' ? 'Moving traffic' : 'Moving buses and students'}
          <Select id="campus-traffic" value={world.traffic} onChange={(event) => world.setTraffic(event.target.value as TrafficLevel)}>
            {trafficLevels(id).map((level) => <option key={level} value={level}>{TRAFFIC[level].label}</option>)}
          </Select>
        </label>}
        {unreal && id === 'alamein-v9' && <Checkbox checked={world.campusLook.effects} onChange={(event) => world.setCampusLook({ ...world.campusLook, effects: event.currentTarget.checked })}>
          Dust, birds and leaves
        </Checkbox>}
      </div>
      {graphics === 'low' && <p>Low graphics draw a simpler picture for slower computers. The flight is the same.</p>}
      {unreal && !unrealShowsTraffic(id, world.traffic) && <p role="status" className="text-warn">High graphics cannot show this traffic, so this flight uses Low.</p>}
      {isCampus(id) || id === 'old-town' ? world.traffic !== 'off' && <p>What moves is solid. Range and LiDAR sensors see it{id === 'alamein' ? ', but an autopilot flight keeps this campus still' : ''}.</p> : null}
      {id === 'alamein' && <fieldset className="space-y-1">
        <legend className="sr-only">Campus airflow</legend>
        <Checkbox checked={world.localAir} onChange={(event) => world.setLocalAir(event.currentTarget.checked)}>Campus airflow</Checkbox>
        {world.localAir && <>
          <p>Needs Wind to be set. Buildings shelter what is behind them. Turn on Ground effect for raised surfaces.</p>
          <Checkbox checked={world.campusShelter} onChange={(event) => world.setCampusShelter(event.currentTarget.checked)}>Shelter behind the other campus buildings too</Checkbox>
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
  </div>
}
