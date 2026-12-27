/**
 * Drag notes on the 3D build: for every part (or set of identical parts), arrows from a small note
 * to the part, with its share of the drone's drag from the ML model, a rating, and the model's
 * recalculated suggestion for it. The analyser re-runs shortly after each change to the build.
 *
 * `DragNotesOverlay` lives in the viewport's DOM overlay; `DragNotesProjector` lives inside the
 * canvas and places the notes and arrows on every rendered frame (rendering is on demand).
 */
import { useFrame, useThree } from '@react-three/fiber'
import { Wind } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Vector3 } from 'three'
import type { AssemblyDocument, Project } from '../../../electron/ipc/contract'
import { cn } from '@/lib/utils'
import type { FrameGeometry } from '@/three/frame-geometry'
import { aeroDesign } from '../analysis/aero-design'
import { useAssets } from './asset-store'
import { useComponentIndex } from './component-index'
import { useDragNotes } from './drag-notes-store'
import { dragNotes, type DragNote, type DragRating } from './drag-notes'
import { useWorkshopView } from './view-store'

type Vec3 = [number, number, number]

const COLOR: Record<DragRating, string> = { high: 'var(--color-fault)', moderate: 'var(--color-warn)', low: 'var(--color-ok)' }
const TEXT: Record<DragRating, string> = { high: 'text-fault', moderate: 'text-warn', low: 'text-ok' }
const LABEL: Record<DragRating, string> = { high: 'High drag', moderate: 'Some drag', low: 'Low drag' }
/** Wait this long after the last edit before asking the model again. */
const RERUN_MS = 900

// ---- placement --------------------------------------------------------------------------------

interface Placed { box: HTMLDivElement; arrows: SVGLineElement[]; dots: SVGCircleElement[]; anchors: Vec3[] }
const registry = { entries: new Map<string, Placed>(), request: null as (() => void) | null }

/** Inside the canvas: projects every note's parts and places its box and arrows, without overlaps. */
export function DragNotesProjector() {
  const invalidate = useThree((s) => s.invalidate)
  const size = useThree((s) => s.size)
  const v = useRef(new Vector3())
  useEffect(() => {
    registry.request = invalidate
    invalidate()
    return () => { registry.request = null }
  }, [invalidate])

  useFrame(({ camera }) => {
    const entries = [...registry.entries.values()]
    if (entries.length === 0) return
    const project = (p: Vec3) => {
      v.current.set(...p).project(camera)
      return { x: ((v.current.x + 1) / 2) * size.width, y: ((1 - v.current.y) / 2) * size.height, ok: v.current.z > -1 && v.current.z < 1 }
    }
    const all = entries.flatMap((e) => e.anchors)
    const mid: Vec3 = [0, 1, 2].map((k) => all.reduce((s, a) => s + a[k]!, 0) / all.length) as Vec3
    const c = project(mid)
    const placed: { x: number; y: number; w: number; h: number }[] = []
    const items = entries.map((e) => {
      const pts = e.anchors.map(project)
      const lead = pts.reduce((best, p) => (Math.hypot(p.x - c.x, p.y - c.y) > Math.hypot(best.x - c.x, best.y - c.y) ? p : best), pts[0]!)
      return { e, pts, lead, angle: Math.atan2(lead.y - c.y, lead.x - c.x) }
    })
    // The drone's outline on screen: notes sit on a ring just outside it, so they never cover the parts.
    const ring = Math.max(40, ...all.map((a) => { const p = project(a); return Math.hypot(p.x - c.x, p.y - c.y) })) + 28
    const top = 48
    const bottom = size.height - 64
    const fits = (x: number, y: number, w: number, h: number) =>
      x >= 8 && y >= top && x + w <= size.width - 8 && y + h <= bottom && !placed.some((r) => x < r.x + r.w + 8 && x + w + 8 > r.x && y < r.y + r.h + 8 && y + h + 8 > r.y)
    // The largest notes first, so they get the places nearest their parts.
    for (const { e, pts, angle } of items) {
      const w = e.box.offsetWidth
      const h = e.box.offsetHeight
      const at = (a: number, r: number) => {
        const ux = Math.cos(a)
        const uy = Math.sin(a)
        // The box edge nearest the drone touches the ring.
        return { x: c.x + ux * r - w / 2 + ux * (w / 2), y: c.y + uy * r - h / 2 + uy * (h / 2) }
      }
      // The nearest free place on the ring; when none is free, the one that covers the least.
      const inView = (q: { x: number; y: number }) => ({ x: Math.min(Math.max(8, q.x), size.width - w - 8), y: Math.min(Math.max(top, q.y), bottom - h) })
      const covered = (q: { x: number; y: number }) => placed.reduce((s, r) => s + Math.max(0, Math.min(q.x + w, r.x + r.w) - Math.max(q.x, r.x) + 8) * Math.max(0, Math.min(q.y + h, r.y + r.h) - Math.max(q.y, r.y) + 8), 0)
      let spot = inView(at(angle, ring))
      let least = covered(spot)
      search: for (let r = ring; r < ring + 400; r += 40) {
        for (let k = 0; k <= 15; k++) {
          for (const sgn of k === 0 ? [1] : [1, -1]) {
            const p = at(angle + sgn * k * 0.21, r)
            if (fits(p.x, p.y, w, h)) { spot = p; break search }
            const q = inView(p)
            const s = covered(q)
            if (s < least) { least = s; spot = q }
          }
        }
      }
      let x = Math.min(Math.max(8, spot.x), size.width - w - 8)
      let y = Math.min(Math.max(top, spot.y), bottom - h)
      if (!Number.isFinite(x) || !Number.isFinite(y)) { x = 8; y = top }
      placed.push({ x, y, w, h })
      e.box.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`
      e.box.style.visibility = 'visible'
      // One arrow, to the nearest of the note's parts; the others get a ring, so arrows do not cross the drone.
      const edge = (p: { x: number; y: number }) => ({ x: Math.min(Math.max(p.x, x), x + w), y: Math.min(Math.max(p.y, y), y + h) })
      const nearest = pts.reduce((best, p, i) => {
        const b = edge(p)
        const d = Math.hypot(p.x - b.x, p.y - b.y)
        return d < best.d ? { i, d } : best
      }, { i: 0, d: Infinity }).i
      pts.forEach((p, i) => {
        const line = e.arrows[i]
        const dot = e.dots[i]
        if (!line || !dot) return
        // From the nearest point of the box edge to the part.
        const { x: bx, y: by } = edge(p)
        const show = p.ok ? 'visible' : 'hidden'
        line.style.visibility = p.ok && i === nearest ? 'visible' : 'hidden'
        dot.style.visibility = show
        line.setAttribute('x1', bx.toFixed(1)); line.setAttribute('y1', by.toFixed(1))
        line.setAttribute('x2', p.x.toFixed(1)); line.setAttribute('y2', p.y.toFixed(1))
        dot.setAttribute('cx', p.x.toFixed(1)); dot.setAttribute('cy', p.y.toFixed(1))
      })
    }
  })
  return null
}

// ---- the notes --------------------------------------------------------------------------------

/** Over the viewport: runs the ML model on the build while the notes are on, and draws them. */
export function DragNotesOverlay({ project, doc, geo }: { project: Project; doc: AssemblyDocument; geo: FrameGeometry }) {
  const enabled = useDragNotes((s) => s.enabled)
  const exploded = useWorkshopView((s) => s.exploded)
  const components = useComponentIndex()
  const assets = useAssets((s) => s.assets)
  const built = useMemo(() => {
    try {
      const design = aeroDesign(project.name, doc, geo, components, assets)
      return { design, json: JSON.stringify(design), problem: null }
    } catch (e) {
      return { design: null, json: null, problem: (e as Error).message }
    }
  }, [project.name, doc, geo, components, assets])

  useEffect(() => {
    if (!enabled || !built.design || !built.json || useDragNotes.getState().json === built.json) return
    const t = setTimeout(() => { void useDragNotes.getState().run(built.design!, built.json!) }, useDragNotes.getState().result ? RERUN_MS : 0)
    return () => clearTimeout(t)
  }, [enabled, built])

  const { status, error, result, design, at, json } = useDragNotes()
  const notes = useMemo(() => (result && design ? dragNotes(result, design) : []), [result, design])
  // Selecting a part in the workshop opens its note, until a note is opened or closed by hand.
  const selectedId = useWorkshopView((s) => (s.selection?.kind === 'part' ? s.selection.id : null))
  const [showAll, setShowAll] = useState(false)
  const minor = notes.filter((n) => n.minor)
  const shown = showAll ? notes : notes.filter((n) => !n.minor || (selectedId !== null && n.partIds.includes(selectedId)))
  const [pick, setPick] = useState<{ key: string | null; sel: string | null }>({ key: null, sel: null })
  const selNote = selectedId ? (notes.find((x) => x.partIds.includes(selectedId))?.key ?? null) : null
  const openKey = pick.sel === selectedId ? pick.key : (selNote ?? pick.key)
  const setOpenKey = (key: string | null) => setPick({ key, sel: selectedId })
  if (!enabled) return null
  const stale = json !== built.json
  return (
    <>
      {!exploded && shown.map((n) => <NoteCallout key={n.key} note={n} open={openKey === n.key} setOpen={(on) => setOpenKey(on ? n.key : null)} />)}
      <div data-testid="drag-notes-status" data-status={status} className="pointer-events-auto absolute bottom-2 left-2 flex max-w-[min(520px,calc(100%-140px))] items-center gap-2 rounded-sm border border-line bg-panel/95 px-2 py-1 text-caption text-fg-muted">
        <Wind className={cn('size-3.5 shrink-0', status === 'running' ? 'animate-pulse text-accent' : 'text-fg-subtle')} aria-hidden />
        {built.problem
          ? <span className="text-warn">Drag notes need a complete build: {built.problem}</span>
          : status === 'error' ? <span className="text-fault">{error}</span>
          : status === 'running' && !result ? <span>Asking the ML model about this build…</span>
          : result ? (
            <span>
              Drag from the ML model{result.model.trained ? '' : ' (formulas)'} · drag area {result.report.measures.drag_area_m2.value} m² · ±{result.accuracy.drag.test_error_pct}% on unseen drones
              {status === 'running' || stale ? ' · updating…' : at ? ` · ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
              {exploded && ' · notes hidden in exploded view'}
            </span>
          ) : <span>Drag notes</span>}
        {result && minor.length > 0 && !built.problem && status !== 'error' && (
          <button type="button" className="shrink-0 rounded-sm px-1 text-accent hover:bg-hover" onClick={() => setShowAll(!showAll)} data-testid="drag-notes-minor"
            title={minor.map((n) => `${n.title}${n.count > 1 ? ` ×${n.count}` : ''} ${n.pct}%`).join(', ')}>
            {showAll ? 'Hide small parts' : `+${minor.length} small parts (${Math.round(minor.reduce((s, n) => s + n.pct, 0) * 10) / 10}%)`}
          </button>
        )}
      </div>
    </>
  )
}

const signed = (v: number) => (v === 0 ? '0%' : `${v > 0 ? '+' : '−'}${Math.abs(v)}%`)

/** One line under the title: is the part fine, or what the model would change. */
function verdict(note: DragNote) {
  const best = note.suggestions[0]
  if (best) return { text: `Try: ${best.change.charAt(0).toLowerCase() + best.change.slice(1)}`, tone: 'text-accent' }
  if (note.rating === 'low') return { text: 'Fine as it is', tone: 'text-ok' }
  return { text: 'Large share, no listed fix', tone: 'text-fg-subtle' }
}

function NoteCallout({ note, open, setOpen }: { note: DragNote; open: boolean; setOpen(on: boolean): void }) {
  const box = useRef<HTMLDivElement>(null)
  const arrows = useRef<SVGLineElement[]>([])
  const dots = useRef<SVGCircleElement[]>([])
  const selection = useWorkshopView((s) => s.selection)
  const selected = selection?.kind === 'part' && note.partIds.includes(selection.id)
  const expanded = open
  const line = verdict(note)
  const anchorsKey = note.anchors.flat().join(',')
  useLayoutEffect(() => {
    if (!box.current) return
    registry.entries.set(note.key, { box: box.current, arrows: arrows.current, dots: dots.current, anchors: note.anchors })
    registry.request?.()
    return () => { registry.entries.delete(note.key) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the anchors' values
  }, [note.key, anchorsKey])
  useLayoutEffect(() => { registry.request?.() }, [expanded])
  const marker = `drag-arrow-${note.key.replace(/[^a-z0-9]/gi, '')}`
  const color = COLOR[note.rating]
  const best = note.suggestions[0]
  const selectable = note.partIds.find((id) => !id.startsWith('frame'))
  return (
    <>
      <svg className="pointer-events-none absolute inset-0 z-0 h-full w-full overflow-visible" aria-hidden>
        <defs>
          <marker id={marker} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" fill={color} />
          </marker>
        </defs>
        {note.anchors.map((_, i) => (
          <g key={i}>
            <line ref={(el) => { if (el) arrows.current[i] = el }} stroke={color} strokeWidth={selected ? 2 : 1.25} strokeOpacity={0.9} markerEnd={`url(#${marker})`} style={{ visibility: 'hidden' }} />
            <circle ref={(el) => { if (el) dots.current[i] = el }} r={4} fill="none" stroke={color} strokeWidth={1.5} style={{ visibility: 'hidden' }} />
          </g>
        ))}
      </svg>
      <div
        ref={box}
        data-testid="drag-note"
        data-rating={note.rating}
        data-parts={note.partIds.join(',')}
        data-open={expanded || undefined}
        className={cn('pointer-events-auto absolute left-0 top-0 z-[1] rounded-sm border', expanded ? 'z-[2] w-[248px]' : 'w-[214px]', ' bg-panel/95 text-caption leading-snug shadow-[0_4px_16px_rgba(0,0,0,0.35)] backdrop-blur-[2px]',
          selected ? 'border-accent' : 'border-line')}
        style={{ visibility: 'hidden', borderLeftColor: color, borderLeftWidth: 3 }}
      >
        <button
          type="button"
          className="flex w-full items-center gap-2 px-2 pb-1 pt-1.5 text-left"
          aria-expanded={expanded}
          onClick={() => {
            setOpen(!expanded)
            if (selectable && !selected) useWorkshopView.getState().selectPart(selectable)
          }}
          title={selectable ? 'Show details and select the part' : 'Show details'}
        >
          <span className="min-w-0 flex-1 truncate text-label font-semibold text-fg">{note.title}{note.count > 1 && <span className="font-normal text-fg-subtle"> ×{note.count}</span>}</span>
          <span className="num text-label font-semibold text-fg" data-testid="drag-note-pct">{note.pct}%</span>
        </button>
        <div className="px-2 pb-1.5">
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <span className={cn('rounded-[3px] border border-current px-1 text-[10px] font-semibold uppercase leading-[14px] tracking-wide', TEXT[note.rating])}>{LABEL[note.rating]}</span>
            <span className="num truncate text-fg-subtle">{expanded || note.eachPct === null ? `${note.dragAreaCm2} cm²` : ''}{note.eachPct !== null && `${expanded ? ' · ' : ''}${note.eachPct}% each`}</span>
          </div>
          {!expanded && <p className={cn('mt-0.5 truncate', line.tone)} title={line.text}>{line.text}</p>}
          {expanded && (
            <div className="mt-1 space-y-1 text-fg-muted">
              <p>{note.summary}{note.shelteredPct >= 30 && ` ${note.shelteredPct}% of it sits in the wake of other parts.`}</p>
              {best ? (
                <div className="rounded-[3px] bg-well px-1.5 py-1" data-testid="drag-note-suggestion">
                  <p className="text-fg"><span className="text-accent">Model suggests:</span> {best.change.charAt(0).toLowerCase() + best.change.slice(1)} ({best.from} → {best.to}).</p>
                  <p className="num">Drag {signed(best.predicted_effect.drag_area_pct)} · cruise power {signed(best.predicted_effect.cruise_power_pct)}{best.predicted_effect.hover_power_pct !== 0 && ` · hover ${signed(best.predicted_effect.hover_power_pct)}`}</p>
                  <p className="text-fg-subtle">Watch for: {best.trade_off}</p>
                  {note.suggestions.length > 1 && <p className="text-fg-subtle">+{note.suggestions.length - 1} more in Analysis › Aerodynamics.</p>}
                </div>
              ) : note.rating !== 'low' && (
                <p className="text-fg-subtle">No change on the model&apos;s list saves power here. A smaller frontal area, a rounder shape or tucking it behind another part would help (not recalculated).</p>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  )
}
