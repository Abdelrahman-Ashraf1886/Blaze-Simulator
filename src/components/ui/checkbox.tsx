import { cva } from 'class-variance-authority'
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

const checkbox = cva('size-3.5 shrink-0 appearance-none rounded-[2px] border border-field-line bg-well accent-accent checked:appearance-auto indeterminate:appearance-auto forced-colors:appearance-auto')
const label = cva('flex min-h-6 items-center gap-2 has-disabled:opacity-40')

type CheckboxProps = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'children'> & {
  children: ReactNode
  labelClassName?: string
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(
  function Checkbox({ children, className, labelClassName, ...props }, ref) {
    return (
      <label className={cn(label(), labelClassName)}>
        <input ref={ref} type="checkbox" className={cn(checkbox(), className)} {...props} />
        {children}
      </label>
    )
  },
)
