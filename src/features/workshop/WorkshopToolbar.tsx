import * as Popover from '@radix-ui/react-popover'
import {
  Cable, Camera, Crosshair, Expand, Grid3x3, Magnet, Maximize, Maximize2, Minimize2, Move3d,
  PanelLeft, PanelRight, Redo2, Rotate3d, Ruler, Scaling, Undo2, type LucideIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { FRAME_SPECS, type Project } from '../../../electron/ipc/contract'
import { FrameGlyph } from '@/components/frame-glyph'
import { Segmented, SegmentButton, ToolbarGroup, ToolButton } from '@/components/ui/toolbar'
import { cn } from '@/lib/utils'
import { VIEW_LABELS, type ViewPreset } from '@/three/views'
import { useAssembly } from './assembly-store'
import { SNAP_MM, useWorkshopView } from './view-store'
import { useDocumentTitle } from '@/lib/use-document-title'

export const PRESETS: ViewPreset[] = ['top', 'front', 'right', 'iso']

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

type Action = { label: string; icon: LucideIcon; onClick: () => void; pressed?: boolean; disabled?: boolean }

function ToolbarAction({ icon: Icon, ...action }: Action) {
  return <ToolButton {...action}><Icon aria-hidden="true" /></ToolButton>
}

function MoreAction({ icon: Icon, label, onClick, pressed }: Action) {
  return (
    <Popover.Close asChild>
      <button type="button" aria-pressed={pressed} onClick={onClick}
        className={cn('flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-hover', pressed && 'text-fg')}>
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {label}
      </button>
    </Popover.Close>
  )
}

export function WorkshopToolbar({ project, leftOpen, rightOpen, toggleLeft, toggleRight, saveImage }: {
  project: Project
  leftOpen: boolean
  rightOpen: boolean
  toggleLeft: () => void
  toggleRight: () => void
  saveImage: () => void
}) {
  useDocumentTitle(`${project.name} · Drone Workshop`)
  const view = useWorkshopView()
  const undo = useAssembly((s) => s.past.at(-1)?.label)
  const redo = useAssembly((s) => s.future[0]?.label)
  const [fullScreen, setFullScreen] = useState(() => !!document.fullscreenElement)
  useEffect(() => {
    const sync = () => setFullScreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])

  const resize: Action = {
    label: 'Resize selected part (R): parts not linked to a library component', icon: Scaling,
    pressed: view.gizmo === 'scale', onClick: () => view.setGizmo('scale'),
  }
  const snap: Action = {
    label: `Snap to ${SNAP_MM} mm and 15° (S)`, icon: Magnet,
    pressed: view.snap, onClick: () => view.setSnap(!view.snap),
  }
  const image: Action = { label: 'Save image of the view (PNG)', icon: Camera, onClick: saveImage }
  const grid: Action = { label: 'Grid (G)', icon: Grid3x3, pressed: view.showGrid, onClick: () => view.setShowGrid(!view.showGrid) }
  const fullscreen: Action = {
    label: fullScreen ? 'Exit full screen' : 'Enter full screen', icon: fullScreen ? Minimize2 : Maximize2,
    pressed: fullScreen,
    onClick: () => {
      const request = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
      void request.catch((error: unknown) => console.warn('[workshop] full screen request failed', error))
    },
  }

  const views = (
    <>
      <Segmented label="Projection">
        {(['perspective', 'orthographic'] as const).map((p) => (
          <SegmentButton key={p} pressed={view.projection === p} onClick={() => view.setProjection(p)}
            title={`${p === 'perspective' ? 'Perspective' : 'Orthographic'} projection (P toggles)`}>
            {p === 'perspective' ? 'Persp' : 'Ortho'}
          </SegmentButton>
        ))}
      </Segmented>
      <Segmented label="View">
        {PRESETS.map((p, i) => (
          <SegmentButton key={p} pressed={view.preset === p} onClick={() => view.viewFrom(p)} title={`${VIEW_LABELS[p]} view (${i + 1})`}>
            {VIEW_LABELS[p]}
          </SegmentButton>
        ))}
      </Segmented>
    </>
  )

  return (
    <div data-testid="workshop-toolbar" className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-bg px-2">
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <FrameGlyph type={project.frameType} className="size-4 shrink-0 text-fg-subtle" />
        <h1 className="truncate text-body font-semibold" title={project.name}>{project.name}</h1>
        <span className="hidden shrink-0 text-label text-fg-subtle @min-[960px]:inline">{FRAME_SPECS[project.frameType].name}</span>
      </div>
      <div role="group" aria-label="Workshop tools" className="flex shrink-0 items-center">
        <ToolbarGroup role="group" aria-label="History" className="gap-0">
          <ToolbarAction label={undo ? `Undo ${lowerFirst(undo)} (Ctrl+Z)` : 'Nothing to undo'} icon={Undo2}
            disabled={!undo} onClick={() => useAssembly.getState().undo()} />
          <ToolbarAction label={redo ? `Redo ${lowerFirst(redo)} (Ctrl+Y)` : 'Nothing to redo'} icon={Redo2}
            disabled={!redo} onClick={() => useAssembly.getState().redo()} />
        </ToolbarGroup>
        <ToolbarGroup role="group" aria-label="Transform" className="gap-0 pl-1">
          <ToolbarAction label="Move selected part (W)" icon={Move3d} pressed={view.gizmo === 'translate'} onClick={() => view.setGizmo('translate')} />
          <ToolbarAction label="Rotate selected part (E)" icon={Rotate3d} pressed={view.gizmo === 'rotate'} onClick={() => view.setGizmo('rotate')} />
          <div className="hidden @min-[760px]:flex">
            <ToolbarAction {...resize} />
            <ToolbarAction {...snap} />
          </div>
        </ToolbarGroup>
        <ToolbarGroup role="group" aria-label="View" className="gap-0 pl-1">
          <div className="mr-1 hidden gap-1 @min-[760px]:flex">{views}</div>
          <ToolbarAction label={view.exploded ? 'Exploded view on: display only, gizmo off (X)' : 'Exploded view (X)'}
            icon={Expand} pressed={view.exploded} onClick={() => view.setExploded(!view.exploded)} />
          <ToolbarAction label="Centre of mass marker (C)" icon={Crosshair} pressed={view.showCom} onClick={() => view.setShowCom(!view.showCom)} />
          <ToolbarAction label="Wires" icon={Cable} pressed={view.showWires} onClick={() => view.setShowWires(!view.showWires)} />
          <ToolbarAction label={view.selection?.kind === 'part' ? 'Fit selected part (F)' : 'Fit view (F)'} icon={Maximize} onClick={view.fit} />
          <div className="hidden @min-[960px]:flex"><ToolbarAction {...fullscreen} /></div>
        </ToolbarGroup>
        <ToolbarGroup role="group" aria-label="Output" className="gap-0 pl-1">
          <ToolbarAction label={view.measuring ? 'Measuring: click two points; Esc clears (M)' : 'Measure distance (M)'}
            icon={Ruler} pressed={view.measuring} onClick={() => view.setMeasuring(!view.measuring)} />
          <div className="hidden @min-[760px]:flex">
            <ToolbarAction {...image} />
            <ToolbarAction {...grid} />
          </div>
          <ToolbarAction label={leftOpen ? 'Hide project panel' : 'Show project panel'} icon={PanelLeft} pressed={leftOpen} onClick={toggleLeft} />
          <ToolbarAction label={rightOpen ? 'Hide view panel' : 'Show view panel'} icon={PanelRight} pressed={rightOpen} onClick={toggleRight} />
        </ToolbarGroup>
        <div className="ml-1 border-l border-line pl-1 @min-[960px]:hidden">
          <Popover.Root>
            <Popover.Trigger type="button" className="h-7 rounded-sm px-2 text-label text-fg-muted hover:bg-hover hover:text-fg">More</Popover.Trigger>
            <Popover.Content aria-label="More workshop tools" sideOffset={5} align="end" collisionPadding={8}
              className="z-50 max-h-[var(--radix-popover-content-available-height)] max-w-[min(300px,var(--radix-popover-content-available-width))] overflow-y-auto rounded-sm border border-line bg-raised p-2 text-label text-fg-muted motion-safe:animate-pop-in">
              <div className="mb-1 flex flex-wrap gap-1 @min-[760px]:hidden">{views}</div>
              <div className="@min-[760px]:hidden">
                <MoreAction {...resize} />
                <MoreAction {...snap} />
                <MoreAction {...image} />
                <MoreAction {...grid} />
              </div>
              <MoreAction {...fullscreen} />
            </Popover.Content>
          </Popover.Root>
        </div>
      </div>
    </div>
  )
}
