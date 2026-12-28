import '@xyflow/react/dist/style.css'
import {
  Background,
  ConnectionMode,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import { Box, Cable, Calculator, Redo2, Trash2, Undo2, Wand2 } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { CATEGORY_LABELS } from '../../../electron/ipc/component-fields'
import { WIRE_COLORS, type AssemblyDocument, type PinEnd, type Project, type Wire, type WireColor } from '../../../electron/ipc/contract'
import { Loading } from '@/components/loading'
import { PageHeader } from '@/components/page-header'
import { EmptyState, Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog'
import { fieldClass } from '@/components/ui/field'
import { Select } from '@/components/ui/select'
import { ToolbarGroup } from '@/components/ui/toolbar'
import { cn } from '@/lib/utils'
import { useComponents } from '@/stores/components'
import { useProjects } from '@/stores/projects'
import { buildFrame } from '@/three/frame-geometry'
import type { Finding } from '@/domain/checks'
import { PORT_KIND_LABELS, canConnect, portsOf, type Port, type WiringPart } from '@/domain/wiring'
import { openAssembly, useAssembly } from '../workshop/assembly-store'
import { SEVERITY } from '../workshop/ChecksPanel'
import { useAssets } from '../workshop/asset-store'
import { allFindings } from '../workshop/findings'
import { useWorkshopView } from '../workshop/view-store'
import { useComponentIndex } from '../workshop/component-index'
import { SaveIndicator } from '../workshop/save-indicator'
import { wireRoutes } from '../workshop/wire-routes'
import { wiringParts } from '../workshop/wiring-input'
import { CalculationsPanel } from './CalculationsPanel'
import { BoardPanel } from './BoardPanel'
import { KIND_COLOR, wireColor } from './wire-colors'
import { addWire, applyAutoWire, movePort, placeNode, placeOnBench, removeWire, updateWire } from './wiring-ops'
import { Segmented, SegmentButton } from '@/components/ui/toolbar'
import { benchLayout } from './bench-layout'
import { useLibraryContacts } from './use-library-contacts'
import { BoardDetails, BoardShelf, EmptyBench, JoinContacts, joinContacts, PinWireInspector, PinWireList } from './BenchPanel'
import { SketchEditor } from './SketchEditor'
import { WiringBench, type BenchSelection } from './WiringBench'
import { readWiringView, writeWiringView } from '@/lib/prefs'
import { useDocumentTitle } from '@/lib/use-document-title'

const edit = (label: string, recipe: (d: AssemblyDocument) => AssemblyDocument) => useAssembly.getState().edit(label, recipe)

export default function ElectricalPage() {
  const { projectId } = useParams()
  const projects = useProjects((s) => s.projects)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    void useProjects
      .getState()
      .load()
      .then(() => setLoaded(true))
  }, [])
  if (!projectId) {
    return (
      <>
        <PageHeader title="Electrical Designer" />
        <div className="mx-auto w-full max-w-[1600px] px-6 pb-10 pt-5">
          <Section title="Open a project" count={projects.length} testId="electrical-chooser">
            {projects.length === 0 ? (
              <EmptyState>{loaded ? 'No projects yet. Create one on the Dashboard.' : <Loading />}</EmptyState>
            ) : (
              <ul className="border-t border-line pt-1">
                {projects.map((p) => (
                  <li key={p.id}>
                    <Link to={`/electrical/${p.id}`} className="block py-2 text-body hover:text-accent">
                      {p.name}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </>
    )
  }
  const project = projects.find((p) => p.id === projectId)
  if (!project) return <>
    <PageHeader title="Electrical Designer" />
    <div className="px-6 pt-5"><EmptyState>{loaded ? 'This project no longer exists.' : <Loading />}</EmptyState></div>
  </>
  return <Designer key={project.id} project={project} />
}

type Selection = BenchSelection

function Designer({ project }: { project: Project }) {
  useDocumentTitle(`${project.name} · Electrical Designer`)
  const doc = useAssembly((s) => (s.projectId === project.id ? s.doc : null))
  const loadingBuild = useAssembly((s) => s.loading)
  const undoLabel = useAssembly((s) => s.past.at(-1)?.label)
  const redoLabel = useAssembly((s) => s.future[0]?.label)
  const undoTitle = undoLabel ? `Undo ${undoLabel.toLowerCase()} (Ctrl+Z)` : 'Nothing to undo'
  const redoTitle = redoLabel ? `Redo ${redoLabel.toLowerCase()} (Ctrl+Y)` : 'Nothing to redo'
  const components = useComponentIndex()
  const assets = useAssets((s) => s.assets)
  const tolerance = useWorkshopView((s) => s.balanceTolerance)
  const [selection, setSelection] = useState<Selection>(null)
  const [notes, setNotes] = useState<string[]>([])
  const [confirmAuto, setConfirmAuto] = useState(false)
  const [showCalc, setShowCalc] = useState(false)
  const [view, setView] = useState(readWiringView)
  const [start, setStart] = useState<PinEnd | null>(null)
  const [joinNote, setJoinNote] = useState<string | null>(null)
  const [sketchOf, setSketchOf] = useState<string | null>(null)

  useEffect(() => {
    const cancel = openAssembly(project.id)
    void useComponents.getState().load()
    void useAssets.getState().load().catch((e: unknown) => console.warn('[assets] list failed', e))
    const onUnload = () => useAssembly.getState().flushSync()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      cancel()
      void useAssembly.getState().flush()
    }
  }, [project.id])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable]')) return
      if (!(e.ctrlKey || e.metaKey)) return
      // Just after a switch the store still holds the previous project.
      if (useAssembly.getState().projectId !== project.id) return
      const k = e.key.toLowerCase()
      if (k === 'z' && !e.shiftKey) useAssembly.getState().undo()
      else if (k === 'y' || (k === 'z' && e.shiftKey)) useAssembly.getState().redo()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [project.id])

  const geo = useMemo(() => (doc ? buildFrame(project.frameType, doc.frame, doc.motors) : null), [doc, project.frameType])
  const findings = useMemo(() => doc && geo
    ? allFindings(doc, geo, components, tolerance, assets).filter((f) => f.severity !== 'cannot-check' || f.rule === 'power-module-current')
    : [], [doc, geo, components, tolerance, assets])
  const powerNotice = findings.find((f) => f.rule === 'power-module-current')
  const parts = useMemo(() => (doc && geo ? wiringParts(doc, geo, components) : []), [doc, geo, components])
  const index = useMemo(() => portIndex(parts), [parts])
  const wires = doc?.wires ?? NO_WIRES
  const libraryContacts = useLibraryContacts(doc?.parts)
  const layout = useMemo(() => (doc && geo ? benchLayout(doc, parts, geo, components, assets, libraryContacts) : null), [doc, geo, parts, components, assets, libraryContacts])
  const bench = layout?.parts.map((p) => p.bench) ?? []
  const selectedPart = selection?.kind === 'part' ? layout?.index.part(selection.id) : undefined
  const sketchBoard = doc?.boards?.find((b) => b.id === sketchOf)
  const connect = (from: PinEnd, to: PinEnd) => {
    if (!doc || !layout) return false
    const { done, message } = joinContacts(layout.index, doc, from, to)
    setJoinNote(message)
    setStart(null)
    return done
  }
  const pickPin = (end: PinEnd) => {
    setJoinNote(null)
    if (!start) setStart(end)
    else if (start.partId === end.partId && start.pin === end.pin) setStart(null)
    else connect(start, end)
  }
  const show = (next: '3d' | '2d') => {
    setView(next)
    writeWiringView(next)
    setStart(null)
  }
  useEffect(() => {
    if (!start) return
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setStart(null)
    }
    window.addEventListener('keydown', cancel, true)
    return () => window.removeEventListener('keydown', cancel, true)
  }, [start])
  // Routing is the slow part, so the calculations show first with the entered lengths and update once routed.
  const [routedLengths, setRoutedLengths] = useState<ReadonlyMap<string, number>>()
  useEffect(() => {
    if (!doc || !geo || !showCalc) return
    const timer = setTimeout(() => setRoutedLengths(new Map([...wireRoutes(doc, geo, components, assets)].map(([id, route]) => [id, route.lengthMm]))), 0)
    return () => clearTimeout(timer)
  }, [doc, geo, components, assets, showCalc])
  // Stable callbacks, so the memoised drawer and checks list do not re-render on a selection.
  const selectWire = useCallback((id: string) => setSelection({ kind: 'wire', id }), [])
  const selectPart = useCallback((id: string) => setSelection({ kind: 'part', id }), [])

  const autoWire = () => {
    let result: string[] = []
    edit('Auto-wire', (d) => {
      const r = applyAutoWire(d, parts)
      result = r.notes
      return r.doc
    })
    setNotes(result)
    setSelection(null)
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="electrical">
      <header className="relative flex h-11 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <ToolbarGroup className="min-w-0 flex-1 shrink">
          <Cable className="size-4 shrink-0 text-fg-subtle" />
          <h1 className="min-w-0 truncate text-body font-semibold" title={project.name}>{project.name}</h1>
          <span className="sr-only shrink-0 text-label text-fg-subtle @min-[560px]:not-sr-only">Electrical Designer</span>
          <Button size="sm" variant="ghost" asChild>
            <Link title="Workshop" to={`/workshop/${project.id}`}>
              <Box /> <span className="sr-only @min-[460px]:not-sr-only">Workshop</span>
            </Link>
          </Button>
        </ToolbarGroup>
        <ToolbarGroup className="gap-0">
          <Button size="sm" variant="ghost" className="w-7 px-0"
            aria-label={undoTitle} title={undoTitle}
            disabled={!undoLabel} onClick={() => useAssembly.getState().undo()}>
            <Undo2 />
          </Button>
          <Button size="sm" variant="ghost" className="w-7 px-0"
            aria-label={redoTitle} title={redoTitle}
            disabled={!redoLabel} onClick={() => useAssembly.getState().redo()}>
            <Redo2 />
          </Button>
        </ToolbarGroup>
        <ToolbarGroup>
          <Segmented label="Wiring view">
            <SegmentButton pressed={view === '3d'} onClick={() => show('3d')}>3D</SegmentButton>
            <SegmentButton pressed={view === '2d'} onClick={() => show('2d')}>2D</SegmentButton>
          </Segmented>
          {doc && geo && <BoardPanel projectId={project.id} doc={doc} geo={geo} parts={parts} />}
          <Button size="sm" variant="ghost" title="Calculations" data-testid="toggle-calculations" aria-pressed={showCalc} onClick={() => setShowCalc((v) => !v)}>
            <Calculator /> <span className="sr-only @min-[460px]:not-sr-only">Calculations</span>
          </Button>
          <Button size="sm" variant="primary" title="Auto-wire" data-testid="auto-wire" onClick={() => (wires.length > 0 ? setConfirmAuto(true) : autoWire())} disabled={!doc}>
            <Wand2 /> <span className="sr-only @min-[460px]:not-sr-only">Auto-wire</span>
          </Button>
        </ToolbarGroup>
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {powerNotice && <p role="status" data-testid="power-module-notice" className="shrink-0 border-b border-line bg-panel px-4 py-2 text-label text-warn">{powerNotice.message}</p>}
          <div className="relative min-h-[200px] flex-1" data-testid="schematic">
            {loadingBuild && <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center text-body text-fg-muted"><Loading className="rounded-sm bg-chrome/90 px-2 py-1">Loading build…</Loading></div>}
            {view === '3d' && doc && geo && layout && <WiringBench doc={doc} geo={geo} components={components} layout={layout} selection={selection} start={start}
              onSelect={(next) => { setSelection(next); setJoinNote(null) }} onPin={pickPin} onCancel={() => setStart(null)}
              onMove={(id, x, y) => edit(`Move ${layout.index.part(id)?.name ?? 'part'} on the bench`, (d) => placeOnBench(d, id, x, y))} />}
            {view === '3d' && layout?.parts.length === 0 && <EmptyBench />}
            {view === '3d' && joinNote && <p role="alert" data-testid="join-note" className="absolute inset-x-3 top-3 w-fit max-w-[70ch] rounded-sm bg-chrome px-3 py-2 text-label text-warn">{joinNote}</p>}
            {view === '2d' && doc && geo && <Schematic doc={doc} parts={parts} index={index} selection={selection} onSelect={setSelection} />}
            {view === '2d' && doc && parts.every((p) => index.ports(p.id).length === 0) && (
              <p className="pointer-events-none absolute inset-x-0 top-6 text-center text-label text-fg-subtle">
                No electrical parts yet. Add a battery, ESCs, motors and a flight controller in the workshop.
              </p>
            )}
          </div>
          {doc && layout && sketchBoard && (
            <div className="h-[50%] min-h-[240px] shrink-0 border-t border-line bg-panel">
              <SketchEditor key={sketchBoard.id} board={sketchBoard} index={layout.index} wires={doc.pinWires ?? []} onClose={() => setSketchOf(null)} />
            </div>
          )}
          {doc && showCalc && !sketchBoard && (
            <div className="h-[45%] min-h-[220px] shrink-0 border-t border-line bg-panel">
              <CalculationsPanel parts={parts} wires={wires} routedLengths={showCalc ? routedLengths : undefined} onSelectWire={selectWire} onSelectPart={selectPart} />
            </div>
          )}
        </div>
        <aside className="relative w-[300px] shrink-0 space-y-6 overflow-y-auto border-l border-line bg-panel px-4 py-3" data-testid="electrical-panel">
          {notes.length > 0 && (
            <Section title="Auto-wire notes">
              <ul className="border-t border-line pt-1 text-label text-fg-muted" data-testid="autowire-notes">
                {notes.map((n) => (
                  <li key={n} className="py-1">
                    {n}
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {doc && selection?.kind === 'wire' && (
            <WireInspector key={selection.id} wire={wires.find((w) => w.id === selection.id)} index={index} onDone={() => setSelection(null)} />
          )}
          {doc && layout && selection?.kind === 'pin-wire' && <PinWireInspector wire={doc.pinWires?.find((w) => w.id === selection.id)} index={layout.index} onDone={() => setSelection(null)} />}
          {layout && view === '3d' && selectedPart && <BoardDetails part={selectedPart} index={layout.index} onSketch={() => { setSketchOf(selectedPart.id); setJoinNote(null) }} onDone={() => { setSelection(null); setSketchOf(null) }} />}
          {doc && selection?.kind === 'part' && index.part(selection.id) && <PartPorts part={index.part(selection.id)} wires={wires} index={index} onSelectWire={selectWire} />}
          {doc && geo && <Diagnostics findings={findings} onSelect={selectPart} />}
          {doc && layout && view === '3d' ? <>
            <BoardShelf onAdded={selectPart} />
            <JoinContacts doc={doc} index={layout.index} parts={bench} start={start} onJoin={connect} />
          </> : doc && <AddWire parts={parts} index={index} />}
          <Section title="Wires" count={wires.length}>
            <WireList wires={wires} index={index} selected={selection?.kind === 'wire' ? selection.id : null} onSelect={selectWire} />
          </Section>
          {doc && layout && <PinWireList wires={doc.pinWires ?? []} index={layout.index} selected={selection?.kind === 'pin-wire' ? selection.id : null} onSelect={setSelection} />}
        </aside>
      </div>

      <div className="relative flex h-7 shrink-0 items-center gap-4 border-t border-line bg-panel px-3 text-label text-fg-muted">
        <span className="num">
          {wires.length} wire{wires.length === 1 ? '' : 's'}{doc?.pinWires?.length ? `, ${doc.pinWires.length} single` : ''}
        </span>
        <SaveIndicator />
      </div>

      {confirmAuto && (
        <Dialog open onOpenChange={(o) => !o && setConfirmAuto(false)}>
          <DialogContent title="Replace the wiring?" description={`Auto-wire replaces all ${wires.length} wires with the reference harness. You can undo it.`}>
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button variant="ghost">Cancel</Button>
              </DialogClose>
              <Button
                variant="primary"
                onClick={() => {
                  setConfirmAuto(false)
                  autoWire()
                }}
              >
                Replace wiring
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}

// ---- Schematic canvas ------------------------------------------------------------------------------------

type PartNodeData = { part: WiringPart; ports: Port[]; used: ReadonlySet<string> }

/** Default column per role, when the user has not placed the box. */
const ROLE_COLUMN: Record<string, number> = {
  battery: 0,
  peripheral: 0,
  'power-module': 1,
  'flight-controller': 1,
  esc: 2,
  motor: 3,
}
const COLUMN_X = [0, 260, 540, 840] as const
const COLUMN_GAP = [260, 280, 300] as const
const FIT_VIEW_OPTIONS = { maxZoom: 1.2 }

/** Drops empty columns while keeping each present column's clearance gap; disabled once any box is hand-placed. */
function columnXFor(parts: readonly WiringPart[], compact: boolean): readonly number[] {
  if (!compact) return COLUMN_X
  const present = new Set(parts.map((p) => ROLE_COLUMN[p.component?.category ?? p.kind] ?? 0))
  const xs = [0, 0, 0, 0]
  let x = 0
  for (let col = 0; col < COLUMN_X.length; col++) {
    if (!present.has(col)) continue
    xs[col] = x
    x += COLUMN_GAP[col] ?? 0
  }
  return xs
}

function defaultPosition(p: WiringPart, index: Record<string, number>, columnX: readonly number[]): { x: number; y: number } {
  const role = p.component?.category ?? p.kind
  const i = (index[role] = (index[role] ?? -1) + 1)
  const x = columnX[ROLE_COLUMN[role] ?? 0] ?? 0
  if (role === 'flight-controller') return { x, y: 260 + i * 420 }
  if (role === 'peripheral') return { x, y: 300 + i * 120 }
  return { x, y: i * (role === 'esc' ? 230 : 110) }
}

const NO_WIRES: Wire[] = []

/**
 * Parts and their ports by id, built once per parts list. The schematic, the wire
 * list and the inspectors look ports up here instead of rebuilding them per wire.
 */
interface PortIndex {
  part: (id: string) => WiringPart | undefined
  ports: (id: string) => Port[]
  port: (end: { partId: string; port: string }) => Port | undefined
  label: (end: { partId: string; port: string }) => string
}

function portIndex(parts: readonly WiringPart[]): PortIndex {
  const byId = new Map(parts.map((p) => [p.id, p]))
  const ports = new Map(parts.map((p) => [p.id, portsOf(p)]))
  const port = (e: { partId: string; port: string }) => ports.get(e.partId)?.find((x) => x.id === e.port)
  return {
    part: (id) => byId.get(id),
    ports: (id) => ports.get(id) ?? [],
    port,
    label: (e) => `${byId.get(e.partId)?.name ?? 'removed part'} · ${port(e)?.label ?? e.port}`,
  }
}

/** Replaces only the items whose `selected` flag differs, so unchanged boxes and cables keep their identity and React Flow skips them. */
function withSelection<T extends { id: string; selected?: boolean }>(items: T[], selectedId: string | null, restyle?: (item: T, selected: boolean) => T): T[] {
  if (selectedId === null) return items
  return items.map((x) => (x.id === selectedId ? (restyle ? restyle(x, true) : { ...x, selected: true }) : x))
}

function Schematic({ doc, parts, index, selection, onSelect }: { doc: AssemblyDocument; parts: WiringPart[]; index: PortIndex; selection: Selection; onSelect: (s: Selection) => void }) {
  const wires = doc.wires ?? NO_WIRES
  // Boxes and cables are built from the document only; a selection change touches one item (see withSelection).
  const baseNodes = useMemo<Node<PartNodeData>[]>(() => {
    const visible = parts.flatMap((part) => {
      const ports = index.ports(part.id)
      return ports.length > 0 ? [{ part, ports }] : []
    })
    const hasSaved = doc.schematic != null && Object.keys(doc.schematic).length > 0
    const columnX = columnXFor(visible.map((v) => v.part), !hasSaved)
    const column: Record<string, number> = {}
    const used = new Map<string, Set<string>>()
    for (const w of wires) {
      for (const e of [w.from, w.to]) {
        let s = used.get(e.partId)
        if (!s) used.set(e.partId, (s = new Set()))
        s.add(e.port)
      }
    }
    return visible.map(({ part, ports }) => ({
      id: part.id,
      type: 'part',
      position: doc.schematic?.[part.id] ?? defaultPosition(part, column, columnX),
      data: { part, ports, used: used.get(part.id) ?? NO_PORTS },
      selected: false,
    }))
  }, [parts, index, wires, doc.schematic])
  const nodes = useMemo(() => withSelection(baseNodes, selection?.kind === 'part' ? selection.id : null), [baseNodes, selection])

  const baseEdges = useMemo<Edge[]>(
    () =>
      wires.map((w) => {
        const kind = index.port(w.from)?.kind
        return {
          id: w.id,
          source: w.from.partId,
          sourceHandle: w.from.port,
          target: w.to.partId,
          targetHandle: w.to.port,
          selected: false,
          style: { stroke: wireColor(w.color, kind), strokeWidth: 1.6 },
        }
      }),
    [wires, index],
  )
  const edges = useMemo(
    () => withSelection(baseEdges, selection?.kind === 'wire' ? selection.id : null, (e, selected) => ({ ...e, selected, style: { ...e.style, strokeWidth: 3 } })),
    [baseEdges, selection],
  )

  const resolve = (c: Connection | Edge) => {
    const a = index.part(c.source)
    const b = index.part(c.target)
    const pa = a && c.sourceHandle ? index.port({ partId: a.id, port: c.sourceHandle }) : undefined
    const pb = b && c.targetHandle ? index.port({ partId: b.id, port: c.targetHandle }) : undefined
    return a && b && pa && pb && canConnect({ part: a, port: pa }, { part: b, port: pb }) ? { a, b, pa, pb } : null
  }
  const onConnect = (c: Connection) => {
    const r = resolve(c)
    if (!r) return
    const { a, b, pa, pb } = r
    edit(`Connect ${a.name} ${pa.label} to ${b.name} ${pb.label}`, (d) => addWire(d, { partId: a.id, port: pa.id }, { partId: b.id, port: pb.id }))
  }

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      colorMode="dark"
      connectionMode={ConnectionMode.Loose}
      fitView
      fitViewOptions={FIT_VIEW_OPTIONS}
      minZoom={0.2}
      proOptions={{ hideAttribution: true }}
      isValidConnection={(c) => resolve(c) !== null}
      onConnect={onConnect}
      onNodeDragStop={(_e, node) => {
        const name = index.part(node.id)?.name ?? 'part'
        // The first move turns compact columns off, so every box keeps the place it had.
        edit(`Move ${name} in the schematic`, (d) => placeNode(
          Object.keys(d.schematic ?? {}).length > 0 ? d : baseNodes.reduce((placed, n) => placeNode(placed, n.id, n.position.x, n.position.y), d),
          node.id, node.position.x, node.position.y))
      }}
      onNodeClick={(_e, node) => onSelect({ kind: 'part', id: node.id })}
      onEdgeClick={(_e, edge) => onSelect({ kind: 'wire', id: edge.id })}
      onPaneClick={() => onSelect(null)}
      onEdgesDelete={(es) => es.forEach((e) => edit('Delete wire', (d) => removeWire(d, e.id)))}
      deleteKeyCode={['Delete', 'Backspace']}
      onNodesDelete={() => {}}
      nodesConnectable
      elementsSelectable
    >
      <Background gap={20} color="#22262c" />
      <Controls showInteractive={false} />
    </ReactFlow>
  )
}

const NO_PORTS: ReadonlySet<string> = new Set()

const PartNode = memo(function PartNode({ data, selected }: NodeProps<Node<PartNodeData>>) {
  const { part, ports, used } = data
  const left = ports.filter((p) => p.side === 'left')
  const right = ports.filter((p) => p.side === 'right')
  const rows = Math.max(left.length, right.length)
  return (
    <div
      data-testid="schematic-node"
      data-name={part.name}
      className={cn('min-w-[200px] rounded-[var(--radius-md)] border bg-panel text-caption shadow-md', selected ? 'border-accent' : 'border-line-strong')}
    >
      <div className="border-b border-line px-2.5 py-1.5">
        <div className="truncate text-label font-semibold text-fg">{part.name}</div>
        <div className="truncate text-fg-subtle">{part.component ? `${part.component.name} · ${CATEGORY_LABELS[part.component.category]}` : 'Not linked to a component'}</div>
      </div>
      <div className="py-1">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex h-[22px] items-center justify-between gap-4">
            <PortCell port={left[i]} side="left" used={!!left[i] && used.has(left[i]!.id)} />
            <PortCell port={right[i]} side="right" used={!!right[i] && used.has(right[i]!.id)} />
          </div>
        ))}
      </div>
    </div>
  )
})
const NODE_TYPES = { part: PartNode }

function PortCell({ port, side, used }: { port?: Port; side: 'left' | 'right'; used: boolean }) {
  if (!port) return <span />
  return (
    <span className={cn('relative flex items-center px-2.5', side === 'right' && 'justify-end')} title={PORT_KIND_LABELS[port.kind]}>
      <Handle
        id={port.id}
        type="source"
        position={side === 'left' ? Position.Left : Position.Right}
        style={{ background: used ? KIND_COLOR[port.kind] : '#2a2f36', borderColor: KIND_COLOR[port.kind], width: 9, height: 9 }}
      />
      <span className={cn('truncate', used ? 'text-fg' : 'text-fg-muted')}>{port.label}</span>
    </span>
  )
}

// ---- Side panel --------------------------------------------------------------------------------------------

/** The keyboard route to a single wire. The schematic connects ports only by dragging (WCAG 2.1.1). */
function AddWire({ parts, index }: { parts: WiringPart[]; index: PortIndex }) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const end = (key: string) => {
    if (!key) return null
    const [partId, portId] = JSON.parse(key) as [string, string]
    const part = index.part(partId)
    const port = part && index.port({ partId, port: portId })
    return part && port ? { part, port } : null
  }
  const a = end(from)
  const b = end(to)
  const pair = a && b && canConnect(a, b) ? { a, b } : null
  const options = (keep: (part: WiringPart, port: Port) => boolean) =>
    parts.flatMap((part) =>
      index.ports(part.id).filter((port) => keep(part, port)).map((port) => (
        <option key={`${part.id}:${port.id}`} value={JSON.stringify([part.id, port.id])}>
          {index.label({ partId: part.id, port: port.id })} ({PORT_KIND_LABELS[port.kind]})
        </option>
      )),
    )
  const connect = () => {
    if (!pair) return
    const { a, b } = pair
    edit(`Connect ${a.part.name} ${a.port.label} to ${b.part.name} ${b.port.label}`, (d) =>
      addWire(d, { partId: a.part.id, port: a.port.id }, { partId: b.part.id, port: b.port.id }),
    )
    setFrom('')
    setTo('')
  }
  return (
    <Section title="Add a wire" testId="add-wire">
      <div className="space-y-2">
        <Select aria-label="From port" data-testid="add-wire-from" className="w-full" value={from}
          onChange={(e) => { setFrom(e.target.value); setTo('') }}>
          <option value="">From port…</option>
          {options(() => true)}
        </Select>
        <Select aria-label="To port" data-testid="add-wire-to" className="w-full" value={to} disabled={!a}
          onChange={(e) => setTo(e.target.value)}>
          <option value="">To port…</option>
          {a && options((part, port) => canConnect(a, { part, port }))}
        </Select>
        <Button size="sm" data-testid="add-wire-connect" onClick={connect}
          disabledReason={pair ? null : 'Choose two ports of the same kind on different parts.'}>
          Connect
        </Button>
      </div>
    </Section>
  )
}

function WireList({ wires, index, selected, onSelect }: { wires: Wire[]; index: PortIndex; selected: string | null; onSelect: (id: string) => void }) {
  if (wires.length === 0) return <p className="border-t border-line py-3 text-label text-fg-subtle">No wires. Use Auto-wire, or drag from one port to another.</p>
  return (
    <ul className="border-t border-line pt-1">
      {wires.map((w) => (
        <li key={w.id}>
          <button
            type="button"
            data-testid="wire-row"
            aria-pressed={w.id === selected}
            onClick={() => onSelect(w.id)}
            className={cn(
              '-mx-2 w-[calc(100%+1rem)] rounded-sm px-2 py-1.5 text-left text-label hover:bg-hover',
              w.id === selected ? 'bg-selected text-fg hover:bg-selected' : 'text-fg-muted',
            )}
          >
            {index.label(w.from)} → {index.label(w.to)}
          </button>
        </li>
      ))}
    </ul>
  )
}

function WireInspector({ wire, index, onDone }: { wire?: Wire; index: PortIndex; onDone: () => void }) {
  if (!wire) return null
  const ends = (['from', 'to'] as const).map((end) => {
    const p = index.part(wire[end].partId)
    const ports = p ? index.ports(p.id) : []
    const current = ports.find((x) => x.id === wire[end].port)
    return { end, part: p, ports: current ? ports.filter((x) => x.kind === current.kind) : ports, current }
  })
  const set = (label: string, patch: Partial<Wire>) => edit(label, (d) => updateWire(d, wire.id, patch))
  return (
    <Section title="Wire" testId="wire-inspector">
      <div className="border-t border-line pt-1">
        {ends.map(({ end, part, ports, current }) => (
          <Row key={end} label={part?.name ?? 'Removed part'}>
            <Select
              aria-label={`${part?.name ?? 'part'} port`}
              data-testid={`wire-${end}-port`}
              value={wire[end].port}
              onChange={(e) => edit(`Move wire to ${part?.name} ${e.target.value}`, (d) => movePort(d, wire.id, end, e.target.value))}
              className="w-[150px]"
            >
              {!current && <option value={wire[end].port}>{wire[end].port} (missing)</option>}
              {ports.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Row>
        ))}
        <Row label="Gauge (AWG)">
          <NumberInput
            label="Wire gauge in AWG"
            testId="wire-gauge"
            value={wire.gaugeAwg}
            min={0}
            max={40}
            onCommit={(v) => set('Set wire gauge', { gaugeAwg: v })}
          />
        </Row>
        <Row label="Length (mm)">
          <NumberInput label="Wire length in mm" testId="wire-length" value={wire.lengthMm} min={1} max={10000} onCommit={(v) => set('Set wire length', { lengthMm: v })} />
        </Row>
        <Row label="Colour">
          <Select
            aria-label="Wire colour"
            value={wire.color ?? ''}
            onChange={(e) => set('Set wire colour', { color: (e.target.value || null) as WireColor | null })}
            className="w-[150px]"
          >
            <option value="">Not set</option>
            {WIRE_COLORS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Row>
      </div>
      <p className="mt-1.5 text-label text-fg-subtle">Set the gauge to calculate resistance. Leave length empty to use the workshop route.</p>
      <Button
        size="sm"
        variant="danger"
        className="mt-2"
        onClick={() => {
          edit('Delete wire', (d) => removeWire(d, wire.id))
          onDone()
        }}
      >
        <Trash2 /> Delete wire
      </Button>
    </Section>
  )
}

function NumberInput({ label, testId, value, min, max, onCommit }: { label: string; testId: string; value: number | null; min: number; max: number; onCommit: (v: number | null) => void }) {
  const [text, setText] = useState(value === null ? '' : String(value))
  const [error, setError] = useState<string | null>(null)
  const commit = () => {
    const t = text.trim()
    if (t === (value === null ? '' : String(value))) return setError(null)
    if (t === '') return onCommit(null)
    const n = Number(t.replace(',', '.'))
    if (!Number.isFinite(n) || n < min || n > max) return setError(`${min}–${max}`)
    setError(null)
    onCommit(n)
  }
  return (
    <span className="flex flex-col items-end">
      <input
        aria-label={label}
        data-testid={testId}
        inputMode="decimal"
        value={text}
        placeholder="not set"
        aria-invalid={!!error}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className={cn(fieldClass, 'num w-[90px] text-right')}
      />
      {error && (
        <span role="alert" className="text-caption text-fault">
          {error}
        </span>
      )}
    </span>
  )
}

function PartPorts({ part, wires, index, onSelectWire }: { part?: WiringPart; wires: Wire[]; index: PortIndex; onSelectWire: (id: string) => void }) {
  if (!part) return null
  return (
    <Section title={part.name} testId="part-ports">
      <ul className="border-t border-line pt-1">
        {index.ports(part.id).map((port) => {
          const at = wires.filter((w) => (w.from.partId === part.id && w.from.port === port.id) || (w.to.partId === part.id && w.to.port === port.id))
          return (
            <li key={port.id} className="flex items-baseline justify-between gap-2 py-1.5 text-label">
              <span className="text-fg-muted">
                {port.label} <span className="text-fg-subtle">· {PORT_KIND_LABELS[port.kind]}</span>
              </span>
              <span className="min-w-0 truncate text-right">
                {at.length === 0 ? (
                  <span className="text-fg-subtle">free</span>
                ) : (
                  at.map((w) => {
                    const other = w.from.partId === part.id && w.from.port === port.id ? w.to : w.from
                    return (
                      <button key={w.id} type="button" className="block w-full truncate text-right hover:text-accent" onClick={() => onSelectWire(w.id)}>
                        {index.label(other)}
                      </button>
                    )
                  })
                )}
              </span>
            </li>
          )
        })}
      </ul>
    </Section>
  )
}

const Diagnostics = memo(function Diagnostics({ findings, onSelect }: { findings: readonly Finding[]; onSelect: (partId: string) => void }) {
  return (
    <Section title="Checks" count={findings.length} testId="electrical-checks">
      {findings.length === 0 ? (
        <p className="border-t border-line py-3 text-label text-fg-subtle">No errors or warnings.</p>
      ) : (
        <ul className="border-t border-line pt-1">
          {findings.map((f) => {
            const s = SEVERITY[f.severity]
            const Icon = s.icon
            return (
              <li key={f.id}>
                <button
                  type="button"
                  data-testid="finding"
                  data-severity={f.severity}
                  data-rule={f.rule}
                  onClick={() => f.partIds[0] && onSelect(f.partIds[0])}
                  className="-mx-2 flex w-[calc(100%+1rem)] gap-2 rounded-sm px-2 py-1.5 text-left text-label leading-snug hover:bg-hover"
                >
                  <Icon className={cn('mt-0.5 size-3.5 shrink-0', s.tone)} aria-label={s.label} />
                  <span className="text-fg-muted">{f.message}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
})

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="min-w-0 truncate text-label text-fg-muted">{label}</span>
      {children}
    </div>
  )
}
