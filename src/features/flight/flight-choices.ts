import { firmware, type Profile } from '../../../electron/ipc/firmware'
import { trafficLevels, type TrafficLevel } from '@/domain/movers'
import type { TwinWorldId } from '@/domain/twin-worlds'
import { readPref, writePref } from '@/lib/prefs'
import { FLIGHT_MODE_LABELS } from './flight-mode'
import type { FlightMode } from './frame'
import alamein from '@/assets/worlds/alamein.jpg'
import alameinV9 from '@/assets/worlds/alamein-v9.jpg'
import alameinV9Night from '@/assets/worlds/alamein-v9-night.jpg'
import cityStreet from '@/assets/worlds/city-street.jpg'
import forest from '@/assets/worlds/forest.jpg'
import oldTown from '@/assets/worlds/old-town.jpg'
import pineValley from '@/assets/worlds/pine-valley.jpg'
import warehouse from '@/assets/worlds/warehouse.jpg'

/** Unreal draws `high`. The app's own viewport draws `low`. The physics is the same. */
export type Graphics = 'high' | 'low'
export type AutopilotChoice = { on: boolean; profile: Profile }

const photos: Record<TwinWorldId, string> = {
  warehouse, forest, 'city-street': cityStreet, alamein, 'alamein-v9': alameinV9, 'pine-valley': pineValley, 'old-town': oldTown,
}
export const worldPhoto = (id: TwinWorldId | undefined, night = false) =>
  id && (id === 'alamein-v9' && night ? alameinV9Night : photos[id])

export const readGraphics = (): Graphics => readPref<unknown>('flight.graphics', 'high') === 'low' ? 'low' : 'high'
export const writeGraphics = (value: Graphics) => writePref('flight.graphics', value)

/** Lines in the Unreal picture. More lines are sharper, but the viewer sends fewer pictures a second. */
export type PictureHeight = 1080 | 720
export const readPictureHeight = (): PictureHeight => readPref<unknown>('flight.pictureHeight', 1080) === 720 ? 720 : 1080
export const writePictureHeight = (value: PictureHeight) => writePref('flight.pictureHeight', value)

const firstAutopilot: AutopilotChoice = { on: false, profile: { stack: 'ardupilot', mode: 'SITL', board: '', port: firmware.ardupilot.port } }
const autopilotKey = (projectId: string) => `flight.autopilot.${projectId}`

export function readAutopilot(projectId: string): AutopilotChoice {
  const saved = readPref<Partial<AutopilotChoice> | null>(autopilotKey(projectId), null)
  const profile = saved?.profile
  if (!profile || !Object.hasOwn(firmware, profile.stack) || !['SITL', 'HITL'].includes(profile.mode)
    || typeof profile.port !== 'string' || typeof profile.board !== 'string') return firstAutopilot
  // The propellers have to be checked again for every session.
  return { on: saved.on === true, profile: { ...profile, propellersOff: false } }
}
export const writeAutopilot = (projectId: string, { on, profile }: AutopilotChoice) =>
  writePref(autopilotKey(projectId), { on, profile: { ...profile, propellersOff: false } })

const loadKey = (world: string, graphics: Graphics) => `flight.loadSeconds.${world}.${graphics}`
/** How long this world took to open last time. The loading bar runs at that pace. */
export function expectedLoadS(world: string, graphics: Graphics) {
  const saved = readPref<unknown>(loadKey(world, graphics), null)
  return typeof saved === 'number' && saved > 0 && saved < 600 ? saved : graphics === 'high' ? 25 : 2
}
export const rememberLoad = (world: string, graphics: Graphics, seconds: number) => writePref(loadKey(world, graphics), seconds)

/** The Unreal camera in the worlds that offer both. */
export type CampusView = 'follow' | 'onboard'
/** How Unreal draws the V9 campus. The physics is the same. */
export type CampusLook = { night: boolean; effects: boolean }

/** Where the user flies the autopilot from. */
export const groundStationHint = ({ stack, mode }: Profile) =>
  stack === 'ardupilot' && mode === 'SITL' ? 'Fly it from Mission Planner: choose TCP and connect to 127.0.0.1, port 5760.'
    : stack === 'px4' ? 'Fly it from QGroundControl, which finds PX4 by itself.' : 'Fly it from your ground station.'

type LastSetup = { mode: FlightMode; traffic: TrafficLevel; campusView: CampusView; campusLook: CampusLook }
const lastSetupKey = (projectId: string) => `flight.setup.${projectId}`

/** The choices of the last flight, so the next one is a single click. */
export function readLastSetup(projectId: string, worldId?: TwinWorldId): LastSetup {
  const saved = readPref<Partial<LastSetup> | null>(lastSetupKey(projectId), null)
  return {
    mode: saved?.mode && Object.hasOwn(FLIGHT_MODE_LABELS, saved.mode) ? saved.mode : 'attitudeHold',
    traffic: saved?.traffic && trafficLevels(worldId).includes(saved.traffic) ? saved.traffic : 'off',
    campusView: saved?.campusView === 'onboard' ? 'onboard' : 'follow',
    campusLook: { night: saved?.campusLook?.night === true, effects: saved?.campusLook?.effects !== false },
  }
}
export const writeLastSetup = (projectId: string, setup: LastSetup) => writePref(lastSetupKey(projectId), setup)
