import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** Group the axes under one label with the unit, keeping errors below all three inputs. */
export function CompactFieldRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <fieldset className="@container min-w-0 py-1">
      <legend className="text-label text-fg-muted">{label}</legend>
      <div className="grid grid-cols-1 gap-1 @min-[200px]:grid-cols-3">{children}</div>
    </fieldset>
  )
}

/**
 * Labelled numeric input that commits on Enter or blur and reverts on Escape.
 * `parse` turns the text into a value or an error message. Render it with a
 * `key` that includes the stored value, so outside changes (undo, reload) reset it.
 */
export function NumberField<T>({
  id,
  label,
  initial,
  unit,
  parse,
  onCommit,
  placeholder,
  width = 92,
  compact = false,
  prefix,
}: {
  id: string
  label: string
  /** Text shown initially (the stored value, formatted). */
  initial: string
  unit?: string
  parse: (text: string) => { ok: true; value: T } | { ok: false; message: string }
  onCommit: (value: T) => void
  placeholder?: string
  width?: number
  compact?: boolean
  prefix?: string
}) {
  const [text, setText] = useState(initial)
  const [error, setError] = useState<string | null>(null)

  const commit = () => {
    if (text.trim() === initial.trim()) return setError(null)
    const r = parse(text)
    if (!r.ok) return setError(r.message)
    setError(null)
    onCommit(r.value)
  }

  return (
    <div className={compact ? 'contents' : 'py-1'}>
      <div className={cn('flex min-w-0 items-center justify-between', compact ? 'gap-1' : 'gap-3')}>
        <label htmlFor={id} className="relative min-w-0 truncate text-label text-fg-muted">
          {compact && prefix ? (
            <>
              <span aria-hidden="true">{prefix}</span>
              <span className="sr-only">{label}</span>
            </>
          ) : label}
        </label>
        <div
          style={compact ? undefined : { width }}
          className={cn(
            'flex h-7 items-center rounded-sm border bg-well focus-within:border-accent has-disabled:opacity-40',
            compact ? 'min-w-0 flex-1' : 'shrink-0',
            unit && 'pr-2',
            error ? 'border-fault' : 'border-field-line not-focus-within:not-has-disabled:hover:border-fg-subtle',
          )}
        >
          <input
            id={id}
            data-testid={id}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={text}
            placeholder={placeholder}
            aria-invalid={!!error}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') {
                setText(initial)
                setError(null)
              }
            }}
            className={cn('num h-full w-full min-w-0 bg-transparent text-right text-fg outline-none placeholder:text-fg-subtle', compact ? 'px-1' : 'px-2')}
          />
          {unit && <span className="num text-fg-subtle">{unit}</span>}
        </div>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className={cn('text-caption text-fault', compact ? 'col-span-full @min-[200px]:order-last' : 'mt-1 text-right')}>
          {error}
        </p>
      )}
    </div>
  )
}

/** Parses a number (dot or comma decimal) within [min, max]; `step` rounds the result. */
export function numberParser(min: number, max: number, unit: string, step = 0.1) {
  return (text: string): { ok: true; value: number } | { ok: false; message: string } => {
    const v = Number(text.trim().replace(',', '.'))
    if (text.trim() === '' || !Number.isFinite(v)) return { ok: false, message: 'Enter a number' }
    const rounded = Math.round(v / step) * step
    if (rounded < min || rounded > max) return { ok: false, message: `Between ${min} and ${max} ${unit}` }
    return { ok: true, value: Math.round(rounded * 1e6) / 1e6 }
  }
}
