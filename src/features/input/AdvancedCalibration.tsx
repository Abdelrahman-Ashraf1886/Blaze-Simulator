import { useId } from 'react'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/field'
import { Checkbox } from '@/components/ui/checkbox'
import { Select } from '@/components/ui/select'
import { isAxisSample, readStick, STICKS, stickNames, type Stick } from './calibration'
import { checkAxis, createDraft, type AxisDraft, type CalibrationDraft } from './calibration-draft'
import { PLAYSTATION_AXES } from './playstation'
import type { InputDevice } from './gamepads'

export function AdvancedCalibration({ device, draft, checked, attempted, sweeping, sweepPrompt, guided, playStation,
  change, toggleSweep, currentDevice, onSelect }: {
  device: InputDevice
  draft: CalibrationDraft
  checked: Record<Stick, ReturnType<typeof checkAxis>>
  attempted: boolean
  sweeping: Stick | null
  sweepPrompt: string
  guided: boolean
  playStation: boolean
  change: (stick: Stick, changes: Partial<AxisDraft>) => void
  toggleSweep: (stick: Stick, axis: number) => void
  currentDevice: () => InputDevice | undefined
  onSelect: (stick: Stick) => void
}) {
  const prefix = useId()
  return (
    <div className="grid gap-x-5 @[560px]:grid-cols-2 @[940px]:grid-cols-4">
      {stickNames.map((stick) => {
        const { axis, range, trimMethod, deadZone, reverse } = draft[stick]
        const { binding, errors, trim } = checked[stick]
        const id = `${prefix}-${stick}`
        const showRangeError = attempted || range !== null
        const showTrimError = attempted || trim !== null || trimMethod === 'midpoint'
        const preview = binding ? readStick(device, binding) : null
        return (
          <fieldset key={stick} className="min-w-0 border-t border-line py-3" onFocus={() => onSelect(stick)} aria-labelledby={`${id}-title`}>
            <legend id={`${id}-title`} className="pr-2 font-semibold">{STICKS[stick]}</legend>
            <div className="space-y-3">
              <div>
                <Label htmlFor={`${id}-axis`}>Axis</Label>
                <Select id={`${id}-axis`} className="w-full max-w-64 scroll-mt-20" value={axis ?? ''} disabled={guided || sweeping !== null}
                  aria-invalid={Boolean(errors.axis && (attempted || axis !== null))}
                  aria-describedby={`${id}-axis-error`}
                  onChange={(event) => change(stick, { ...createDraft()[stick], axis: event.target.value === '' ? null : Number(event.target.value) })}>
                  <option value="">Choose an axis</option>
                  {device.axes.map((_, index) => <option key={index} value={index}>{(playStation && PLAYSTATION_AXES[index]) || `Axis ${index}`}</option>)}
                </Select>
                <FieldError id={`${id}-axis-error`} message={attempted || axis !== null ? errors.axis : undefined} />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Button type="button" disabled={guided || (sweeping !== stick && (axis === null || Boolean(errors.axis) || sweeping !== null))}
                    aria-describedby={`${id}-range-error`} onClick={() => { if (axis !== null) toggleSweep(stick, axis) }}>
                    {sweeping === stick ? 'Finish sweep' : 'Start sweep'}
                  </Button>
                  <span className="text-label text-fg-muted">Min <Reading value={range?.min} /> · Max <Reading value={range?.max} /></span>
                </div>
                {sweeping === stick && <p role="status" className="text-warn">{sweepPrompt}</p>}
                <FieldError id={`${id}-range-error`} message={showRangeError ? errors.range : undefined} />
              </div>
              <div>
                {stick === 'throttle' && (
                  <>
                    <Label htmlFor={`${id}-trim-method`}>Does throttle self-centre?</Label>
                    <Select id={`${id}-trim-method`} className="w-full max-w-64 scroll-mt-20" value={trimMethod}
                      aria-invalid={showTrimError && Boolean(errors.trim)} aria-describedby={`${id}-trim-error`}
                      disabled={guided || sweeping !== null}
                      onChange={(event) => {
                        const value = event.target.value
                        if (value === '' || value === 'centre' || value === 'midpoint') change(stick, { trimMethod: value, trim: null })
                      }}>
                      <option value="">{trimMethod === '' && trim !== null ? 'Keep saved trim' : 'Choose how to set trim'}</option>
                      <option value="centre">Yes, capture centre</option>
                      <option value="midpoint">No, use measured midpoint</option>
                    </Select>
                  </>
                )}
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  {trimMethod === 'centre' && (
                    <Button type="button" disabled={guided || sweeping !== null || !range || Boolean(errors.range || errors.axis)}
                      aria-describedby={`${id}-trim-error`} onClick={() => {
                        const sample = axis === null ? undefined : currentDevice()?.axes[axis]
                        change(stick, { trim: isAxisSample(sample) ? sample : null })
                      }}>Capture centre</Button>
                  )}
                  <span className="text-label text-fg-muted">Trim <Reading value={trim} /></span>
                </div>
                <FieldError id={`${id}-trim-error`} message={showTrimError ? errors.trim : undefined} />
              </div>
              <div>
                <Label htmlFor={`${id}-dead-zone`}>Dead zone (optional)</Label>
                <Input id={`${id}-dead-zone`} size="sm" className="num w-28 max-w-full scroll-mt-20" inputMode="decimal" value={deadZone} disabled={guided}
                  aria-invalid={Boolean(errors.deadZone)} aria-describedby={`${id}-dead-zone-error`}
                  onChange={(event) => change(stick, { deadZone: event.target.value })} />
                <FieldError id={`${id}-dead-zone-error`} message={errors.deadZone} />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <Checkbox labelClassName="text-fg-muted" checked={reverse} disabled={guided} onChange={(event) => change(stick, { reverse: event.target.checked })}>
                  Reverse
                </Checkbox>
                <p className="text-label text-fg-muted">Live preview <Reading value={preview} /></p>
              </div>
            </div>
          </fieldset>
        )
      })}
    </div>
  )
}

function FieldError({ id, message }: { id: string; message?: string }) {
  return <p id={id} className="text-label text-fault">{message}</p>
}

function Reading({ value }: { value?: number | null }) {
  return <span className="num text-fg">{value == null ? '—' : value.toFixed(3)}</span>
}
