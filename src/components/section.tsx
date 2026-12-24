import { ChevronDown, ChevronRight } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { readPref, writePref } from '@/lib/prefs'
import { cn } from '@/lib/utils'

/**
 * A titled region of a page. Sections are separated by whitespace and hairlines,
 * not boxed cards. Each section is a container so its contents respond to the
 * section's own width (e.g. table columns that drop out when space runs short).
 */
export function Section({
  title,
  count,
  actions,
  children,
  className,
  testId,
  collapsible = false,
  defaultOpen = true,
  summary,
  persistKey,
}: {
  title: string
  count?: number
  actions?: ReactNode
  children: ReactNode
  className?: string
  testId?: string
  collapsible?: boolean
  defaultOpen?: boolean
  summary?: ReactNode
  persistKey?: string
}) {
  const prefKey = collapsible && persistKey !== undefined ? `section.${persistKey}` : undefined
  const [open, setOpen] = useState(() => {
    const saved = prefKey === undefined ? undefined : readPref<unknown>(prefKey, undefined)
    return typeof saved === 'boolean' ? saved : defaultOpen
  })
  const Chevron = open ? ChevronDown : ChevronRight
  const heading = (
    <>
      {title}
      {count !== undefined && <span className="num font-normal text-fg-subtle">{count}</span>}
    </>
  )

  function toggle() {
    const next = !open
    setOpen(next)
    if (prefKey !== undefined) writePref(prefKey, next)
  }

  return (
    <section data-testid={testId} className={cn('@container min-w-0', className)}>
      <header className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className={cn('flex min-w-0 items-baseline gap-2 text-title font-semibold [overflow-wrap:anywhere]', collapsible && 'flex-auto')}>
          {collapsible ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={toggle}
              className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded-sm text-left hover:text-accent"
            >
              <Chevron className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
              <span className="flex min-w-0 items-baseline gap-2">{heading}</span>
            </button>
          ) : heading}
        </h2>
        {collapsible && !open && summary != null && <span className="ml-auto min-w-0 text-right text-label [overflow-wrap:anywhere]">{summary}</span>}
        {actions}
      </header>
      {(!collapsible || open) && children}
    </section>
  )
}

export function SubHeading({ id, title, className, children }: {
  id?: string
  title?: string
  className?: string
  children: ReactNode
}) {
  return <h3 id={id} title={title} className={cn('mt-4 mb-1 text-label font-medium text-fg-muted', className)}>{children}</h3>
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="py-3 text-label text-fg-subtle">{children}</p>
}

export function Readouts({ children }: { children: ReactNode }) {
  return <dl>{children}</dl>
}

/**
 * One labelled measurement: muted label, bright value, muted unit. Numbers use
 * the monospaced face; set `mono={false}` for word values such as a state.
 */
export function Readout({
  label,
  value,
  unit,
  title,
  mono = true,
  stacked = false,
}: {
  label: string
  value: ReactNode
  unit?: string
  title?: string
  mono?: boolean
  stacked?: boolean
}) {
  return (
    <div className={cn('min-w-0 py-1', !stacked && 'flex items-baseline justify-between gap-3')}>
      <dt className="shrink-0 text-label text-fg-muted">{label}</dt>
      <dd className={cn('min-w-0 text-fg', stacked ? '[overflow-wrap:anywhere]' : 'truncate text-right', mono ? 'num' : 'text-label')} title={title}>
        {value}
        {unit && <span className="ml-1 text-fg-subtle">{unit}</span>}
      </dd>
    </div>
  )
}
