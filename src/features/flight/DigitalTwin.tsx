import { useEffect, useState } from 'react'
import { LoadingPage } from '@/components/loading'
import { Button } from '@/components/ui/button'
import { getApi, unwrap } from '@/services/api'
import type { AssemblyDocument, TwinFrame } from '../../../electron/ipc/contract'
import type { FrameGeometry } from '@/three/frame-geometry'
import { TWIN_WORLDS, type TwinWorldId } from '@/domain/twin-worlds'
import type { SimMover } from '@/domain/movers'
import { toFlightFrame } from './EngineFlightSource'
import { FlightViewport } from './FlightViewport'
import { FlightFullScreenButton } from './FlightToolbar'
import type { useFlightFullScreen } from './use-flight-full-screen'
import type { FlightFrame, Vec3 } from './frame'
import { useDocumentTitle } from '@/lib/use-document-title'

const labels: Record<TwinFrame['mode'], string> = {
  'px4-sitl': 'PX4 SITL',
  'px4-hitl': 'PX4 HITL',
  'ardupilot-sitl': 'ArduPilot SITL',
  'ardupilot-hitl': 'ArduPilot HITL',
}

export function DigitalTwin({ screen, projectId, name, doc, geo, idle, worldId, managedSitl, recordUnreal, campusModel, movers, onBack }: {
  screen: ReturnType<typeof useFlightFullScreen>
  projectId: string; name: string; doc: AssemblyDocument; geo: FrameGeometry; idle: FlightFrame; worldId?: TwinWorldId; managedSitl: boolean; recordUnreal: boolean
  /** Shows the app's own 3D campus instead of opening Unreal. */
  campusModel: boolean; movers?: SimMover[]; onBack: () => void | Promise<void>
}) {
  useDocumentTitle(`${name} · Flight Simulator`)
  const [view, setView] = useState<{ mode: TwinFrame['mode']; frame: FlightFrame; trail: Vec3[]; worldId?: TwinWorldId }>()
  const [receiving, setReceiving] = useState(false)
  const [error, setError] = useState<string>()
  const [unrealError, setUnrealError] = useState<string>()
  useEffect(() => {
    if (!managedSitl || !worldId || campusModel) return
    let active = true
    void getApi().viewport.openUnreal(recordUnreal).then(unwrap).catch((cause: unknown) => {
      if (active) setUnrealError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => { active = false }
  }, [managedSitl, recordUnreal, worldId, campusModel])

  useEffect(() => {
    const api = getApi()
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let session = ''
    let lastStep = -1
    let trail: Vec3[] = []
    const poll = async () => {
      try {
        const packet = unwrap(await api.viewport.twinFrame(projectId))
        if (!active) return
        setError(undefined)
        setReceiving(packet !== null)
        if (packet && (packet.sessionId !== session || packet.diagnostic.state.steps !== lastStep)) {
          if (packet.sessionId !== session) trail = []
          session = packet.sessionId
          lastStep = packet.diagnostic.state.steps
          const frame = toFlightFrame(packet.diagnostic, null, [])
          const previous = trail.at(-1)
          if (!previous || Math.hypot(...frame.positionM.map((axis, i) => axis - previous[i]!)) >= 0.1) {
            trail = [...trail.slice(-399), frame.positionM]
          }
          setView({ mode: packet.mode, frame, trail, worldId: packet.worldId })
        }
      } catch (cause) {
        if (!active) return
        setReceiving(false)
        setError(cause instanceof Error ? cause.message : 'Could not read the digital twin.')
      }
      if (active) timer = setTimeout(() => void poll(), 33)
    }
    void poll()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [projectId])

  const [sitlStatus, setSitlStatus] = useState<{ running: boolean; error?: string; unrealOpen: boolean; viewerError?: string; preview?: string; previewUnavailable?: boolean }>({
    running: true, unrealOpen: false,
  })
  useEffect(() => {
    if (!managedSitl) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const previewDeadline = performance.now() + 20_000
    const poll = async () => {
      try {
        const status = unwrap(await getApi().viewport.sitlStatus())
        if (active) setSitlStatus(previous => ({
          ...status,
          previewUnavailable: !status.preview && (Boolean(previous.preview) || previous.previewUnavailable || performance.now() >= previewDeadline),
        }))
      } catch {
        if (active) setSitlStatus({ running: false, unrealOpen: false, error: 'Could not get SITL status.' })
      }
      if (active) timer = setTimeout(() => void poll(), 70)
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [managedSitl])

  const activeWorld = view ? view.worldId : worldId
  return <div className="flex h-full min-h-0 flex-col" data-testid="digital-twin" data-world={activeWorld ?? 'project'}>
    <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-line px-3 py-2 text-[12.5px]">
      <h1 className="font-semibold">{name} · Flight Simulator</h1>
      <span>{activeWorld ? TWIN_WORLDS[activeWorld].name : 'Project environment'}</span>
      <span role="status">
        {receiving && view ? `${labels[view.mode]} · ${view.frame.timeS.toFixed(1)} s`
          : view ? 'Simulator link idle · Last received pose' : 'Waiting for this project’s simulator'}
      </span>
      <Button className="ml-auto" size="sm" onClick={onBack}>{managedSitl ? 'Stop SITL' : 'Back to flight setup'}</Button>
      <FlightFullScreenButton screen={screen} />
    </header>
    {(unrealError || sitlStatus.viewerError) && <p role="alert" className="px-3 py-2 text-fault">{unrealError ?? sitlStatus.viewerError}</p>}
    {error && <p role="alert" className="px-3 py-2 text-fault">{error}</p>}
    {managedSitl && sitlStatus.running && <p className="px-3 py-2 text-[12.5px] text-fg-muted">In Mission Planner, select TCP and connect to 127.0.0.1 on port 5760.</p>}
    {managedSitl && !sitlStatus.running && <p role="alert" className="whitespace-pre-wrap px-3 py-2 text-fault">{sitlStatus.error ?? 'SITL stopped.'}</p>}
    {!managedSitl && !view && !error && <p className="px-3 py-2 text-[12.5px] text-fg-muted">Start the bridge with this project’s exported autopilot model. Use your ground station to start the mission.</p>}
    {managedSitl && !campusModel && sitlStatus.running && sitlStatus.previewUnavailable && !sitlStatus.viewerError && !unrealError &&
      <p role="status" className="px-3 py-2 text-[12.5px] text-fg-muted">Unreal preview paused. Showing live SITL telemetry.</p>}
    <div className="min-h-0 flex-1">
      {managedSitl && !campusModel && activeWorld && sitlStatus.running && !unrealError && !sitlStatus.viewerError && (sitlStatus.preview || !sitlStatus.previewUnavailable)
        ? sitlStatus.preview
          ? <img className="h-full w-full object-contain" src={sitlStatus.preview} alt="Unreal SITL view" />
          : <LoadingPage>Loading Unreal world…</LoadingPage>
        : <FlightViewport frame={view?.frame ?? idle} doc={doc} geo={geo} projectId={projectId} running={receiving} twinTrail={view?.trail ?? []} worldId={activeWorld}
          movers={activeWorld === 'alamein-v9' || activeWorld === 'old-town' ? movers : undefined} />}
    </div>
  </div>
}
