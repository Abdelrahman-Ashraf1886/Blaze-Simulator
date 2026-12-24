import * as Popover from '@radix-ui/react-popover'
import { cva } from 'class-variance-authority'
import { CircleHelp } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

const trigger = cva(
  'inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-muted hover:bg-hover hover:text-fg',
)
export const helpTipContent = cva(
  'z-50 max-w-[320px] w-[min(320px,var(--radix-popover-content-available-width))] rounded-sm border border-line-strong bg-raised p-2.5 text-label text-fg-muted motion-safe:animate-pop-in',
)

export function HelpTip({ topic, children, className }: { topic: string; children: ReactNode; className?: string }) {
  return (
    <Popover.Root>
      <Popover.Trigger type="button" aria-label={`Help: ${topic}`} className={cn(trigger(), className)}>
        <CircleHelp className="size-3.5" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label={topic} className={helpTipContent()} sideOffset={5} collisionPadding={8}>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
