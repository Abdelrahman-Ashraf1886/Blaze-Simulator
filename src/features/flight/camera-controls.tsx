import { useFrame } from '@react-three/fiber'
import * as Popover from '@radix-ui/react-popover'
import { useRef } from 'react'
import { Link } from 'react-router'
import { PerspectiveCamera } from 'three'
import { NumberField } from '@/components/number-field'
import { Button, proseLink } from '@/components/ui/button'
import { helpTipContent } from '@/components/ui/help-tip'
import { Select } from '@/components/ui/select'
import type { AssemblyPart } from '../../../electron/ipc/contract'
import { useAssembly } from '../workshop/assembly-store'
import { useWorkshopView } from '../workshop/view-store'
import {
  CAMERA_MODES, cameraSettingValid, isExterior, viewCameraPose,
  type CameraDrag, type CameraMode, type CameraSettings, type CameraViewState,
} from './camera-view'
import { toThreeCameraQuaternion, type CameraPose } from './cameras'
import type { FlightFrame } from './frame'

export function CameraRig({ frame, mode, running, follow, exterior, drag, mount, overview }: {
  frame: FlightFrame
  mode: CameraMode
  running: boolean
  follow: CameraSettings
  exterior: CameraSettings
  drag: CameraDrag
  mount?: CameraPose
  overview?: CameraSettings
}) {
  const view = useRef<CameraViewState>({})
  useFrame(({ camera }, deltaS) => {
    const pose = viewCameraPose(view.current, frame, mode, running, deltaS, follow, exterior, drag, mount, overview)
    camera.position.set(...pose.positionM)
    camera.quaternion.copy(toThreeCameraQuaternion(pose.quaternion))
    if (camera instanceof PerspectiveCamera && camera.fov !== pose.fovDeg) {
      camera.fov = pose.fovDeg
      camera.updateProjectionMatrix()
    }
  })
  return null
}

const numericFields = [
  ['distanceM', 'Distance', 'm'],
  ['heightM', 'Height offset', 'm'],
  ['fovDeg', 'Vertical FOV', '°'],
] as const

function selectPartAfterWorkshopLoads(projectId: string, partId: string) {
  // WorkshopPage.tsx:226–235 reloads the assembly and clears selection on entry.
  const unsubscribe = useAssembly.subscribe((next, previous) => {
    if (next.loading || !previous.loading) return
    unsubscribe()
    if (window.location.hash === `#/workshop/${projectId}` && next.projectId === projectId
      && next.doc?.parts.some((entry) => entry.id === partId)) {
      useWorkshopView.getState().selectPart(partId)
    }
  })
}

export function FlightCameraControls({ mode, setMode, parts, part, choosePart, projectId, mount, settings, update }: {
  mode: CameraMode
  setMode: (mode: CameraMode) => void
  parts: AssemblyPart[]
  part?: AssemblyPart
  choosePart: (id: string) => void
  projectId: string
  mount?: CameraPose
  settings: CameraSettings
  update: (mode: 'Chase' | 'Orbit' | 'Fixed', key: keyof CameraSettings, value: number) => void
}) {
  const content = useRef<HTMLDivElement>(null)
  return (
    <>
      <Select className="pointer-events-auto max-w-full" aria-label="Camera view" value={mode}
        onChange={(event) => {
          const next = CAMERA_MODES.find((entry) => entry === event.currentTarget.value)
          if (next) setMode(next)
        }}>
        {CAMERA_MODES.map((entry) => (
          <option key={entry} value={entry} disabled={entry === 'FPV' && !mount}>
            {entry === 'FPV' && !mount ? 'FPV (unavailable)' : entry}
          </option>
        ))}
      </Select>
      {isExterior(mode) && (
        <Popover.Root>
          <Popover.Trigger asChild><Button size="sm" className="pointer-events-auto">Camera settings</Button></Popover.Trigger>
          <Popover.Portal>
            <Popover.Content ref={content} aria-label="Camera settings" align="end" sideOffset={5} collisionPadding={8}
              className={helpTipContent()}
              onPointerDownOutside={() => {
                // Radix dismisses before the pointer's default action can blur the field.
                const focused = document.activeElement
                if (focused instanceof HTMLInputElement && content.current?.contains(focused)) focused.blur()
              }}>
              {numericFields.map(([key, label, unit]) => (
                <NumberField key={`${mode}:${key}:${settings[key]}`} id={`flight-camera-${key}`}
                  label={label} unit={unit} initial={String(settings[key])}
                  parse={(text) => {
                    const value = Number(text.trim().replace(',', '.'))
                    return text.trim() && cameraSettingValid(key, value)
                      ? { ok: true, value }
                      : { ok: false, message: key === 'fovDeg' ? 'Enter an angle between 0° and 180° (exclusive)' : 'Enter a distance within the viewing range' }
                  }}
                  onCommit={(value) => update(mode, key, value)} />
              ))}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
      {parts.length > 0 && (
        <label className="pointer-events-auto flex max-w-full items-center gap-1.5 rounded-sm bg-panel px-1.5">
          <span className="shrink-0">FPV camera part</span>
          <Select aria-label="FPV camera part" value={part?.id ?? ''}
            onChange={(event) => choosePart(event.currentTarget.value)}>
            <option value="">Choose a part</option>
            {parts.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </Select>
        </label>
      )}
      {!mount && <div className="order-last flex basis-full justify-end">
        <div className="min-w-0 rounded-sm bg-panel px-1.5 py-0.5 [overflow-wrap:anywhere]">
          {part ? (
            <Link className={`${proseLink} pointer-events-auto`} to={`/workshop/${projectId}`}
              onClick={(event) => {
                if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.button === 0) {
                  selectPartAfterWorkshopLoads(projectId, part.id)
                }
              }}>Set vertical FOV on {part.name}</Link>
          ) : parts.length > 0 ? (
            <span>Choose a camera part to use FPV.</span>
          ) : (
            <Link className={`${proseLink} pointer-events-auto`} to={`/workshop/${projectId}`}>Add a camera part for FPV</Link>
          )}
        </div>
      </div>}
    </>
  )
}
