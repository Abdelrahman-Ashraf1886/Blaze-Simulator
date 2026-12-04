import { DEVICE_BUTTONS } from './device-buttons'
import { Checkbox } from '@/components/ui/checkbox'

export function DeviceButtonControls({ enabled, onChange }: { enabled: boolean; onChange: (enabled: boolean) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Checkbox checked={enabled} onChange={(event) => onChange(event.currentTarget.checked)}>
        PlayStation flight buttons
      </Checkbox>
      <span className="text-fg-muted">{Object.values(DEVICE_BUTTONS)
        .map(({ name, label }) => `${name} → ${label}`).join(' · ')}</span>
    </div>
  )
}
