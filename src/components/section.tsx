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
      <header className="flex h-8 items-center justify-between gap-3">
        <h2 className={cn('flex items-baseline gap-2 text-body font-semibold', collapsible && 'min-w-0 flex-1')}>
          {collapsible ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={toggle}
              className="flex h-8 w-full min-w-0 items-center gap-2 rounded-sm text-left hover:text-accent"
            >
              <Chevron className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
              <span className="flex min-w-0 items-baseline gap-2">{heading}</span>
            </button>
          ) : heading}
        </h2>
        {collapsible && !open && summary != null && <span className="truncate text-label">{summary}</span>}
        {actions}
      </header>
      {(!collapsible || open) && children}
    </section>
  )
}

/** Bleeds like <Table> so hairlines line up whether a section has rows or not. */
export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="-mx-3 border-t border-line px-3 py-4 text-label text-fg-subtle">{children}</p>
}

export function Readouts({ children }: { children: ReactNode }) {
  return <dl className="border-t border-line">{children}</dl>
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
}: {
  label: string
  value: ReactNode
  unit?: string
  title?: string
  mono?: boolean
}) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-4 border-b border-line/60 py-1.5">
      <dt className="shrink-0 text-label text-fg-muted">{label}</dt>
      <dd className={cn('min-w-0 truncate text-right text-fg', mono ? 'num' : 'text-label')} title={title}>
        {value}
        {unit && <span className="ml-1 text-fg-subtle">{unit}</span>}
      </dd>
    </div>
  )
}
