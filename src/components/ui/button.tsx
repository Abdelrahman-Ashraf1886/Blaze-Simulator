import * as Popover from '@radix-ui/react-popover'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { useState, type ComponentProps } from 'react'
import { cn } from '@/lib/utils'
import { helpTipContent } from './help-tip'

export const proseLink = 'text-accent underline underline-offset-2'

const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius-sm)] font-medium transition-colors duration-100 disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-3.5 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-accent text-accent-fg hover:bg-accent/85',
        secondary: 'bg-raised text-fg hover:bg-hover in-[[data-radix-popper-content-wrapper]]:bg-hover in-[[data-radix-popper-content-wrapper]]:hover:bg-line-strong',
        ghost: 'text-fg-muted hover:bg-hover hover:text-fg',
        link: 'text-accent underline-offset-2 hover:underline focus:underline',
        danger: 'border border-fault/60 bg-fault/10 text-fault hover:bg-fault/20',
      },
      size: {
        sm: 'h-7 px-2.5 text-label',
        md: 'h-8 px-3 text-body',
        icon: 'size-7',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
)

export function Button({
  className,
  variant,
  size,
  asChild = false,
  disabledReason,
  disabled,
  onClick,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean; disabledReason?: string | null }) {
  const classes = cn(
    buttonVariants({ variant, size: variant === 'link' ? null : size }),
    className,
    'aria-pressed:bg-selected aria-pressed:text-accent aria-pressed:hover:bg-selected aria-pressed:hover:text-accent',
  )
  const [open, setOpen] = useState(false)
  const unavailable = !asChild && disabledReason != null
  if (!unavailable && open) setOpen(false)

  if (asChild) return <Slot {...{ className: classes, disabled, onClick, ...props }} />

  return (
    <Popover.Root open={open} onOpenChange={unavailable ? setOpen : undefined}>
      <Popover.Trigger
        data-state={unavailable ? (open ? 'open' : 'closed') : undefined}
        {...props}
        type={unavailable ? 'button' : props.type}
        disabled={unavailable ? undefined : disabled}
        onClick={unavailable ? undefined : onClick}
        aria-disabled={unavailable ? true : props['aria-disabled']}
        aria-haspopup={unavailable ? 'dialog' : props['aria-haspopup']}
        aria-expanded={unavailable ? open : props['aria-expanded']}
        title={unavailable ? disabledReason : props.title}
        className={cn(classes, unavailable && 'aria-disabled:opacity-40 aria-disabled:cursor-not-allowed')} />
      {unavailable && (
        <Popover.Portal>
          <Popover.Content aria-label="Why this is unavailable" className={helpTipContent()} sideOffset={5} collisionPadding={8}>
            {disabledReason}
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  )
}
