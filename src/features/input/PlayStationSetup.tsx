import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import type { StickMode } from './playstation-capture'
import { GUIDED_STEP_COUNT, type useGuidedSetup } from './use-guided-setup'

const modeDescriptions: Record<StickMode, string> = {
  '1': 'Left stick turns and moves forward or back. Right stick climbs and moves sideways.',
  '2': 'Left stick climbs and turns. Right stick moves.',
  '3': 'Left stick moves. Right stick climbs and turns.',
  '4': 'Left stick climbs and moves sideways. Right stick turns and moves forward or back.',
}

export function PlayStationSetup({ mode, disabled, onMode, onStart, guided }: {
  mode: StickMode | ''
  disabled: boolean
  onMode: (mode: StickMode) => void
  onStart: (mode: StickMode) => void
  guided: ReturnType<typeof useGuidedSetup>
}) {
  const { guidance, progress, active } = guided
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2">
          PlayStation stick mode
          <Select value={mode} disabled={disabled || active} aria-describedby={mode ? 'playstation-mode-description' : undefined}
            onChange={(event) => onMode(event.target.value as StickMode)}>
            <option value="" disabled>Custom / choose a mode</option>
            <option value="1">Mode 1</option>
            <option value="2">Mode 2</option>
            <option value="3">Mode 3</option>
            <option value="4">Mode 4</option>
          </Select>
        </label>
        {mode && <span id="playstation-mode-description" className="text-fg-muted">{modeDescriptions[mode]}</span>}
        <Button type="button" disabled={!active && (disabled || !mode)}
          onClick={() => { if (active) guided.cancel(); else if (mode) onStart(mode) }}>
          {active ? 'Cancel' : 'Start guided setup'}
        </Button>
        {active && <Button type="button" disabled={progress.step === 0} onClick={guided.back}>Back</Button>}
      </div>
      <div role="status" className="text-fg-muted">
        {active && <>
          <div className="flex flex-wrap items-baseline gap-x-3">
            <strong className="text-xl font-semibold text-fg">{guidance?.label ?? 'Release both sticks'}</strong>
            <span className="text-label">Step {progress.step + 1} of {GUIDED_STEP_COUNT}.</span>
          </div>
          {guidance
            ? <div className="text-base">Move the {guidance.side.toLowerCase()} stick {guidance.direction} and hold.
              {progress.status === 'wrong-axis' && <span className="ml-1 text-warn">Keep the other axes still.</span>}
              {progress.status === 'wrong-direction' && <span className="ml-1 text-warn">Push it {guidance.direction}, the other way.</span>}
            </div>
            : progress.status === 'rest' && 'Measuring centre and rest spread. Keep both sticks released.'}
        </>}
        {guided.measured && 'Measurements ready. Save calibration to use them in flight.'}
      </div>
    </div>
  )
}
