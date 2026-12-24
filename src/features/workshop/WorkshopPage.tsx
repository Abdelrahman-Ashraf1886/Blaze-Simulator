import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import {
  Group,
  Panel,
  Separator,
  useDefaultLayout,
  type LayoutStorage,
  type PanelImperativeHandle,
} from 'react-resizable-panels'
import { FRAME_SPECS, PART_KINDS, type AssemblyDocument, type AssemblyPart, type PartKind, type Project } from '../../../electron/ipc/contract'
import { FrameGlyph } from '@/components/frame-glyph'
import { PageHeader } from '@/components/page-header'
import { EmptyState, Readout, Readouts, Section } from '@/components/section'
import { Table, Td, Th } from '@/components/table'
import { Segmented, SegmentButton } from '@/components/ui/toolbar'
import { HelpTip } from '@/components/ui/help-tip'
import { cn, formatTimestamp } from '@/lib/utils'
import { registerTestHook } from '@/lib/test-hooks'
import { readSingleKeyShortcuts } from '@/lib/prefs'
import { useProjects } from '@/stores/projects'
import { buildFrame, type FrameGeometry } from '@/three/frame-geometry'
import { VIEW_LABELS } from '@/three/views'
import { focusWhenPresent, readWorkshopTarget } from '../flight/field-links'
import { CreateProjectDialog } from '../projects/CreateProjectDialog'
import { openAssembly, useAssembly } from './assembly-store'
import { SaveIndicator } from './save-indicator'
import { useAssets } from './asset-store'
import { captureViewport } from './capture'
import { MeasureCapture, MeasureLabel, MeasureLine, measureStatus } from './Measure'
import { getApi, unwrap } from '@/services/api'
import { DimensionLabels, MountMarkers } from './InspectionOverlay'
import { assemblyBounds, assemblyStatus, explodedDoc, partBounds } from './inspection'
import { FrameEditor } from './FrameEditor'
import { FrameModel, MountLabels } from './FrameModel'
import { MotorInspector, MotorList } from './MotorPanels'
import {
  AssemblyTree,
  PART_DRAG_TYPE,
  PartInspector,
  PartLibrary,
  addLibraryPart,
  deleteSelected,
  useComponentIndex,
} from './PartPanels'
import { effectiveMass, effectiveShape, resolveLinks } from './links'
import { useComponents } from '@/stores/components'
import { CostPanel } from './CostPanel'
import { ComDropLine, ComMarker, MassPanel } from './MassPanel'
import { CollisionShapes, CollisionStatus } from './CollisionView'
import { InterferencePanel } from './InterferencePanel'
import { addPlaced } from './place-actions'
import { EnvironmentPanel } from './EnvironmentPanel'
import { ChecksPanel, ChecksStatus } from './ChecksPanel'
import { PropulsionSections } from './PropulsionPanel'
import { PartsModel } from './PartsModel'
import { duplicatePart, seatPropsOnMotors, subtreeIds, updatePart } from './assembly-ops'
import { SNAP_MM } from './view-store'
import { useWorkshopView } from './view-store'
import { Viewport } from './Viewport'

import { PRESETS, WorkshopToolbar } from './WorkshopToolbar'
import { WiresModel } from './WiresModel'
import { SectionFieldLinks } from './SectionFieldLinks'

/** localStorage wrapper that never throws; the layout simply is not remembered. */
const layoutStorage: LayoutStorage = {
  getItem: (key) => {
    try {
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  },
  setItem: (key, value) => {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      /* not remembered */
    }
  },
}

export default function WorkshopPage() {
  const { projectId } = useParams()
  const projects = useProjects((s) => s.projects)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    void useProjects
      .getState()
      .load()
      .then(() => setLoaded(true))
  }, [])

  if (!projectId) return <ProjectChooser projects={projects} loaded={loaded} />
  const project = projects.find((p) => p.id === projectId)
  if (!project) {
    return loaded ? (
      <>
        <PageHeader title="Drone Workshop" />
        <div className="px-6 pt-5">
          <EmptyState>
            This project no longer exists.{' '}
            <Link to="/workshop" className="text-accent hover:underline">
              Choose another project
            </Link>
          </EmptyState>
        </div>
      </>
    ) : null
  }
  return <Workshop key={project.id} project={project} />
}

function ProjectChooser({ projects, loaded }: { projects: Project[]; loaded: boolean }) {
  return (
    <>
      <PageHeader title="Drone Workshop" actions={<CreateProjectDialog />} />
      <div className="mx-auto w-full max-w-[1600px] px-6 pb-10 pt-5">
        <Section title="Open a project" count={projects.length} testId="workshop-chooser">
          {projects.length === 0 ? (
            <EmptyState>{loaded ? 'No projects yet. Create one to start building.' : 'Loading…'}</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th className="w-full">Name</Th>
                  <Th className="hidden @min-[440px]:table-cell">Frame</Th>
                  <Th>Modified</Th>
                </tr>
              </thead>
              <tbody>
                {projects.map((p) => (
                  <tr key={p.id} className="hover:bg-hover/50">
                    <Td className="max-w-0">
                      <Link to={`/workshop/${p.id}`} className="flex min-w-0 items-center gap-2.5 hover:text-accent">
                        <FrameGlyph type={p.frameType} className="size-4 shrink-0 text-fg-subtle" />
                        <span className="truncate">{p.name}</span>
                      </Link>
                    </Td>
                    <Td className="hidden text-fg-muted @min-[440px]:table-cell">{FRAME_SPECS[p.frameType].name}</Td>
                    <Td className="num text-fg-muted">{formatTimestamp(p.updatedAt)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Section>
      </div>
    </>
  )
}

function Workshop({ project }: { project: Project }) {
  const { search } = useLocation()
  const navigate = useNavigate()
  const layout = useDefaultLayout({ id: 'workshop-layout', storage: layoutStorage })
  const leftRef = useRef<PanelImperativeHandle | null>(null)
  const rightRef = useRef<PanelImperativeHandle | null>(null)
  const [leftOpen, setLeftOpen] = useState(true)
  const [rightOpen, setRightOpen] = useState(true)
  const view = useWorkshopView()
  const doc = useAssembly((s) => (s.projectId === project.id ? s.doc : null))
  const geo = useMemo(
    () => (doc ? buildFrame(project.frameType, doc.frame, doc.motors) : null),
    [doc, project.frameType],
  )
  const [imageNote, setImageNote] = useState<{ text: string; error: boolean; title?: string } | null>(null)
  const saveImage = async () => {
    try {
      const bytes = await captureViewport()
      const stamp = formatTimestamp(new Date().toISOString()).replace(':', '.')
      const saved = unwrap(await getApi().viewport.savePng({ bytes, name: `${project.name} ${stamp}` }))
      if (saved) setImageNote({ text: `Image saved: ${saved.path.split(/[\\/]/).pop()}`, error: false, title: saved.path })
    } catch (e) {
      setImageNote({ text: `Image not saved: ${(e as Error).message}`, error: true })
    }
  }
  useEffect(() => {
    if (!imageNote) return
    const t = setTimeout(() => setImageNote(null), 6000)
    return () => clearTimeout(t)
  }, [imageNote])
  const assets = useAssets((s) => s.assets)
  const components = useComponentIndex()
  const libraryReady = useComponents((s) => !s.loading && s.components.length > 0)
  // Projects saved before propellers were seated on their motor can have a prop on a bare
  // motor mount, at arm height. Seat it on its motor once (an undoable, saved edit). Waits
  // for the library so the motor's real height is used; a no-op when nothing needs moving.
  useEffect(() => {
    if (!doc || !geo || !libraryReady) return
    const shapeOf = (p: AssemblyPart) => effectiveShape(p, components)
    if (seatPropsOnMotors(doc, geo, assets, shapeOf) !== doc) {
      useAssembly.getState().edit('Seat propellers on their motors', (d) => seatPropsOnMotors(d, geo, assets, shapeOf))
    }
  }, [doc, geo, libraryReady, components, assets])
  // What is drawn: linked parts at their component's stated size, then the exploded
  // layout. Both are display only; `doc` (what is saved) is untouched.
  const display = useMemo(() => {
    if (!doc || !geo) return doc
    const resolved = resolveLinks(doc, components)
    return view.exploded ? explodedDoc(resolved, geo, view.spread) : resolved
  }, [doc, geo, components, view.exploded, view.spread])
  const bounds = useMemo(() => (display && geo ? assemblyBounds(display, geo, assets) : undefined), [display, geo, assets])
  const selectedId = view.selection?.kind === 'part' ? view.selection.id : null
  const focusBounds = useMemo(
    () => (display && geo && selectedId ? partBounds(display, geo, selectedId, assets) : null),
    [display, geo, selectedId, assets],
  )

  // Test hooks (test and development builds only): the workshop stores, for e2e tests.
  useEffect(() => {
    const off = [registerTestHook('workshopView', useWorkshopView), registerTestHook('assembly', useAssembly)]
    return () => off.forEach((f) => f())
  }, [])

  const applyTarget = useEffectEvent(() => {
    const target = readWorkshopTarget(search)
    if (!target) return
    if (target.kind === 'part') view.selectPart(target.id)
    else if (target.kind === 'mount') view.selectMount(target.id)
    else focusWhenPresent(`add-part-${target.id}`)
    const next = new URLSearchParams(search)
    next.delete('select')
    void navigate({ search: next.toString() }, { replace: true })
  })

  // Load this project's assembly; save pending edits when leaving the workshop,
  // and synchronously if the window is closed or reloaded.
  useEffect(() => {
    const cancel = openAssembly(project.id)
    void useAssets
      .getState()
      .load()
      .catch((e: unknown) => console.warn('[assets] list failed', e))
    void useComponents.getState().load()
    useWorkshopView.getState().selectMount(null)
    applyTarget()
    const onUnload = () => useAssembly.getState().flushSync()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      cancel()
      void useAssembly.getState().flush()
    }
  }, [project.id])

  const toggle = (ref: typeof leftRef) => {
    const p = ref.current
    if (!p) return
    if (p.isCollapsed()) p.expand()
    else p.collapse()
  }

  // Viewport shortcuts, ignored while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const t = e.target as HTMLElement
      // Text fields keep their own undo and typing.
      if (e.altKey || t.closest('input:not([type=range]), textarea, select, [contenteditable]')) return
      // A focused slider keeps its arrow keys.
      if (t.matches('input[type=range]') && /^(Arrow|Page|Home|End)/.test(e.key)) return
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase()
        const a = useAssembly.getState()
        // Just after a switch the store still holds the previous project.
        if (a.projectId !== project.id) return
        if (k === 'z' && !e.shiftKey) a.undo()
        else if (k === 'y' || (k === 'z' && e.shiftKey)) a.redo()
        else if (k === 'd' && geo) duplicateSelected(geo)
        else return
        e.preventDefault()
        return
      }
      // A printable key with no modifier is a single-character shortcut, which Settings can turn off.
      if (e.key.length === 1 && !readSingleKeyShortcuts()) return
      const s = useWorkshopView.getState()
      const preset = PRESETS[Number(e.key) - 1]
      if (preset) s.viewFrom(preset)
      else if (e.key === 'f' || e.key === 'F') s.fit()
      else if (e.key === 'p' || e.key === 'P')
        s.setProjection(s.projection === 'perspective' ? 'orthographic' : 'perspective')
      else if (e.key === 'g' || e.key === 'G') s.setShowGrid(!s.showGrid)
      else if (e.key === 'x' || e.key === 'X') s.setExploded(!s.exploded)
      else if (e.key === 'm' || e.key === 'M') s.setMeasuring(!s.measuring)
      else if (e.key === 'c' || e.key === 'C') s.setShowCom(!s.showCom)
      else if (e.key === 'b' || e.key === 'B') s.setShowCollision(!s.showCollision)
      // Esc in measure mode: clear the measurement, then leave the tool.
      else if (e.key === 'Escape' && s.measuring && s.measure.length > 0) s.clearMeasure()
      else if (e.key === 'Escape' && s.measuring) s.setMeasuring(false)
      else if (e.key === 'Escape' && s.selection) s.clearSelection()
      else if (!partKeys(e)) return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [geo, project.id])

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="workshop">
      <WorkshopToolbar
        project={project}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        toggleLeft={() => toggle(leftRef)}
        toggleRight={() => toggle(rightRef)}
        saveImage={() => void saveImage()}
      />

      <Group
        id="workshop-layout"
        orientation="horizontal"
        className="min-h-0 flex-1"
        defaultLayout={layout.defaultLayout}
        onLayoutChanged={layout.onLayoutChanged}
        // Fires for every change, including panels squeezed shut by a narrow window,
        // so the toolbar toggles always reflect the real panel state.
        onLayoutChange={(l) => {
          setLeftOpen((l.project ?? 0) > 0)
          setRightOpen((l.view ?? 0) > 0)
        }}
      >
        <Panel
          id="project"
          panelRef={leftRef}
          defaultSize="240px"
          minSize="200px"
          maxSize="420px"
          collapsible
          collapsedSize="0px"
          className="bg-chrome"
        >
          <ProjectPanel project={project} geo={geo} doc={doc} />
        </Panel>
        <Separator aria-label="Resize project panel" className="relative w-px bg-line outline-none hover:bg-accent/70 focus-visible:bg-accent focus-visible:after:absolute focus-visible:after:inset-y-0 focus-visible:after:-inset-x-[2px] focus-visible:after:bg-accent" />
        <Panel id="viewport" minSize="320px">
          <div
            className="relative h-full w-full"
            data-testid="viewport-drop"
            onDragOver={(e) => {
              if (!doc || !e.dataTransfer.types.includes(PART_DRAG_TYPE)) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
              useWorkshopView.getState().setSnapTarget(markerUnder(e.clientX, e.clientY))
            }}
            onDragLeave={() => useWorkshopView.getState().setSnapTarget(null)}
            onDrop={(e) => {
              const kind = e.dataTransfer.getData(PART_DRAG_TYPE) as PartKind
              const v = useWorkshopView.getState()
              v.setSnapTarget(null)
              v.setLibraryDrag(null)
              if (!doc || !PART_KINDS.includes(kind)) return
              e.preventDefault()
              const mount = markerUnder(e.clientX, e.clientY)
              if (geo) addLibraryPart(kind, mount ? { kind: 'mount', id: mount } : { kind: 'none' }, geo.plates[0]!.position[2], geo)
            }}
          >
            <Viewport
              bounds={bounds}
              focusBounds={focusBounds}
              overlay={
                geo && doc && display ? (
                  <>
                    <MountLabels geo={geo} armWidth={doc.frame.armWidth} />
                    <MountMarkers doc={doc} geo={geo} />
                    <DimensionLabels doc={display} geo={geo} />
                    <MeasureLabel />
                    <ComMarker doc={doc} geo={geo} />
                    <CollisionStatus doc={doc} geo={geo} />
                  </>
                ) : null
              }
            >
              <MeasureCapture>
                {geo && doc && <FrameModel geo={geo} params={doc.frame} />}
                {geo && display && <PartsModel doc={display} geo={geo} editable={!view.exploded && !view.measuring} />}
              </MeasureCapture>
              {/* Workshop image capture sees these meshes. Unreal exports its own frame and parts scene. */}
              {geo && doc && <WiresModel doc={doc} geo={geo} components={components} assets={assets} visible={view.showWires && !view.exploded} />}
              <MeasureLine />
              {geo && doc && <ComDropLine doc={doc} geo={geo} />}
              {geo && doc && <CollisionShapes doc={doc} geo={geo} />}
            </Viewport>
            {view.exploded && (
              <label className="absolute right-2 top-2 flex items-center gap-2 rounded-sm border border-line bg-raised px-2 py-1 text-label text-fg-muted">
                Explode spread
                <input
                  type="range"
                  data-testid="explode-spread"
                  min={0}
                  max={100}
                  value={Math.round(view.spread * 100)}
                  onChange={(e) => view.setSpread(Number(e.target.value) / 100)}
                  className="h-1 w-20 cursor-pointer accent-[var(--color-accent)]"
                />
              </label>
            )}
          </div>
        </Panel>
        <Separator aria-label="Resize view panel" className="relative w-px bg-line outline-none hover:bg-accent/70 focus-visible:bg-accent focus-visible:after:absolute focus-visible:after:inset-y-0 focus-visible:after:-inset-x-[2px] focus-visible:after:bg-accent" />
        <Panel
          id="view"
          panelRef={rightRef}
          defaultSize="260px"
          minSize="200px"
          maxSize="420px"
          collapsible
          collapsedSize="0px"
          className="bg-chrome"
        >
          <SidePanel testId="view-panel">
            {geo && <MotorInspector geo={geo} />}
            {geo && doc && <PartInspector doc={doc} geo={geo} />}
            <ViewPanel />
          </SidePanel>
        </Panel>
      </Group>

      {/* Status strip */}
      <div className="flex h-7 shrink-0 items-center gap-4 overflow-hidden whitespace-nowrap border-t border-line bg-bg px-3 text-label text-fg-muted">
        <span data-testid="view-status">
          {view.projection === 'perspective' ? 'Perspective' : 'Orthographic'} ·{' '}
          {view.preset ? `${VIEW_LABELS[view.preset]} view` : 'Free view'}
        </span>
        <span className="num text-caption">{view.showGrid ? 'Grid 10 mm' : 'Grid off'}</span>
        {view.exploded && <span className="text-warn">Exploded view · display only</span>}
        {view.measuring && (
          <span data-testid="measure-status" className="num text-[#f2c14e]">
            {measureStatus(view.measure)}
          </span>
        )}
        <SaveIndicator />
        {imageNote && (
          <span
            data-testid="image-status"
            title={imageNote.title}
            className={cn('truncate', imageNote.error ? 'text-fault' : 'text-ok')}
          >
            {imageNote.text}
          </span>
        )}
        {doc && geo && <AssemblyStatusStrip doc={doc} geo={geo} />}
        {doc && geo && <ChecksStatus doc={doc} geo={geo} />}
        <span className="ml-auto text-fg-subtle">Z-up · millimetres</span>
      </div>
    </div>
  )
}

/** Part count, then each issue as a button that selects the first part it applies to. */
function AssemblyStatusStrip({ doc, geo }: { doc: AssemblyDocument; geo: FrameGeometry }) {
  const assets = useAssets((s) => s.assets)
  const statusById = useAssets((s) => s.status)
  const failed = useMemo(
    () => new Set(Object.entries(statusById).filter(([, v]) => v.state === 'error').map(([k]) => k)),
    [statusById],
  )
  const components = useComponentIndex()
  const st = useMemo(
    () => assemblyStatus(doc, geo, assets, failed, (p) => effectiveMass(p, components) !== null),
    [doc, geo, assets, failed, components],
  )
  const items: { key: string; ids: string[]; text: string; tone: string }[] = [
    { key: 'unattached', ids: st.unattached, text: `${st.unattached.length} unattached`, tone: 'text-fg-muted' },
    { key: 'no-mass', ids: st.noMass, text: `${st.noMass.length} without mass`, tone: 'text-fg-muted' },
    {
      key: 'model-issues',
      ids: st.modelIssues,
      text: `${st.modelIssues.length} model warning${st.modelIssues.length === 1 ? '' : 's'}`,
      tone: 'text-warn',
    },
  ]
  return (
    <span className="flex min-w-0 items-center gap-3" data-testid="assembly-status">
      <span className="num" data-testid="status-parts">
        {st.parts} part{st.parts === 1 ? '' : 's'}
      </span>
      {items
        .filter((i) => i.ids.length > 0)
        .map((i) => (
          <button
            key={i.key}
            type="button"
            data-testid={`status-${i.key}`}
            title="Select the first one"
            onClick={() => useWorkshopView.getState().selectPart(i.ids[0]!)}
            className={cn('num hover:text-fg hover:underline', i.tone)}
          >
            {i.text}
          </button>
        ))}
    </span>
  )
}

function SidePanel({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <div data-testid={testId} className="h-full min-w-[200px] space-y-2 overflow-y-auto px-4 py-3">
      {children}
    </div>
  )
}

function ProjectPanel({
  project,
  geo,
  doc,
}: {
  project: Project
  geo: FrameGeometry | null
  doc: AssemblyDocument | null
}) {
  const frame = FRAME_SPECS[project.frameType]
  return (
    <div data-testid="project-panel" className="flex h-full min-w-[200px] flex-col">
      {geo && doc && (
        <div data-flight-field-group="add-part" className="max-h-[60%] shrink-0 overflow-y-auto border-b border-line px-4 py-2 [scrollbar-gutter:stable]">
          <Section title="Add part" collapsible persistKey="workshop.add-part"
            summary={<span className="num text-fg-muted">{PART_KINDS.length} types</span>}>
            <PartLibrary doc={doc} geo={geo} frameTop={geo ? geo.plates[0]!.position[2] : doc.frame.armThickness} />
          </Section>
        </div>
      )}
      <div
        data-testid="project-sections"
        className="relative min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-2 [scrollbar-gutter:stable] [&>section>header]:gap-1.5 [&>section>header>h2]:shrink-0 [&>section>header>h2]:basis-auto"
      >
        <Section title="Project" collapsible persistKey="workshop.project" summary={frame.name}>
          <Readouts>
            <Readout label="Name" value={project.name} mono={false} title={project.name} />
            <Readout label="Frame layout" value={frame.name} mono={false} />
            <Readout label="Rotors" value={frame.rotors} />
            <Readout label="Created" value={formatTimestamp(project.createdAt)} />
          </Readouts>
        </Section>
        {geo && doc && (
          <>
            <Section title="Assembly" collapsible persistKey="workshop.assembly"
              summary={<span className="num text-fg-muted">{doc.parts.length} {doc.parts.length === 1 ? 'part' : 'parts'}</span>}>
              <AssemblyTree doc={doc} geo={geo} />
            </Section>
            <ChecksPanel doc={doc} geo={geo} projectName={project.name} />
            <InterferencePanel doc={doc} geo={geo} />
            <MassPanel doc={doc} geo={geo} />
            <CostPanel doc={doc} />
            <EnvironmentPanel doc={doc} geo={geo} />
            <PropulsionSections doc={doc} geo={geo} />
          </>
        )}
        <Section title="Frame" collapsible defaultOpen={false} persistKey="workshop.frame"
          summary={doc && <>
            <span className="num text-fg-muted">{Math.round(doc.frame.motorDiagonal * 1000)} mm diagonal</span>
            <SectionFieldLinks ids={['frame-mass', 'body-cd-x', 'body-cd-y', 'body-cd-z']} />
          </>}
          actions={<HelpTip topic="Frame">New projects start with typical values for a {frame.name}; set them to match your frame.</HelpTip>}>
          <FrameEditor geo={geo} />
        </Section>
        {geo && (
          <Section title="Motors" collapsible defaultOpen={false} persistKey="workshop.motors"
            summary={<span className="num text-fg-muted">{geo.motors.length} mounts</span>}
            actions={<HelpTip topic="Motor mounts">Numbering and default spin follow PX4&apos;s generic {frame.name} airframe.</HelpTip>}>
            <MotorList geo={geo} />
          </Section>
        )}
      </div>
    </div>
  )
}

function ViewPanel() {
  const projection = useWorkshopView((s) => s.projection)
  const detail = useWorkshopView((s) => s.detail)
  const showCom = useWorkshopView((s) => s.showCom)
  const showWires = useWorkshopView((s) => s.showWires)
  const showCollision = useWorkshopView((s) => s.showCollision)
  return (
    <>
      <Section title="View" collapsible persistKey="workshop.inspector.view">
        <div className="flex items-center justify-between gap-3 border-t border-line py-1.5">
          <span className="text-label text-fg-muted" title="Detailed models fill each part's true size; plain shapes show the size alone">
            Parts
          </span>
          <Segmented label="Part display">
            {([true, false] as const).map((d) => (
              <SegmentButton
                key={String(d)}
                pressed={detail === d}
                onClick={() => useWorkshopView.getState().setDetail(d)}
                title={d ? 'Detailed models' : 'Plain shapes (size only)'}
              >
                {d ? 'Detailed' : 'Simple'}
              </SegmentButton>
            ))}
          </Segmented>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-line py-1.5">
          <span className="text-label text-fg-muted">Centre of mass</span>
          <Segmented label="Centre of mass marker">
            {([true, false] as const).map((on) => (
              <SegmentButton
                key={String(on)}
                pressed={showCom === on}
                onClick={() => useWorkshopView.getState().setShowCom(on)}
                title={on ? 'Show the centre-of-mass marker (C)' : 'Hide the centre-of-mass marker (C)'}
              >
                {on ? 'Show' : 'Hide'}
              </SegmentButton>
            ))}
          </Segmented>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-line py-1.5">
          <span className="text-label text-fg-muted">Wires</span>
          <Segmented label="Wires">
            {([true, false] as const).map((on) => (
              <SegmentButton key={String(on)} pressed={showWires === on} onClick={() => useWorkshopView.getState().setShowWires(on)} title={on ? 'Show wires' : 'Hide wires'}>
                {on ? 'Show' : 'Hide'}
              </SegmentButton>
            ))}
          </Segmented>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-line py-1.5">
          <span className="text-label text-fg-muted" title="The shapes the interference check and the simulation use">
            Collision shapes
          </span>
          <Segmented label="Collision shapes">
            {([true, false] as const).map((on) => (
              <SegmentButton
                key={String(on)}
                pressed={showCollision === on}
                onClick={() => useWorkshopView.getState().setShowCollision(on)}
                title={on ? 'Draw every collision shape (B)' : 'Hide the collision shapes (B); overlaps stay highlighted'}
              >
                {on ? 'Show' : 'Hide'}
              </SegmentButton>
            ))}
          </Segmented>
        </div>
        <Readouts>
          <Readout label="Projection" value={projection === 'perspective' ? 'Perspective' : 'Orthographic'} mono={false} />
          <Readout
            label="Vertical field of view"
            value={projection === 'perspective' ? '35' : '—'}
            unit={projection === 'perspective' ? '°' : undefined}
          />
          <Readout label="Grid cell" value="10" unit="mm" />
          <Readout label="Major grid line" value="100" unit="mm" />
        </Readouts>
      </Section>
      <Section title="Axes" collapsible persistKey="workshop.inspector.axes">
        <Readouts>
          <Readout label="X · forward" value={<AxisSwatch color="#e0605a" />} mono={false} />
          <Readout label="Y · left" value={<AxisSwatch color="#6fc27a" />} mono={false} />
          <Readout label="Z · up" value={<AxisSwatch color="#5aa7e0" />} mono={false} />
        </Readouts>
      </Section>
      <Section title="Controls" collapsible persistKey="workshop.inspector.controls">
        <dl className="border-t border-line text-label">
          {[
            ['Orbit', 'Left drag'],
            ['Pan', 'Right drag'],
            ['Zoom', 'Wheel'],
            ['Views', '1 – 4'],
            ['Fit', 'F'],
            ['Projection', 'P'],
            ['Grid', 'G'],
            ['Exploded view', 'X'],
            ['Measure', 'M'],
            ['Centre of mass', 'C'],
            ['Collision shapes', 'B'],
          ].map(([action, key]) => (
            <div key={action} className="flex justify-between border-b border-line/60 py-1.5">
              <dt className="text-fg-muted">{action}</dt>
              <dd className="num text-fg">{key}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </>
  )
}

function AxisSwatch({ color }: { color: string }) {
  return <span className="inline-block h-0.5 w-5 rounded-full align-middle" style={{ background: color }} />
}

/** Part shortcuts: W/E/R gizmo mode, S snap, Del delete, arrows/PgUp/PgDn nudge. Returns true if handled. */
function partKeys(e: KeyboardEvent): boolean {
  const v = useWorkshopView.getState()
  const a = useAssembly.getState()
  const k = e.key
  if (k === 'w' || k === 'W') return v.setGizmo('translate'), true
  if (k === 'e' || k === 'E') return v.setGizmo('rotate'), true
  if (k === 'r' || k === 'R') return v.setGizmo('scale'), true
  if (k === 's' || k === 'S') return v.setSnap(!v.snap), true
  const sel = v.selection
  if (sel?.kind !== 'part' || !a.doc) return false
  const part = a.doc.parts.find((p) => p.id === sel.id)
  if (!part) return false
  if (k === 'Delete' || k === 'Backspace') {
    deleteSelected(part, subtreeIds(a.doc, part.id).size - 1)
    return true
  }
  // Nudge in the frame of whatever the part is attached to: arrows move in X (forward) / Y (left).
  const step = (v.snap ? SNAP_MM : 1) / 1000
  const deltas: Record<string, [number, number, number]> = {
    ArrowUp: [step, 0, 0],
    ArrowDown: [-step, 0, 0],
    ArrowLeft: [0, step, 0],
    ArrowRight: [0, -step, 0],
    PageUp: [0, 0, step],
    PageDown: [0, 0, -step],
  }
  const d = deltas[k]
  if (!d) return false
  const position = part.position.map((x, i) => Math.round((x + d[i]!) * 1e7) / 1e7) as [number, number, number]
  a.edit(`Nudge ${part.name}`, (doc) => updatePart(doc, part.id, { position }))
  return true
}

function duplicateSelected(geo: FrameGeometry) {
  const v = useWorkshopView.getState()
  const a = useAssembly.getState()
  const sel = v.selection
  const part = sel?.kind === 'part' ? a.doc?.parts.find((p) => p.id === sel.id) : undefined
  if (!part) return
  addPlaced(`Duplicate ${part.name}`, geo, (d) => {
    const r = duplicatePart(d, part.id)
    return { doc: r.doc, roots: r.rootId ? [r.rootId] : [] }
  })
}

/** The mount marker nearest a screen point, within 28 px (markers show while a library part is dragged). */
function markerUnder(x: number, y: number): string | null {
  let best: string | null = null
  let bestDistance = 28
  for (const el of document.querySelectorAll<HTMLElement>('[data-testid^="mount-marker-"]')) {
    const r = el.getBoundingClientRect()
    const d = Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y)
    if (d < bestDistance) {
      bestDistance = d
      best = el.dataset.testid!.slice('mount-marker-'.length)
    }
  }
  return best
}
