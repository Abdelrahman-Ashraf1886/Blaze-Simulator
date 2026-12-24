import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export const fieldClass = 'h-7 min-w-0 rounded-sm border border-field-line bg-well px-2 text-label text-fg placeholder:text-fg-subtle enabled:hover:border-fg-subtle focus:border-accent focus:outline-none aria-invalid:border-fault disabled:opacity-40'

type InputProps = Omit<ComponentProps<'input'>, 'size'> & { size?: 'sm' | 'md' }

export function Input({ className, size = 'md', ...props }: InputProps) {
  return (
    <input
      className={cn(fieldClass, 'w-full', size === 'md' && 'h-8 px-2.5 text-body', className)}
      {...props}
    />
  )
}

export function Label({ className, ...props }: ComponentProps<'label'>) {
  return <label className={cn('mb-1.5 block text-label font-medium text-fg-muted', className)} {...props} />
}
