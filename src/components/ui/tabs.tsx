import * as TabsPrimitive from '@radix-ui/react-tabs'
import { cva } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

const list = cva('flex items-center gap-3 border-b border-line')
const trigger = cva(
  '-mb-px h-8 shrink-0 whitespace-nowrap border-b border-transparent px-1 text-label font-medium text-fg-muted enabled:hover:text-fg data-[state=active]:border-accent data-[state=active]:text-accent disabled:opacity-40',
)
const content = cva('min-w-0')

export const Tabs = TabsPrimitive.Root

export function TabsList({ className, ...props }: ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List className={cn(list(), className)} {...props} />
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof TabsPrimitive.Trigger>) {
  return <TabsPrimitive.Trigger className={cn(trigger(), className)} {...props} />
}

export function TabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content className={cn(content(), className)} {...props} />
}
