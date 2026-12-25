import type { ComponentProps, KeyboardEventHandler, ReactNode, Ref } from 'react'
import type { AssemblyDocument } from '../../../electron/ipc/contract'
import { Loading } from '@/components/loading'
import { HelpTip } from '@/components/ui/help-tip'
import type { FrameGeometry } from '@/three/frame-geometry'
import { keyboardOnlyHint } from './FlightControls'
import { FlightModeStatus } from './FlightModeStatus'
import { FlightViewport, propellerBlurHint } from './FlightViewport'
import type { FlightFrame, FlightMode } from './frame'
import { mapPx4Sticks, mapSticks } from './sticks'
import { useDocumentTitle } from '@/lib/use-document-title'

type FlightViewProps = Pick<ComponentProps<typeof FlightViewport>, 'projectId' | 'worldId' | 'movers'> & {
  doc: AssemblyDocument
  geo: FrameGeometry
  projectName: string
  frame: FlightFrame
  idle: FlightFrame
  running: boolean
  device: boolean
  mode: FlightMode
  pressed: ReadonlySet<string>
  heldHeading: number
  unrealOpen: boolean
  unrealPreview?: string
  region: Ref<HTMLDivElement>
  onViewFocus?: (focused: boolean) => void
  onBlur: () => void
  onKeyDown: KeyboardEventHandler<HTMLDivElement>
  onKeyUp: KeyboardEventHandler<HTMLDivElement>
}

function StickPreview({ mode, pressed, heldHeading }: Pick<FlightViewProps, 'mode' | 'pressed' | 'heldHeading'>) {
  const setpoint = mapSticks(pressed, heldHeading)
  const sticks = mapPx4Sticks(pressed)
  return <div className="pointer-events-none absolute bottom-3 left-3 right-24">
    <p className="num w-fit rounded-sm bg-chrome/90 px-1.5 py-0.5 text-caption text-fg">
      {mode === 'attitudeHold'
        ? <>Stick preview: vz {setpoint.verticalVelocityMps.toFixed(1)} m/s · yaw {setpoint.yawRateRadps.toFixed(3)} rad/s · attitude x/y/z/w {setpoint.attitude.map((n) => n.toFixed(3)).join(' / ')}</>
        : <>Stick preview: forward {sticks.forward} · right {sticks.right} · yaw right {sticks.yawRight} · throttle {sticks.throttle}</>}
    </p>
  </div>
}

export function FlightView({ doc, geo, projectId, projectName, worldId, movers, frame, idle, running, device, mode, pressed, heldHeading,
  unrealOpen, unrealPreview, region, onViewFocus, onBlur, onKeyDown, onKeyUp }: FlightViewProps) {
  useDocumentTitle(`${projectName} · Flight Simulator`)
  const status = <FlightModeStatus frame={frame} />
  const title = <h1 className="break-words text-title font-semibold">{projectName} · Flight Simulator</h1>
  const help = (cameraHelp?: ReactNode) => <HelpTip topic="Flight controls" className="pointer-events-auto bg-chrome/90">
    <div className="max-h-[65vh] space-y-2 overflow-y-auto">
      <p>Live engine: this build&apos;s mass, motors, battery and drag, flown by the PX4-style controller. The start and contacts use the project’s ground surface and obstacles.</p>
      <p>Esc leaves full screen even when a popover is open.</p>
      {!device && <p>Focus the view while running. W / S: throttle up / down. A / D: yaw left / right. ↑ / ↓: forward / back. ← / →: left / right. Release to centre. Focus loss clears keys.</p>}
      {mode === 'attitudeHold' ? <>
        <p>Limits: ±2 m/s climb, ±90 deg/s yaw, 30° combined tilt. Centred throttle targets zero vertical speed. Attitude hold uses fixed MPC_THR_HOVER.</p>
        <p>{keyboardOnlyHint}</p>
      </> : <p>PX4 parameters set the stick response and limits.</p>}
      <p>Z-up · +X forward · +Y left · body → world quaternion · The run ends at your battery cut-off.</p>
      {!unrealOpen && <>
        <p>Amber sphere: CoM.</p>
        {cameraHelp}
        <p>{propellerBlurHint}</p>
      </>}
    </div>
  </HelpTip>
  const sticks = running && !device && <StickPreview mode={mode} pressed={pressed} heldHeading={heldHeading} />
  return <div ref={region} tabIndex={0} aria-label={device ? 'Flight view' : 'Keyboard sticks: W S vertical, A D yaw, arrow keys pitch and roll'}
    className="relative min-h-0 min-w-0 flex-1 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
    onFocus={(event) => onViewFocus?.(event.currentTarget === event.target)}
    onBlur={() => { onViewFocus?.(false); onBlur() }} onKeyDown={onKeyDown} onKeyUp={onKeyUp}>
    {unrealOpen ? <>
      {unrealPreview && <img className="absolute inset-0 h-full w-full object-contain" src={unrealPreview} alt="Unreal flight view" />}
      <div className="relative flex items-start justify-between gap-2 p-3">
        <div>
          {title}
          {worldId === 'alamein' && unrealPreview && <p className="w-fit rounded-sm bg-chrome/90 px-1.5 py-0.5 text-caption text-fg">Alamein · Unreal Engine</p>}
          {!unrealPreview && <Loading className="text-title text-fg-muted">Loading Unreal world…</Loading>}
          {status}
        </div>
        {help()}
      </div>
      {sticks}
    </> : <FlightViewport doc={doc} geo={geo} projectId={projectId} worldId={worldId} movers={movers}
      frame={!running && frame.timeS === 0 ? idle : frame} running={running} liveOverlay={{ title, status, help, sticks }} />}
  </div>
}
