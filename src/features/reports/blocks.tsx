/**
 * The building blocks of the Analysis reports: cards, figure tiles, call-outs and share bars.
 * Styled in reports.css so the PDF (printToPDF) gets the same blocks in black on white.
 */
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type { ModeRating } from '@/domain/vibration'
import { RatingChip } from './rating'

export type Tone = 'good' | 'average' | 'poor' | 'unknown' | 'info'

/** A titled card. `aside` sits on the right of the title (a chip, a count, a note). */
export function Block({ title, icon: Icon, aside, children, className, testId, wide }: {
  title?: ReactNode
  icon?: LucideIcon
  aside?: ReactNode
  children: ReactNode
  className?: string
  testId?: string
  /** Keep together on one PDF page. Off for long tables. */
  wide?: boolean
}) {
  return (
    <section className={cn('rep-block', wide && 'rep-block-flow', className)} data-testid={testId}>
      {title && (
        <header className="rep-block-head">
          {Icon && <Icon className="size-4 shrink-0 text-fg-subtle" aria-hidden />}
          <h2>{title}</h2>
          {aside && <div className="ml-auto flex items-center gap-2">{aside}</div>}
        </header>
      )}
      {children}
    </section>
  )
}

/** A grid of tiles that wraps to fit: four across on a wide screen, two on a narrow one. */
export function Tiles({ children, min = 190, className }: { children: ReactNode; min?: number; className?: string }) {
  return <div className={cn('rep-tiles', className)} style={{ gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))` }}>{children}</div>
}

/** One figure: label, value with unit, optional rating and a short line under it. */
export function Stat({ label, value, unit, rating, caption, tone, testId, title }: {
  label: ReactNode
  value: ReactNode
  unit?: string
  rating?: ModeRating
  caption?: ReactNode
  /** Colours the left edge; defaults to the rating. */
  tone?: Tone
  testId?: string
  title?: string
}) {
  const t = tone ?? rating ?? 'unknown'
  return (
    <div className={`rep-stat rep-edge-${t}`} data-testid={testId} title={title}>
      <div className="flex items-start justify-between gap-2">
        <span className="rep-stat-label">{label}</span>
        {rating && <RatingChip rating={rating} />}
      </div>
      <div className="rep-stat-value"><span className="num">{value}</span>{unit && <span className="rep-stat-unit">{unit}</span>}</div>
      {caption && <div className="rep-stat-caption">{caption}</div>}
    </div>
  )
}

/** A highlighted note: warnings, missing data, tips. */
export function Callout({ tone = 'info', icon: Icon, children, testId }: { tone?: 'info' | 'average' | 'poor'; icon?: LucideIcon; children: ReactNode; testId?: string }) {
  return (
    <div className={`rep-callout rep-callout-${tone}`} data-testid={testId} role={tone === 'poor' ? 'alert' : undefined}>
      {Icon && <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

/** A label with a horizontal bar for its share of 100 %. */
export function ShareBar({ label, pct, tone = 'info' }: { label: ReactNode; pct: number; tone?: Tone }) {
  return (
    <div className="rep-share">
      <span className="rep-share-label">{label}</span>
      <span className="rep-share-track"><span className={`rep-share-fill rep-fill-${tone}`} style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} /></span>
      <span className="rep-share-pct num">{pct}%</span>
    </div>
  )
}

/** Small key–value chips for conditions ("12 m/s", "1.19 kg"). */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="rep-facts">
      {items.map(([k, v]) => <div key={k} className="rep-fact"><dt>{k}</dt><dd className="num">{v}</dd></div>)}
    </dl>
  )
}

/** A change badge: negative is better (less drag, less power). */
export function Delta({ label, pct, testId }: { label: string; pct: number; testId?: string }) {
  const tone = pct < -0.05 ? 'good' : pct > 0.05 ? 'poor' : 'unknown'
  return (
    <span className={`rep-delta rep-delta-${tone}`} data-testid={testId}>
      <span className="rep-delta-label">{label}</span>
      <span className="num">{pct === 0 ? 'no change' : `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`}</span>
    </span>
  )
}
