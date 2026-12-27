import * as Popover from '@radix-ui/react-popover'
import {
  Cable, Camera, Crosshair, Expand, Grid3x3, Magnet, Maximize, Maximize2, Minimize2, Move3d,
  PanelLeft, PanelRight, Redo2, Rotate3d, Ruler, Scaling, Undo2, Wind, type LucideIcon,
} from 'lucide-react'
import { FRAME_SPECS, type Project } from '../../../electron/ipc/contract'
import { FrameGlyph } from '@/components/frame-glyph'
import { Segmented, SegmentButton, ToolbarGroup, ToolButton } from '@/components/ui/toolbar'
import { cn } from '@/lib/utils'
import { VIEW_LABELS, type ViewPreset } from '@/three/views'
import { useAssembly } from './assembly-store'
import { SNAP_MM, useWorkshopView } from './view-store'
import { useDragNotes } from './drag-notes-store'
import { useDocumentTitle } from '@/lib/use-document-title'
import { useFullScreen } from '@/lib/use-full-screen'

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
        className={cn('flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-hover', pressed && 'bg-selected text-accent hover:bg-selected')}>
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {label}
      </button>
    </Popover.Close>
  )
}

function ViewSegments({ className }: { className?: string }) {
  const view = useWorkshopView()
  return (
    <>
      <Segmented label="Projection" className={className}>
        {(['perspective', 'orthographic'] as const).map((p) => (
          <SegmentButton key={p} pressed={view.projection === p} onClick={() => view.setProjection(p)}
            title={`${p === 'perspective' ? 'Perspective' : 'Orthographic'} projection (P toggles)`}>
            {p === 'perspective' ? 'Persp' : 'Ortho'}
          </SegmentButton>
        ))}
      </Segmented>
      <Segmented label="View" className={className}>
        {PRESETS.map((p, i) => (
          <SegmentButton key={p} pressed={view.preset === p} onClick={() => view.viewFrom(p)} title={`${VIEW_LABELS[p]} view (${i + 1})`}>
            {VIEW_LABELS[p]}
          </SegmentButton>
        ))}
      </Segmented>
    </>
  )
}

function useViewActions(): Action[] {
  const view = useWorkshopView()
  const dragNotes = useDragNotes((s) => s.enabled)
  return [
    { label: view.selection?.kind === 'part' ? 'Fit selected part (F)' : 'Fit view (F)', icon: Maximize, onClick: view.fit },
    { label: 'Grid (G)', icon: Grid3x3, pressed: view.showGrid, onClick: () => view.setShowGrid(!view.showGrid) },
    { label: 'Centre of mass marker (C)', icon: Crosshair, pressed: view.showCom, onClick: () => view.setShowCom(!view.showCom) },
    { label: 'Wires', icon: Cable, pressed: view.showWires, onClick: () => view.setShowWires(!view.showWires) },
    {
      label: dragNotes ? 'Drag notes from the ML model: on (D)' : 'Drag notes from the ML model (D)',
      icon: Wind, pressed: dragNotes, onClick: () => useDragNotes.getState().setEnabled(!dragNotes),
    },
    {
      label: view.exploded ? 'Exploded view on: display only, gizmo off (X)' : 'Exploded view (X)',
      icon: Expand, pressed: view.exploded, onClick: () => view.setExploded(!view.exploded),
    },
  ]
}

/** Below this viewport width the view controls do not fit in one row and move to More. */
export const CLUSTER_MIN_PX = 540

/** View controls over the top-left of the 3D view. The wrapper lets clicks through to the canvas. */
export function ViewCluster({ compact }: { compact: boolean }) {
  const exploded = useWorkshopView((s) => s.exploded)
  const spread = useWorkshopView((s) => s.spread)
  const setSpread = useWorkshopView((s) => s.setSpread)
  const actions = useViewActions()
  if (compact && !exploded) return null
  return (
    <div role="group" aria-label="Viewport tools" className="@container pointer-events-none absolute inset-x-2 top-2 flex items-center gap-1.5">
      {!compact && <ViewSegments className="pointer-events-auto shrink-0" />}
      {(!compact || exploded) && (
        <div className="pointer-events-auto flex shrink-0 items-center rounded-sm border border-line bg-panel">
          {!compact && actions.map((a) => <ToolbarAction key={a.icon.displayName} {...a} />)}
          {exploded && (
            <label className="relative flex h-7 items-center gap-2 px-2 text-label text-fg-muted" title="Explode spread">
              <span className={compact ? undefined : 'sr-only @min-[700px]:not-sr-only'}>Explode spread</span>
              <input
                type="range"
                data-testid="explode-spread"
                min={0}
                max={100}
                value={Math.round(spread * 100)}
                onChange={(e) => setSpread(Number(e.target.value) / 100)}
                className="h-1 w-20 cursor-pointer accent-[var(--color-accent)]"
              />
            </label>
          )}
        </div>
      )}
    </div>
  )
}

export function WorkshopToolbar({ project, leftOpen, rightOpen, toggleLeft, toggleRight, saveImage, compactView }: {
  project: Project
  leftOpen: boolean
  rightOpen: boolean
  toggleLeft: () => void
  toggleRight: () => void
  saveImage: () => void
  /** The viewport is too narrow for its view controls, so More holds them. */
  compactView: boolean
}) {
  useDocumentTitle(`${project.name} · Drone Workshop`)
  const view = useWorkshopView()
  const undo = useAssembly((s) => s.past.at(-1)?.label)
  const redo = useAssembly((s) => s.future[0]?.label)
  const { fullScreen, toggle } = useFullScreen()
  const viewActions = useViewActions()

  const resize: Action = {
    label: 'Resize selected part (R): parts not linked to a library component', icon: Scaling,
    pressed: view.gizmo === 'scale', onClick: () => view.setGizmo('scale'),
  }
  const snap: Action = {
    label: `Snap to ${SNAP_MM} mm and 15° (S)`, icon: Magnet,
    pressed: view.snap, onClick: () => view.setSnap(!view.snap),
  }
  const image: Action = { label: 'Save image of the view (PNG)', icon: Camera, onClick: saveImage }
  const fullscreen: Action = {
    label: fullScreen ? 'Exit full screen' : 'Enter full screen', icon: fullScreen ? Minimize2 : Maximize2,
    pressed: fullScreen,
    onClick: () => void toggle().catch((error: unknown) => console.warn('[workshop] full screen request failed', error)),
  }

  return (
    <div data-testid="workshop-toolbar" className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-panel px-2">
      <div className="mr-2 flex min-w-0 items-center gap-2 overflow-hidden">
        <FrameGlyph type={project.frameType} className="size-4 shrink-0 text-fg-subtle" />
        <h1 className="truncate text-body font-semibold" title={project.name}>{project.name}</h1>
        <span className="hidden shrink-0 text-label text-fg-subtle @min-[960px]:inline">{FRAME_SPECS[project.frameType].name}</span>
      </div>
      <div role="group" aria-label="Workshop tools" className="flex flex-1 shrink-0 items-center">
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
          <ToolbarAction label={view.measuring ? 'Measuring: click two points; Esc clears (M)' : 'Measure distance (M)'}
            icon={Ruler} pressed={view.measuring} onClick={() => view.setMeasuring(!view.measuring)} />
        </ToolbarGroup>
        <ToolbarGroup role="group" aria-label="Output" className="ml-auto gap-0 border-l-0 pl-1">
          <div className="hidden @min-[760px]:flex"><ToolbarAction {...image} /></div>
          <div className="hidden @min-[960px]:flex"><ToolbarAction {...fullscreen} /></div>
          <ToolbarAction label={leftOpen ? 'Hide project panel' : 'Show project panel'} icon={PanelLeft} pressed={leftOpen} onClick={toggleLeft} />
          <ToolbarAction label={rightOpen ? 'Hide view panel' : 'Show view panel'} icon={PanelRight} pressed={rightOpen} onClick={toggleRight} />
        </ToolbarGroup>
        <div className={cn('ml-1 border-l border-line pl-1', !compactView && '@min-[960px]:hidden')}>
          <Popover.Root>
            <Popover.Trigger type="button" className="h-7 rounded-sm px-2 text-label text-fg-muted hover:bg-hover hover:text-fg">More</Popover.Trigger>
            <Popover.Content aria-label="More workshop tools" sideOffset={5} align="end" collisionPadding={8}
              className="z-50 max-h-[var(--radix-popover-content-available-height)] max-w-[min(300px,var(--radix-popover-content-available-width))] overflow-y-auto rounded-sm border border-line bg-raised p-2 text-label text-fg-muted motion-safe:animate-pop-in">
              {compactView && (
                <>
                  <div className="mb-1 flex flex-wrap gap-1"><ViewSegments /></div>
                  {viewActions.map((a) => <MoreAction key={a.icon.displayName} {...a} />)}
                </>
              )}
              <div className="@min-[760px]:hidden">
                <MoreAction {...resize} />
                <MoreAction {...snap} />
                <MoreAction {...image} />
              </div>
              <div className="@min-[960px]:hidden"><MoreAction {...fullscreen} /></div>
            </Popover.Content>
          </Popover.Root>
        </div>
      </div>
    </div>
  )
}
