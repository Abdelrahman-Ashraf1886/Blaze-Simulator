import { useEffect, useState } from 'react'
import { getApi } from '@/services/api'
import { GroundEffectSection, WindSection } from '../workshop/environment/FlightEnvironmentSections'
import { CircleAlert } from 'lucide-react'
import { useNavigate } from 'react-router'
import { NumberField, numberParser } from '@/components/number-field'
import { Section } from '@/components/section'
import { Select } from '@/components/ui/select'
import { ISA_MAX_ALTITUDE_M, ISA_MIN_ALTITUDE_M } from '@/domain/atmosphere'
import { cn } from '@/lib/utils'
import { useWorkshopView } from '../workshop/view-store'
import type { CutoffType, EnginePayload, FlightBlocker, FlightConditions, FlightLink } from './readiness'
import { SensorSection, sensorModeLabel } from './sensors/SensorSection'
import type { SensorSources } from './sensors/settings'

/** Empty text clears the value (not set); otherwise a number in [min, max]. */
const optional = (min: number, max: number, unit: string, step: number) => (text: string) => {
  if (text.trim() === '') return { ok: true as const, value: null }
  return numberParser(min, max, unit, step)(text)
}
const show = (v: number | null) => (v === null ? '' : String(v))

/** Focuses `id` once the page that holds it has rendered (a link into the workshop). */
export function focusWhenPresent(id: string, tries = 60) {
  const el = document.getElementById(id)
  if (el) {
    const details = el.closest('details')
    if (details) details.open = true
    el.scrollIntoView({ block: 'center' })
    el.focus()
  } else if (tries > 0) {
    const group = id.startsWith('wind-') ? 'wind' : id === 'ground-effect' ? 'ground-effect' : id.startsWith('flight-sensor-') ? 'sensors' : null
    if (group) document.querySelector<HTMLButtonElement>(`[data-flight-field-group="${group}"] button[aria-expanded="false"]`)?.click()
    requestAnimationFrame(() => focusWhenPresent(id, tries - 1))
  }
}

/** Follows a link to a field: on the flight page, in the workshop, on a part, or in the component library. Other pages share it. */
export function useFollow(projectId: string) {
  const navigate = useNavigate()
  return (link: FlightLink) => {
    if (link.to === 'flight-field') return focusWhenPresent(link.elementId)
    if (link.to === 'component') return void navigate(`/components?id=${encodeURIComponent(link.componentId)}&field=${encodeURIComponent(link.field)}`)
    if (link.to === 'part') useWorkshopView.getState().selectPart(link.partId)
    void navigate(`/workshop/${projectId}`)
    const id = link.to === 'frame-mass' ? 'frame-mass' : link.to === 'body-drag' ? `body-cd-${link.axis}` : link.to === 'environment' ? link.elementId : null
    if (id) focusWhenPresent(id)
  }
}

/**
 * The flight conditions the user enters (no defaults).
 */
export function FlightSetup({ conditions: c, onChange, blockers, environment, terrainId, locked, sensorSources, sensorMountOf }: {
  conditions: FlightConditions
  /** Saves the change with the project (an undo step, like the environment's values). */
  onChange: (label: string, patch: Partial<FlightConditions>) => void
  blockers: readonly FlightBlocker[]
  environment?: EnvironmentPreview
  terrainId?: string | null
  locked: boolean
  sensorSources: SensorSources
  sensorMountOf: (partId: string) => [number, number, number] | undefined
}) {
  return (
    <Section title="Flight setup" count={blockers.length}>
      <div data-testid="flight-conditions">
        <NumberField key={`alt:${c.ambientAltitudeM}`} id="flight-altitude" label="Ambient altitude" unit="m" placeholder="not set" initial={show(c.ambientAltitudeM)} parse={optional(ISA_MIN_ALTITUDE_M, ISA_MAX_ALTITUDE_M, 'm', 1)} onCommit={(v) => onChange('Set ambient altitude', { ambientAltitudeM: v })} />
        <NumberField key={`temp:${c.temperatureC}`} id="flight-temperature" label="Air temperature (blank: standard atmosphere)" unit="°C" placeholder="standard" initial={show(c.temperatureC)} parse={optional(-273, 200, '°C', 0.1)} onCommit={(v) => onChange('Set air temperature', { temperatureC: v })} />
        <div className="flex items-center justify-between gap-3 border-b border-line/60 py-1.5">
          <label htmlFor="flight-cutoff-type" className="text-label text-fg-muted">Battery cut-off at</label>
          <Select
            id="flight-cutoff-type"
            data-testid="flight-cutoff-type"
            value={c.cutoffType}
            onChange={(e) => onChange('Set battery cut-off type', { cutoffType: e.target.value as CutoffType, cutoffValue: null })}
          >
            <option value="voltageV">pack voltage</option>
            <option value="chargeMah">charge drawn</option>
          </Select>
        </div>
        <NumberField
          key={`cut:${c.cutoffType}:${c.cutoffValue}`}
          id="flight-cutoff-value"
          label="Cut-off value"
          unit={c.cutoffType === 'voltageV' ? 'V' : 'mAh'}
          placeholder="not set"
          initial={show(c.cutoffValue)}
          parse={optional(0.001, 1e6, c.cutoffType === 'voltageV' ? 'V' : 'mAh', 0.001)}
          onCommit={(v) => onChange('Set battery cut-off', { cutoffValue: v })}
        />
        <label className="flex items-center justify-between gap-3 border-b border-line/60 py-1.5 text-label text-fg-muted">
          Damage
          <input type="checkbox" role="switch" checked={c.damage !== false} onChange={(event) => onChange('Set damage', { damage: event.currentTarget.checked })} />
        </label>
        <div data-flight-field-group="wind" className="mt-2 border-b border-line">
          <Section title="Wind" collapsible defaultOpen={false} persistKey="flight.setup.wind"
            summary={c.wind?.kind === 'wind' ? 'Set' : c.wind?.kind === 'none' ? 'None' : 'Unset'}
            className="[&>section]:mt-0 [&>section>h3]:hidden">
            <WindSection wind={c.wind} onChange={(wind) => onChange('Set wind', { wind })} />
          </Section>
        </div>
        <div data-flight-field-group="ground-effect" className="border-b border-line">
          <Section title="Ground effect" collapsible defaultOpen={false} persistKey="flight.setup.groundEffect"
            summary={c.groundEffect == null ? 'Unset' : c.groundEffect ? 'On' : 'Off'}
            className="[&>section]:mt-0 [&>section>h3]:hidden">
            <GroundEffectSection value={c.groundEffect} onChange={(groundEffect) => onChange('Set ground effect', { groundEffect })} />
          </Section>
        </div>
        <div data-flight-field-group="sensors" className="border-b border-line">
          <Section title="Sensors" testId="flight-sensors" collapsible defaultOpen={false} persistKey="flight.setup.sensors"
            summary={sensorModeLabel(c.sensors?.mode)}>
            <SensorSection embedded settings={c.sensors} sources={sensorSources} mountOf={sensorMountOf}
              onChange={(sensors) => onChange('Set sensors', { sensors })} />
          </Section>
        </div>
      </div>
      <FlightEnvironmentSummary environment={environment} terrainId={terrainId} />
      {locked && <p className="mt-1 text-caption text-fg-subtle">Conditions apply to the next start.</p>}
    </Section>
  )
}

export function FlightBlockerChecklist({ projectId, blockers, onFlightField }: {
  projectId: string; blockers: readonly FlightBlocker[]; onFlightField: () => void
}) {
  const follow = useFollow(projectId)
  return (
    <div data-testid="flight-blockers">
      <p className="text-label leading-relaxed text-fg-subtle">Resolve these items before starting a flight.</p>
      <ul className="mt-1 border-t border-line">
        {blockers.map(({ id, label, detail, link }) => {
          const body = (
            <>
              <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden />
              <span className="min-w-0">
                <span className="block text-fg">{label}</span>
                <span className="block text-label text-fg-subtle">{detail}</span>
              </span>
            </>
          )
          const cls = 'flex w-full gap-2 py-1.5 text-left text-label leading-snug'
          return (
            <li key={id} data-testid="flight-blocker" data-item={id} className="border-b border-line/60">
              {link ? (
                <button type="button" className={cn(cls, 'hover:bg-hover/50')} onClick={() => {
                  if (link.to === 'flight-field') onFlightField()
                  follow(link)
                }} title="Go to the field">{body}</button>
              ) : (
                <div className={cls}>{body}</div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

type EnvironmentPreview = Pick<EnginePayload, 'environment' | 'wind' | 'groundEffect'>

export function FlightEnvironmentSummary({ environment, terrainId }: { environment?: EnvironmentPreview; terrainId?: string | null }) {
  const [terrainName, setTerrainName] = useState<{ id: string; filename: string }>()
  useEffect(() => {
    if (!terrainId) return
    let active = true
    void (async () => {
      try {
        const list = await getApi().terrain.list()
        const selected = list.ok ? list.data.find(({ id }) => id === terrainId) : undefined
        if (active && selected) setTerrainName(selected)
      } catch {
        // The filename is display metadata. The grid read gates the simulation.
      }
    })()
    return () => { active = false }
  }, [terrainId])
  if (!environment) return null
  const { environment: geometry, wind, groundEffect } = environment
  const surface = geometry.terrain
    ? `Terrain (${terrainName && terrainName.id === terrainId ? terrainName.filename : terrainId ?? 'selected grid'})`
    : geometry.ground ? 'Ground plane' : 'Free space'
  return <p className="mt-2 text-label text-fg-muted" data-testid="flight-environment-summary">
    Next flight uses {surface} · Wind {wind != null ? 'on' : 'off'} · Ground effect {groundEffect ? 'on' : 'off'}
  </p>
}
