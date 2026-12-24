import { CircleCheck, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function ReadyLine({ ok, children, detail, testId }: {
  ok: boolean
  children: ReactNode
  detail?: string
  testId?: string
}) {
  const Icon = ok ? CircleCheck : TriangleAlert
  return (
    <div data-testid={testId} title={detail} className={cn('relative flex items-start gap-1.5 text-label', ok ? 'text-ok' : 'text-warn')}>
      <Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
      {detail && <span className="sr-only">{detail}</span>}
    </div>
  )
}
