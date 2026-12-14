import { cva } from 'class-variance-authority'
import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@/lib/utils'

const toolButton = cva(
  'inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-fg-muted hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-4',
)
const segmented = cva('flex rounded-[var(--radius-sm)] border border-line-strong p-px')
const segmentButton = cva('h-6 rounded-[2px] px-2 text-label font-medium', {
  variants: {
    pressed: {
      true: 'bg-hover text-accent',
      false: 'text-fg-muted hover:text-fg',
    },
  },
})
const toolbarGroup = cva('flex shrink-0 items-center gap-1.5 border-l border-line pl-2 first:border-l-0 first:pl-0')

export function ToolButton({
  label,
  pressed,
  disabled,
  onClick,
  className,
  children,
}: {
  label: string
  className?: string
  pressed?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn(toolButton(), className, pressed && 'bg-hover text-accent hover:text-accent')}
    >
      {children}
    </button>
  )
}

export function Segmented({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className={cn(segmented(), className)}>
      {children}
    </div>
  )
}

export function SegmentButton({
  pressed,
  onClick,
  title,
  className,
  children,
}: {
  pressed: boolean
  onClick: () => void
  title?: string
  className?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      title={title}
      onClick={onClick}
      className={cn(segmentButton({ pressed }), className)}
    >
      {children}
    </button>
  )
}

export function ToolbarGroup({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn(toolbarGroup(), className)} {...props} />
}
