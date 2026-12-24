import { cva } from 'class-variance-authority'
import { forwardRef, type ComponentPropsWithoutRef } from 'react'
import { cn } from '@/lib/utils'

const select = cva(
  'select-chevron h-7 min-w-0 appearance-none rounded-sm border border-field-line bg-well pl-2 pr-7 text-label text-fg enabled:hover:border-fg-subtle aria-invalid:border-fault disabled:opacity-40 [&_option]:bg-well [&_option]:text-fg [&_option:disabled]:text-fg-subtle',
)

export const Select = forwardRef<HTMLSelectElement, ComponentPropsWithoutRef<'select'>>(
  function Select({ className, ...props }, ref) {
    return <select ref={ref} className={cn(select(), className)} {...props} />
  },
)
