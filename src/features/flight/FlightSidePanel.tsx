import type { ComponentProps, ReactNode } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatBytes } from '@/lib/utils'
import { LiveGraphs } from '../telemetry/LiveGraphs'
import { DebugPanel } from './DebugPanel'

const panelTabs = { recording: 'Recording', debug: 'Debug' } as const
export type FlightPanelTab = keyof typeof panelTabs
export const isFlightPanelTab = (value: unknown): value is FlightPanelTab => typeof value === 'string' && Object.hasOwn(panelTabs, value)

type SidePanelProps = {
  tab: FlightPanelTab
  onTabChange: (tab: FlightPanelTab) => void
  recording: {
    enabled: boolean
    onChange: (enabled: boolean) => void
    runBytes?: number
    totalBytes?: number
    graphs: ComponentProps<typeof LiveGraphs>
  }
  debug: ComponentProps<typeof DebugPanel>
  alerts: ReactNode
}

export function FlightSidePanel({ tab, onTabChange, recording, debug, alerts }: SidePanelProps) {
  return (
    <aside aria-label="Flight data" className="pointer-events-auto relative w-(--flight-data) shrink-0 scroll-pt-16 overflow-y-auto border-l border-line bg-panel/75 px-4 py-3">
      {alerts}
      <Tabs value={tab} onValueChange={(value) => { if (isFlightPanelTab(value)) onTabChange(value) }}>
        <TabsList aria-label="Flight panel" className="sticky top-0 z-10 -mx-4 gap-2 overflow-x-auto bg-panel px-4 pt-1">
          {Object.entries(panelTabs).map(([value, label]) => <TabsTrigger className="mb-0" key={value} value={value}>{label}</TabsTrigger>)}
        </TabsList>
        <TabsContent value="recording" className="space-y-3 pt-3 text-label text-fg-muted">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Checkbox checked={recording.enabled} onChange={(event) => recording.onChange(event.target.checked)}>Record runs</Checkbox>
            <span>This run <span className="num">{formatBytes(recording.runBytes)}</span></span>
            <span>On disk <span className="num">{formatBytes(recording.totalBytes)}</span></span>
          </div>
          {/* The graph cards title themselves with h3. */}
          {tab === 'recording' && <><h2 className="sr-only">Live graphs</h2><LiveGraphs {...recording.graphs} /></>}
        </TabsContent>
        <TabsContent value="debug" className="pt-3"><DebugPanel {...debug} /></TabsContent>
      </Tabs>
    </aside>
  )
}
