import { DEVICE_BUTTONS } from './device-buttons'
import { Checkbox } from '@/components/ui/checkbox'
import { HelpTip } from '@/components/ui/help-tip'

export function DeviceButtonControls({ enabled, onChange, compact = false }: {
  enabled: boolean; onChange: (enabled: boolean) => void; compact?: boolean
}) {
  const mapping = Object.values(DEVICE_BUTTONS).map(({ name, label }) => `${name} → ${label}`).join(' · ')
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Checkbox checked={enabled} onChange={(event) => onChange(event.currentTarget.checked)}>
        PlayStation flight buttons
      </Checkbox>
      {compact ? <HelpTip topic="PlayStation flight buttons">{mapping}</HelpTip> : <span className="text-fg-muted">{mapping}</span>}
    </div>
  )
}
