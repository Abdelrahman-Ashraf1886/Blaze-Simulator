/**
 * Drag notes: the ML model's drag for every part of the build, grouped into the notes the workshop
 * pins to the parts. Pure (no React): the numbers come from the analyser run (blaze_aero.py with
 * part_drag.py), the places from the design file it was run on.
 */
import type { AeroImprovement, AeroPartDrag, AeroRunResult } from '../../../electron/ipc/contract'
import type { AeroDesign } from '../analysis/aero-design'

type Vec3 = [number, number, number]
export type DragRating = 'low' | 'moderate' | 'high'

export interface DragNote {
  key: string
  title: string
  count: number
  partIds: string[]
  /** Centre of each part, in the workshop's world axes (metres). */
  anchors: Vec3[]
  /** Share of the whole drone's drag, %, for all parts of the note together. */
  pct: number
  /** Share of each part, %, when there are several. */
  eachPct: number | null
  dragAreaCm2: number
  shelteredPct: number
  rating: DragRating
  /** One plain sentence: what this part costs. */
  summary: string
  /** The model's recalculated changes for this part, best first. */
  suggestions: AeroImprovement[]
  /** Under `MINOR_PCT`% with nothing to change: folded into the "small parts" line unless asked for. */
  minor: boolean
}

/** Notes under this share of the drag, with no suggestion, are folded away by default. */
export const MINOR_PCT = 3

/** At or above `high`% of the drone's drag a note is "high"; under `low`% it is "low". */
export const DRAG_SHARE = { low: 10, high: 25 } as const

/** Which part kinds an improvement changes (its `parameter`, see drone_aero/analyse.py `edits`). */
function changes(parameter: string, part: AeroPartDrag): boolean {
  if (parameter.startsWith('frame.')) return part.kind === 'frame-arm'
  if (parameter.startsWith('mast.')) return part.group === 'mast'
  if (parameter.startsWith('landing-gear.')) return part.kind === 'landing-gear'
  return false
}

const base = (name: string) => name.replace(/\s*\d+$/, '')
const plural = (name: string) => (/s$/.test(name) ? name : `${name}s`)

/** Parts that are copies of each other (same kind, size and name apart from the number) share one note. */
function groupKey(part: AeroPartDrag, design: AeroDesign['parts'][number] | undefined): string {
  if (part.kind === 'frame-plate') return 'frame-plate'
  const s = design?.shape
  const size = !s ? '' : s.type === 'box' ? s.size.map((v) => Math.round(v * 1000)).join('x') : s.type === 'cylinder' ? `${Math.round(s.radius * 1000)}r${Math.round(s.height * 1000)}` : `hull${s.points.length}`
  return `${part.kind}|${base(part.name)}|${size}`
}

const rate = (pct: number): DragRating => (pct >= DRAG_SHARE.high ? 'high' : pct >= DRAG_SHARE.low ? 'moderate' : 'low')

export function dragNotes(run: AeroRunResult, design: AeroDesign): DragNote[] {
  const parts = run.parts ?? []
  const byId = new Map(design.parts.map((p) => [p.id, p]))
  const groups = new Map<string, AeroPartDrag[]>()
  for (const p of parts) {
    const k = groupKey(p, byId.get(p.id))
    groups.set(k, [...(groups.get(k) ?? []), p])
  }
  const notes: DragNote[] = []
  for (const [key, list] of groups) {
    const pct = list.reduce((s, p) => s + p.pct, 0)
    const area = list.reduce((s, p) => s + p.drag_area_m2, 0)
    const frontal = list.reduce((s, p) => s + p.frontal_area_m2, 0)
    const sheltered = frontal > 0 ? list.reduce((s, p) => s + p.sheltered_pct * p.frontal_area_m2, 0) / frontal : 0
    const first = list[0]!
    const title = key === 'frame-plate' ? (list.length > 1 ? 'Frame plates' : first.name) : list.length > 1 ? plural(base(first.name)) : first.name
    const rating = rate(pct)
    const suggestions = run.report.improvements.filter((i) => list.some((p) => changes(i.parameter, p)))
    const share = `${round1(pct)}% of the drone's drag`
    const summary = rating === 'high'
      ? `One of the largest sources of drag: ${share}.`
      : rating === 'moderate' ? `A noticeable source of drag: ${share}.`
      : suggestions.length > 0 ? `A small share of drag (${round1(pct)}%) on its own, but the model found a change to it that saves more.` : `A small share of drag (${round1(pct)}%). Fine as it is.`
    notes.push({
      key, title, count: list.length, partIds: list.map((p) => p.id),
      anchors: list.map((p) => [...(byId.get(p.id)?.position ?? [0, 0, 0])] as Vec3),
      pct: round1(pct), eachPct: list.length > 1 ? round1(pct / list.length) : null,
      dragAreaCm2: Math.round(area * 1e5) / 10, shelteredPct: Math.round(sheltered), rating, summary, suggestions,
      minor: pct < MINOR_PCT && suggestions.length === 0,
    })
  }
  return notes.sort((a, b) => b.pct - a.pct)
}

function round1(v: number) {
  return Math.round(v * 10) / 10
}
