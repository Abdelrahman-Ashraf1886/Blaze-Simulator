import * as TabsPrimitive from '@radix-ui/react-tabs'
import { cva } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

const list = cva('flex items-center gap-1 border-b border-line pb-1')
const trigger = cva(
  'h-8 shrink-0 whitespace-nowrap rounded-sm px-2.5 text-label font-medium text-fg-muted enabled:data-[state=inactive]:hover:text-fg data-[state=active]:bg-selected data-[state=active]:text-accent disabled:opacity-40',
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
