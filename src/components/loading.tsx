import { LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** A turning ring beside what is loading. The words carry the meaning; the ring stands still with reduced motion. */
export function Loading({ children = 'Loading…', className }: { children?: ReactNode; className?: string }) {
  return (
    <span role="status" className={cn('flex items-center gap-2', className)}>
      <LoaderCircle className="size-4 shrink-0 text-accent motion-safe:animate-spin" strokeWidth={1.75} aria-hidden />
      {children}
    </span>
  )
}

/** The same, centred, for a page that has nothing else to show yet. */
export function LoadingPage({ children }: { children?: ReactNode }) {
  return <div className="grid h-[60vh] max-h-full min-h-40 place-items-center px-6 text-body text-fg-muted"><Loading>{children}</Loading></div>
}
