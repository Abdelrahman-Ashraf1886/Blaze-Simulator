import { cva } from 'class-variance-authority'
import { forwardRef, type ComponentPropsWithoutRef } from 'react'
import { cn } from '@/lib/utils'

const select = cva(
  'h-7 min-w-0 rounded-sm border border-line-strong bg-chrome px-2 text-label text-fg enabled:hover:border-fg-subtle/70 aria-invalid:border-fault disabled:opacity-40',
)

export const Select = forwardRef<HTMLSelectElement, ComponentPropsWithoutRef<'select'>>(
  function Select({ className, ...props }, ref) {
    return <select ref={ref} className={cn(select(), className)} {...props} />
  },
)
