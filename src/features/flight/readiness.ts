import { feedModel } from '../../domain/board-ports'
/**
 * What the live flight needs before it can start, and the engine payload built from the assembly.
 *
 * Nothing is invented (derive or ask): everything `readyToFly` lists, plus the two flight conditions no
 * source can state for this build, the ambient altitude (air density, ISA) and the battery cut-off (when the
 * run ends), are the user's entries. While anything is missing there is no payload, only the list.
 * Pure (no React, no IPC); the engine refuses an incomplete request too.
 */
import type { AssemblyDocument, FlightConditionsDoc, FlightStartInput } from '../../../electron/ipc/contract'
import { Quaternion, Vector3 } from 'three'
import physics from '../../../database/reference/physics.v1.json'
import { airDensity, isaConstants } from '../../domain/atmosphere'
import { lowestPoint } from '../../domain/collisions'
import { boardThermal, ESC_RESPONSE, rotorAero, type DetailedPhysics } from '../../domain/detailed-physics'
import { simGroundEffect, type MissingValue, type SimEnvironment, type SimFlightEnvironment } from '../../domain/environment'
import { vehicleDefinition, type VehicleDefinition } from '../../domain/mass'
import { propulsionDefinition, type PropulsionDefinition, type ReadyLink } from '../../domain/propulsion'
import type { FlightSessionStartParams } from '../../../electron/main/engine/protocol'
import { fitBuildThrustCurve, type BuildThrustCurveFit } from '../../domain/thrust-curve'
import { terrainLandingSlope } from '../../domain/terrain'
import { simWind } from '../../domain/wind'
import type { FrameGeometry } from '../../three/frame-geometry'
import { bodyAreas } from '../workshop/aero-input'
import { shapeExtent, type AssetBounds } from '../workshop/assembly-ops'
import { linkedComponent, type ComponentIndex } from '../workshop/links'
import { massState } from '../workshop/mass-input'
import { motorSlots, propulsionState } from '../workshop/propulsion-input'
import { startEnvironment } from '../workshop/environment/start-environment'
import { flightSensors, sensorBlockerLabel, sensorFieldId, sensorId, sensorSources } from './sensors/settings'
import type { GridRead } from '../workshop/environment/terrain-preview'

// ---- The user's flight conditions ----------------------------------------------------------------------

export type CutoffType = FlightStartInput['cutoff']['type']

/**
 * The user's flight conditions, saved with the project (`assembly.flight`, schema v12). No defaults; null =
 * not entered. (The air density each motor's propeller data was taken at is not here: it belongs to that
 * data, `ReferenceDensity` in src/domain/propulsion.ts, and rides in the propulsion definition per motor.)
 */
export type FlightConditions = FlightConditionsDoc

export const EMPTY_CONDITIONS: FlightConditions = { ambientAltitudeM: null, temperatureC: null, cutoffType: 'voltageV', cutoffValue: null }

/** The project's flight conditions, or nothing entered. */
export const conditionsOf = (doc: AssemblyDocument): FlightConditions => doc.flight ?? EMPTY_CONDITIONS

const ISA = isaConstants(physics)
/** Air density for the user's altitude and temperature (`src/domain/atmosphere.ts`). */
export const airDensityFor = (altitudeM: number, temperatureC: number | null) => airDensity(ISA, altitudeM, temperatureC ?? undefined)

// ---- The checklist -------------------------------------------------------------------------------------

export type FlightLink = ReadyLink | { to: 'flight-field'; elementId: string }
export interface FlightBlocker {
  id: string
  label: string
  detail: string
  link: FlightLink | null
}

export function groupBlockers(blockers: readonly FlightBlocker[]): { place: 'Flight setup' | 'Workshop' | 'Component library' | 'Other'; items: FlightBlocker[] }[] {
  const places = ['Flight setup', 'Workshop', 'Component library', 'Other'] as const
  const grouped = new Map<typeof places[number], FlightBlocker[]>(places.map((place) => [place, []]))
  for (const blocker of blockers) {
    const place = blocker.link?.to === 'flight-field' ? 'Flight setup'
      : blocker.link?.to === 'component' ? 'Component library'
        : blocker.link === null ? 'Other' : 'Workshop'
    grouped.get(place)!.push(blocker)
  }
  return places.flatMap((place) => {
    const items = grouped.get(place)!
    return items.length ? [{ place, items }] : []
  })
}

/** The flight conditions still missing, each linked to its field on the flight page. */
export function conditionBlockers(c: FlightConditions): FlightBlocker[] {
  const items: FlightBlocker[] = []
  if (c.ambientAltitudeM === null) {
    items.push({ id: 'flight-altitude', label: 'Ambient altitude', detail: 'Sets the air density (standard atmosphere); enter it under Flight setup.', link: { to: 'flight-field', elementId: 'flight-altitude' } })
  }
  if (c.cutoffValue === null) {
    items.push({
      id: 'flight-cutoff',
      label: 'Battery cut-off',
      detail: 'The pack voltage, or the charge drawn, at which the run ends. No source states it for your pack; enter it under Flight setup.',
      link: { to: 'flight-field', elementId: 'flight-cutoff-value' },
    })
  }
  return items
}

// ---- The engine payload --------------------------------------------------------------------------------

/** What the assembly gives the engine; the user's flight conditions are added by `flightGate`. */
export interface EnginePayload extends SimFlightEnvironment {
  vehicle: VehicleDefinition
  propulsion: PropulsionDefinition
  thrustFit: BuildThrustCurveFit | null
  aero: { cdBody: [number, number, number]; areaM2: [number, number, number] }
  environment: SimEnvironment
  /** On terrain, the engine resolves Z using startClearanceM. */
  startPositionM: [number, number, number]
  startClearanceM?: number
  sensors?: FlightSessionStartParams['sensors']
  /** Not for an external autopilot: its own ESC timing applies there. */
  esc?: FlightSessionStartParams['esc']
}

export type PayloadResult = { ok: true; payload: EnginePayload } | { ok: false; blockers: FlightBlocker[] }

function surfaceBlocker({ field, message }: MissingValue): FlightBlocker {
  const obstacle = field.match(/^obstacles\[(\d+)\]\.(\w+)$/)
  const id = obstacle ? `obstacle-${Number(obstacle[1]) + 1}-${obstacle[2]}` : field === 'terrain.assetId' ? 'terrain-grid' : field.replace('.', '-')
  const surface = obstacle ? `Obstacle ${Number(obstacle[1]) + 1}` : field.startsWith('terrain.') ? 'Terrain' : 'Ground'
  const coefficient = field.match(/\.(friction|restitution)$/)?.[1]
  const label = coefficient ? `${surface} ${coefficient} coefficient` : surface
  return { id, label, detail: message, link: { to: 'environment', elementId: id } }
}

const environmentControls: Record<string, string> = {
  wind: 'wind-setting',
  'wind.fromDeg': 'wind-from',
  'wind.mean': 'wind-mean',
  'wind.mean.speedMps': 'wind-speed',
  'wind.mean.speedAt20FtMps': 'wind-speed-20ft',
  'wind.mean.roughness': 'wind-roughness',
  'wind.mean.roughness.lengthM': 'wind-roughness-length',
  'wind.gust': 'wind-gust',
  'wind.gust.amplitudeMps': 'wind-gust-amplitude',
  'wind.gust.lengthM': 'wind-gust-length',
  'wind.gust.startS': 'wind-gust-start',
  groundEffect: 'ground-effect',
}

/** Flight and scenarios supply the loaded terrain state. The step-test caller keeps its existing readiness. */
export function enginePayload(
  doc: AssemblyDocument, geo: FrameGeometry, components: ComponentIndex, assets: AssetBounds,
  environmentInput?: { terrain?: GridRead; spawnXYM?: [number, number]; airflow?: SimEnvironment['airflow'] },
  detailed?: DetailedPhysics,
): PayloadResult {
  const [startX, startY] = environmentInput?.spawnXYM ?? [0, 0]
  const { mp, motors } = massState(doc, geo, components, assets)
  const propulsion = propulsionState(doc, geo, components)
  const blockers: FlightBlocker[] = environmentInput
    ? propulsion.ready.filter(({ link }) => link?.to !== 'environment')
    : propulsion.ready
  const env = startEnvironment(doc.environment, environmentInput && assets, environmentInput?.terrain)
  if (environmentInput && !env.ok) blockers.push(...env.missing.map(surfaceBlocker))

  const wind = simWind(environmentInput ? doc.flight?.wind : undefined)
  const setting = environmentInput ? doc.flight?.groundEffect : undefined
  const groundEffect = simGroundEffect(setting, setting === true ? motorSlots(doc, geo, components) : [])
  for (const missing of [wind, groundEffect]) {
    if (missing.ok) continue
    for (const { field, message } of missing.missing) {
      const elementId = environmentControls[field]
      blockers.push({
        id: elementId ?? field,
        label: field.startsWith('wind') ? 'Wind' : 'Ground effect',
        detail: message,
        link: elementId ? { to: 'flight-field', elementId } : null,
      })
    }
  }
  const conditions = conditionsOf(doc)
  const sensors = conditions.sensors && conditions.sensors.mode !== 'off'
    ? flightSensors(conditions, sensorSources(doc.parts, components))
    : undefined
  for (const { path, message } of sensors?.missing ?? []) {
    // The regular altitude blocker already links to this field when it is empty.
    if (path === 'conditions.ambientAltitudeM' && conditions.ambientAltitudeM === null) continue
    blockers.push({
      id: sensorId(path), label: sensorBlockerLabel(path), detail: message,
      link: { to: 'flight-field', elementId: sensorFieldId(path) },
    })
  }
  if (blockers.length || !wind.ok || !groundEffect.ok) return { ok: false, blockers }
  const battery = doc.parts.find((p) => p.kind === 'battery')
  const vehicle = vehicleDefinition(mp, motors)
  const definition = propulsionDefinition(propulsion.motors, battery ? linkedComponent(battery, components) : null)
  const feed = doc.boardFeed
  if (feed) {
    const shape = doc.parts.find((part) => part.id === feed.partId)?.shape
    const model = definition && feedModel(feed, doc, definition)
    if (shape?.type !== 'model' || shape.assetId !== feed.assetId || !definition || !model) {
      return { ok: false, blockers: [{ id: 'board', label: 'Invalid ESC feed', detail: 'Open PCB to remove or replace the flight feed.', link: null }] }
    }
    Object.assign(definition, model)
    const size = detailed?.boardHeating ? shapeExtent(shape, assets) : null
    const thermal = size && boardThermal(size, feed.tempC, conditions.temperatureC
      ?? ISA.t0 + ISA.lapseRate * (conditions.ambientAltitudeM ?? 0) - 273.15)
    if (thermal) definition.boardThermal = thermal
  }
  const rotors = detailed?.rotorAirflow ? rotorAero(motorSlots(doc, geo, components)) : undefined
  const cd = doc.bodyDrag?.cd
  const area = bodyAreas(doc, geo, components, assets).area
  if (!vehicle || !definition || !cd || cd.some((v) => v === null) || !env.ok || area.some((a) => !(a > 0))) {
    // `readyToFly` is empty, so this cannot happen for a consistent assembly; refuse rather than guess.
    return { ok: false, blockers: [{ id: 'incomplete', label: 'The build is not complete', detail: 'The engine payload could not be built from this assembly.', link: null }] }
  }
  return {
    ok: true,
    payload: {
      vehicle,
      propulsion: definition,
      // Fixed sea-level ISA reference from the 4.9 baseline (scenarios.spec.ts:104).
      thrustFit: fitBuildThrustCurve(propulsion.motors, {
        ...definition.battery,
        internalResistanceOhm: definition.battery.internalResistanceOhm + (definition.boardResistanceOhm ?? 0),
      }, airDensityFor(0, null), definition.boardPortsOhm),
      aero: { cdBody: cd as [number, number, number], areaM2: area },
      environment: {
        ...env.environment,
        ...(environmentInput?.airflow && { airflow: environmentInput.airflow }),
        ...(rotors && { rotorAero: rotors }),
      },
      ...(detailed?.escResponse && { esc: ESC_RESPONSE }),
      ...(sensors?.payload === undefined ? {} : { sensors: sensors.payload }),
      ...(wind.wind === undefined ? {} : { wind: wind.wind }),
      ...(groundEffect.radiiM === undefined ? {} : { groundEffect: groundEffect.radiiM }),
      ...(env.environment.terrain
        ? { startPositionM: [startX, startY, 0], startClearanceM: 0 }
        : { startPositionM: [startX, startY, -lowestPoint(vehicle.parts.map((p) => ({ shape: p.shape, ...p.pose })))] }),
    },
  }
}

/** The landing advisory uses the collision geometry at the planned start XY and level start heading. */
export function terrainLandingWarning(result: PayloadResult): string | undefined {
  if (!result.ok) return undefined
  const { vehicle, environment: { terrain }, startPositionM: [x, y] } = result.payload
  if (!terrain) return undefined
  const down = new Vector3(0, 0, -1)
  // Reuse the collision support calculation (collisions.ts:359–365) in each horizontal direction.
  const extent = (dx: number, dy: number) => {
    const rotation = new Quaternion().setFromUnitVectors(new Vector3(dx, dy, 0), down)
    return -lowestPoint(vehicle.parts.map(({ shape, pose }) => ({
      shape,
      position: new Vector3(...pose.position).applyQuaternion(rotation).toArray(),
      quaternion: rotation.clone().multiply(new Quaternion(...pose.quaternion)).toArray(),
    })))
  }
  const slope = terrainLandingSlope(terrain, {
    min: [x - extent(-1, 0), y - extent(0, -1)],
    max: [x + extent(1, 0), y + extent(0, 1)],
  }, terrain.friction)
  if (!slope?.exceedsLimit) return undefined
  return `The terrain at the flight start is up to ${slope.slopeDeg.toFixed(1)}°. With friction ${terrain.friction}, the limit for staying put is ${slope.limitDeg.toFixed(1)}°. The vehicle may slide when landing here.`
}

export type FlightGate = { ok: true; input: FlightStartInput & Pick<EnginePayload, 'environment' | 'sensors'>; thrustFit: BuildThrustCurveFit | null } | { ok: false; blockers: FlightBlocker[] }

const missingFlightValues = 'Enter the missing values first (Flight setup).'

export function startBlock(s: {
  engineBlock: string | null
  gateOk: boolean
  device: 'none' | 'ready' | 'attitude-hold' | 'uncalibrated'
  tuning: 'ready' | 'loading' | 'failed'
}): string | null {
  if (s.engineBlock !== null) return s.engineBlock
  if (!s.gateOk) return missingFlightValues
  if (s.device === 'attitude-hold') return 'Attitude hold cannot be flown with a controller. Choose another mode or input.'
  if (s.device === 'uncalibrated') return 'Calibrate this controller in Input devices first.'
  if (s.tuning === 'loading') return 'Loading the saved tuning…'
  if (s.tuning === 'failed') return 'The saved tuning could not be loaded. Retry in the flight panel.'
  return null
}

export function sitlBlock(s: { gateOk: boolean; aircraftReady: boolean; running: boolean; exporting: boolean }): string | null {
  if (!s.gateOk) return missingFlightValues
  if (!s.aircraftReady) return 'Preparing the aircraft model…'
  if (s.running) return 'Stop the current flight first.'
  if (s.exporting) return 'Wait for the export to finish.'
  return null
}

/** Ready to fly: the build is complete and the conditions are entered. Otherwise everything still open. */
export function flightGate(result: PayloadResult, c: FlightConditions): FlightGate {
  const missing = conditionBlockers(c)
  if (!result.ok) return { ok: false, blockers: [...result.blockers, ...missing] }
  if (missing.length > 0 || c.ambientAltitudeM === null || c.cutoffValue === null) return { ok: false, blockers: missing }
  const { payload } = result
  return {
    ok: true,
    thrustFit: payload.thrustFit,
    input: {
      vehicle: payload.vehicle,
      propulsion: payload.propulsion,
      aero: payload.aero,
      environment: payload.environment,
      ...(payload.sensors === undefined ? {} : { sensors: payload.sensors }),
      ...(payload.esc === undefined ? {} : { esc: payload.esc }),
      ...(payload.wind === undefined ? {} : { wind: payload.wind }),
      ...(payload.groundEffect === undefined ? {} : { groundEffect: payload.groundEffect }),
      airDensityKgM3: airDensityFor(c.ambientAltitudeM, c.temperatureC),
      cutoff: { type: c.cutoffType, value: c.cutoffValue },
      startPositionM: payload.startPositionM,
      ...(payload.startClearanceM === undefined ? {} : { startClearanceM: payload.startClearanceM }),
    },
  }
}
