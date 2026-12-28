import { planAutopilot, type Profile } from '../../../electron/ipc/firmware'
import type { RefObject } from 'react'
import type { AssemblyDocument } from '../../../electron/ipc/contract'
import { withMovers, type SimMover } from '@/domain/movers'
import { hasLocalView, TWIN_WORLDS, type TwinWorldId } from '@/domain/twin-worlds'
import { getApi, unwrap } from '@/services/api'
import type { FrameGeometry } from '@/three/frame-geometry'
import type { AssetBounds } from '../workshop/assembly-ops'
import type { ComponentIndex } from '../workshop/links'
import { damageForFlight } from './EngineFlightSource'
import type { AutopilotSensors } from './AutopilotSetup'
import type { CampusLook, CampusView, PictureHeight } from './flight-choices'
import { cameraMount } from './camera-view'
import type { flightGate, PayloadResult } from './readiness'

type ExternalActionState = {
  projectId: string
  doc: AssemblyDocument
  geo: FrameGeometry
  components: ComponentIndex
  assets: AssetBounds
  payload: PayloadResult
  gate: ReturnType<typeof flightGate>
  worldId?: TwinWorldId
  movers?: SimMover[]
  campusView?: CampusView
  pictureHeight?: PictureHeight
  campusLook?: CampusLook
  aircraftMesh?: string
  autopilotSensors: AutopilotSensors
  exporting: boolean
  ownsSitl: RefObject<boolean>
  ownsLocalUnreal: RefObject<boolean>
  setExportPending: (pending: boolean) => void
  setExportError: (error: string | undefined) => void
  setSitlError: (error: string | undefined) => void
  setManagedSitl: (managed: boolean) => void
  setOpeningLocalUnreal: (opening: boolean) => void
  setLocalUnrealOpen: (open: boolean) => void
  setLocalUnrealError: (error: string | undefined) => void
}

export function flightExternalActions({ projectId, doc, geo, components, assets, payload, gate, worldId, movers, campusView, pictureHeight, campusLook, aircraftMesh, autopilotSensors, exporting,
  ownsSitl, ownsLocalUnreal, setExportPending, setExportError, setSitlError, setManagedSitl,
  setOpeningLocalUnreal, setLocalUnrealOpen, setLocalUnrealError }: ExternalActionState) {
  const world = worldId ? TWIN_WORLDS[worldId] : undefined
  const autopilotModel = () => {
    if (!gate.ok || !payload.ok) return
    const { vehicle, propulsion, aero } = payload.payload
    const { environment, wind, groundEffect, startPositionM, startClearanceM, airDensityKgM3, cutoff } = gate.input
    const damage = damageForFlight(doc, geo, components, assets)
    const mountedCamera = doc.parts.map((part) => cameraMount(doc, geo, part)).find(Boolean)
    return {
      vehicleLoad: { vehicle, propulsion, aero },
      // The V9 and Old Town traffic runs in SITL and exported models too. V8 stays static there.
      flightStart: withMovers({ environment, wind, groundEffect, startPositionM, startClearanceM, airDensityKgM3, cutoff, ...(damage === undefined ? {} : { damage }) },
        worldId === 'alamein-v9' || worldId === 'old-town' ? movers : undefined),
      motorChannels: vehicle.motors.map((_, index) => index + 1),
      sensorProfile: autopilotSensors,
      twinProjectId: projectId,
      ...(worldId && { twinWorldId: worldId }),
      visualization: {
        aircraftMesh,
        camera: mountedCamera ?? { positionM: [doc.frame.motorDiagonal * 0.65, 0, 0.09], quaternion: [0, 0, 0, 1], fovDeg: 60 },
        ...(world && {
          ...(worldId === 'warehouse' && { authoredWarehouse: true }),
          ...((worldId === 'city-street' || worldId === 'forest' || hasLocalView(worldId)) && { authoredWorld: true }),
          ...(hasLocalView(worldId) && { pictureHeight }),
          ...(worldId === 'city-street' && { authoredCity: 'carla-town10' }),
          ...(worldId === 'alamein-v9' && campusLook && { campusNight: campusLook.night, campusEffects: campusLook.effects }),
          groundColor: world.groundColor,
          obstacleColors: Object.fromEntries(world.props.map(({ obstacle, color }) => [obstacle.id, color])),
          markings: world.markings,
        }),
      },
    }
  }
  const exportAutopilotModel = async () => {
    const model = autopilotModel()
    if (!model || exporting) return
    setExportPending(true)
    setExportError(undefined)
    try {
      unwrap(await getApi().viewport.saveAutopilotModel(JSON.stringify(model) + '\n'))
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Could not export the autopilot model.')
    } finally {
      setExportPending(false)
    }
  }
  /** Resolves to true once the link is up. A cancelled start reports nothing. */
  const startSitl = async (profile: Profile) => {
    const model = autopilotModel()
    if (!model) return false
    setSitlError(undefined)
    const plan = planAutopilot(profile, model)
    if (typeof plan === 'string') {
      setSitlError(plan)
      return false
    }
    ownsSitl.current = true
    try {
      unwrap(await getApi().viewport.startSitl(profile, JSON.stringify({ ...model, motorChannels: plan.motorChannels })))
      if (!ownsSitl.current) return false
      setManagedSitl(true)
      return true
    } catch (error) {
      if (ownsSitl.current) setSitlError(error instanceof Error ? error.message : 'Could not start the autopilot.')
      ownsSitl.current = false
      return false
    }
  }
  const openLocalUnreal = async () => {
    const model = autopilotModel()
    if (!model) return
    setLocalUnrealError(undefined)
    setOpeningLocalUnreal(true)
    ownsLocalUnreal.current = true
    try {
      // Match the local flight's simulation-time movers.
      const opened = unwrap(await getApi().viewport.openUnreal(false, JSON.stringify({
        ...model, flightStart: withMovers(model.flightStart, movers), twinWorldId: worldId ?? 'project',
        ...(hasLocalView(worldId) && { visualization: { ...model.visualization, campusView } }),
      })))
      if (opened && !ownsLocalUnreal.current) void getApi().viewport.closeLocalUnreal()
      else setLocalUnrealOpen(opened)
    } catch (error) {
      setLocalUnrealError(error instanceof Error ? error.message : 'Could not open the Unreal viewer.')
    } finally {
      setOpeningLocalUnreal(false)
    }
  }
  return { autopilotModel, exportAutopilotModel, startSitl, openLocalUnreal }
}

/** Short, so a new picture is on screen soon after the viewer saves it. */
export const picturePollMs = 30

export function pollLocalUnreal(onOpen: (open: boolean) => void, onError: (error: string | undefined) => void, onPreview: (preview: string | undefined) => void,
  onUnverified: (unverified: boolean) => void, onFallback: (fallback?: { reason: string; jpeg: boolean }) => void,
  picture?: 'shared' | 'failed') {
  let active = true
  let timer: ReturnType<typeof setTimeout>
  let lastFallback: Parameters<typeof onFallback>[0] | null = null
  const poll = () => {
    void getApi().viewport.localUnrealStatus(picture).then((result) => {
      if (!active) return
      const status = unwrap(result)
      onOpen(status.open)
      onError(status.error)
      onUnverified(status.open && status.world === 'unverified')
      const fallback = status.videoFallback
      if (lastFallback === null || fallback?.reason !== lastFallback?.reason || fallback?.jpeg !== lastFallback?.jpeg) {
        lastFallback = fallback
        onFallback(fallback)
      }
      if (status.preview || !status.open || status.error || (status.world === 'checking' && !status.videoFallback)) onPreview(status.preview)
    }).catch((error) => { if (active) onError(String(error)) }).finally(() => {
      if (active) timer = setTimeout(poll, picturePollMs)
    })
  }
  poll()
  return () => { active = false; clearTimeout(timer) }
}

export function pollSitlUnreal(onUnverified: (unverified: boolean) => void) {
  let active = true
  let timer: ReturnType<typeof setTimeout>
  const poll = async () => {
    try {
      const status = unwrap(await getApi().viewport.sitlStatus())
      if (active) onUnverified(status.unrealOpen && status.world === 'unverified')
    } catch {
      // The SITL view reports status failures itself.
      if (active) onUnverified(false)
    }
    if (active) timer = setTimeout(() => void poll(), 500)
  }
  void poll()
  return () => { active = false; clearTimeout(timer) }
}

export function pollTwinSession(projectId: string, dismissedSession: RefObject<string | undefined>,
  waitForExternalIdle: RefObject<boolean>, onSession: (session: string) => void) {
  let active = true
  let timer: ReturnType<typeof setTimeout>
  const poll = async () => {
    try {
      const packet = unwrap(await getApi().viewport.twinFrame(projectId))
      if (!active) return
      if (!packet) waitForExternalIdle.current = false
      if (!waitForExternalIdle.current && packet && packet.sessionId !== dismissedSession.current) {
        onSession(packet.sessionId)
        return
      }
    } catch {
      // A disconnected external viewer must not interrupt the local simulator.
    }
    if (active) timer = setTimeout(() => void poll(), 500)
  }
  void poll()
  return () => { active = false; clearTimeout(timer) }
}
