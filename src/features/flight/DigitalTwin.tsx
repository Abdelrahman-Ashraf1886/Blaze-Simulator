import { useEffect, useEffectEvent, useState, type ComponentProps, type ReactNode, type Ref } from 'react'
import { LoadingPage } from '@/components/loading'
import { getApi, unwrap } from '@/services/api'
import type { AssemblyDocument, TwinFrame } from '../../../electron/ipc/contract'
import type { FrameGeometry } from '@/three/frame-geometry'
import { TWIN_WORLDS, type TwinWorldId } from '@/domain/twin-worlds'
import type { SimMover } from '@/domain/movers'
import { toFlightFrame } from './EngineFlightSource'
import { FlightViewport } from './FlightViewport'
import { picturePollMs } from './flight-external'
import { Flash, FlightNotices, Notice } from './FlightMenu'
import { UnrealUnverifiedNote } from './FlightAlerts'
import type { FlightFrame, Vec3 } from './frame'
import { useDocumentTitle } from '@/lib/use-document-title'

const labels: Record<TwinFrame['mode'], string> = {
  'px4-sitl': 'PX4 SITL',
  'px4-hitl': 'PX4 HITL',
  'ardupilot-sitl': 'ArduPilot SITL',
  'ardupilot-hitl': 'ArduPilot HITL',
  'custom-sitl': 'Custom firmware SITL',
  'custom-hitl': 'Custom firmware HITL',
}

export function DigitalTwin({ projectId, name, doc, geo, idle, worldId, managedSitl, recordUnreal, lowGraphics, connectHint, movers, region, nextCamera, dataShown, data, unverified, notices, onShown, onConnected }: {
  projectId: string; name: string; doc: AssemblyDocument; geo: FrameGeometry; idle: FlightFrame; worldId?: TwinWorldId; managedSitl: boolean; recordUnreal: boolean
  /** Shows the app's own view instead of opening Unreal. */
  lowGraphics: boolean
  /** Where to fly it from. */
  connectHint?: string
  /** The first pose arrived. */
  onConnected?: () => void
  /** There is a picture to look at, or an error to read. */
  onShown?: () => void
  movers?: SimMover[]
  region: Ref<HTMLDivElement>
  nextCamera: ComponentProps<typeof FlightViewport>['nextCamera']
  dataShown: boolean
  data: (frame: FlightFrame) => ReactNode
  unverified: boolean
  notices: ReactNode
}) {
  useDocumentTitle(`${name} · Flight Simulator`)
  const [view, setView] = useState<{ mode: TwinFrame['mode']; frame: FlightFrame; trail: Vec3[]; worldId?: TwinWorldId }>()
  const [receiving, setReceiving] = useState(false)
  const [error, setError] = useState<string>()
  const [unrealError, setUnrealError] = useState<string>()
  const connected = view !== undefined
  // Firmware that the user starts can join late, and the viewer needs the first pose.
  useEffect(() => {
    if (!managedSitl || !worldId || lowGraphics || !connected) return
    let active = true
    void getApi().viewport.openUnreal(recordUnreal).then(unwrap).catch((cause: unknown) => {
      if (active) setUnrealError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => { active = false }
  }, [managedSitl, recordUnreal, worldId, lowGraphics, connected])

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
    let previewDeadline = Infinity
    const poll = async () => {
      try {
        const status = unwrap(await getApi().viewport.sitlStatus())
        if (status.unrealOpen && previewDeadline === Infinity) previewDeadline = performance.now() + 60_000
        if (active) setSitlStatus(previous => ({
          ...status,
          previewUnavailable: !status.preview && (Boolean(previous.preview) || previous.previewUnavailable || performance.now() >= previewDeadline),
        }))
      } catch {
        if (active) setSitlStatus({ running: false, unrealOpen: false, error: 'Could not get SITL status.' })
      }
      if (active) timer = setTimeout(() => void poll(), picturePollMs)
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [managedSitl])

  const activeWorld = view ? view.worldId : worldId
  const wantsUnreal = managedSitl && !lowGraphics && worldId !== undefined && !unrealError && !sitlStatus.viewerError && !sitlStatus.previewUnavailable
  const shown = !sitlStatus.running || (connected && (!wantsUnreal || Boolean(sitlStatus.preview)))
  const reportConnected = useEffectEvent(() => onConnected?.())
  const reportShown = useEffectEvent(() => onShown?.())
  useEffect(() => { if (connected) reportConnected() }, [connected])
  useEffect(() => { if (shown) reportShown() }, [shown])
  const stopped = managedSitl && !sitlStatus.running
  return <div ref={region} tabIndex={0} aria-label="Flight view" className="relative h-full overflow-hidden outline-none [--flight-data:min(40%,400px)]"
    data-testid="digital-twin" data-world={activeWorld ?? 'project'}>
    {wantsUnreal && sitlStatus.running
      ? sitlStatus.preview
        ? <img className="h-full w-full object-cover" src={sitlStatus.preview} alt="Unreal SITL view" />
        : <LoadingPage>Loading Unreal world…</LoadingPage>
      : <FlightViewport frame={view?.frame ?? idle} doc={doc} geo={geo} projectId={projectId} running={receiving} twinTrail={dataShown ? view?.trail ?? [] : []} worldId={activeWorld}
        clean={!dataShown} nextCamera={nextCamera} movers={activeWorld === 'alamein-v9' || activeWorld === 'old-town' ? movers : undefined} />}
    <FlightNotices dataShown={dataShown}>
      {connected && <Flash seconds={12}>Controlled by your ground station. {connectHint}{'\n'}F: flight data · Esc: menu</Flash>}
      {notices}
      {(unrealError || sitlStatus.viewerError) && <Flash seconds={12} tone="warn">Showing low graphics. {unrealError ?? sitlStatus.viewerError}</Flash>}
      {managedSitl && !lowGraphics && sitlStatus.running && sitlStatus.previewUnavailable && !sitlStatus.viewerError && !unrealError &&
        <Flash tone="warn">The Unreal picture paused. Showing low graphics.</Flash>}
      {error && <Notice tone="fault">{error}</Notice>}
      {stopped && <Notice tone="fault">{sitlStatus.error ?? 'The autopilot stopped.'}{'\n'}Esc: menu</Notice>}
      {!stopped && connected && !receiving && <Notice tone="warn">No new data from the autopilot. The last position is shown.</Notice>}
      {!managedSitl && !view && !error && <Notice>Start the bridge with this project’s exported autopilot model. Use your ground station to start the mission.</Notice>}
    </FlightNotices>
    {dataShown && <aside aria-label="Flight data" className="absolute inset-y-0 right-0 z-10 w-(--flight-data) overflow-y-auto border-l border-line bg-panel/75 text-label" data-testid="flight-data">
      <header className="space-y-1 px-3 py-3">
        <h1 className="text-title font-semibold">{name} · Flight Simulator</h1>
        <p>{activeWorld ? TWIN_WORLDS[activeWorld].name : 'Project environment'}</p>
        <p role="status">
          {receiving && view ? `${labels[view.mode]} · ${view.frame.timeS.toFixed(1)} s`
            : view ? 'Simulator link idle · Last received pose' : 'Waiting for this project’s simulator'}
        </p>
        {managedSitl && sitlStatus.running && connectHint && <p className="text-fg-muted">{connectHint}</p>}
        {unverified && <UnrealUnverifiedNote />}
      </header>
      {view && data(view.frame)}
    </aside>}
  </div>
}
