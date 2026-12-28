import { useEffect, useRef, useState } from 'react'
import { Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import { HelpTip } from '@/components/ui/help-tip'
import { readInputCalibration, writeInputCalibration } from '@/lib/prefs'
import { stickNames, type Stick } from './calibration'
import { checkAxis, createAxisSweep } from './calibration-draft'
import { gamepads } from './device-input'
import { identifyPlayStation } from './playstation'
import { PlayStationSetup } from './PlayStationSetup'
import { AdvancedCalibration } from './AdvancedCalibration'
import { ControllerView, type ControlId } from './ControllerView'
import { initialDraft, modeDraft, modeForDraft } from './guided-steps'
import { useGuidedSetup } from './use-guided-setup'
import type { InputDevice } from './gamepads'

export function CalibrationPanel({ device }: { device: InputDevice }) {
  const [stored, setStored] = useState(() => readInputCalibration(device.id))
  const incompatible = stored.status === 'saved' && stickNames.some((stick) => stored.calibration[stick].axis >= device.axes.length)
  const [draft, setDraft] = useState(() => initialDraft(device, stored.status === 'saved' && !incompatible ? stored.calibration : undefined))
  const [attempted, setAttempted] = useState(false)
  const [saveMessage, setSaveMessage] = useState<'saved' | 'failed' | null>(null)
  const [sweeping, setSweeping] = useState<Stick | null>(null)
  const sweepRef = useRef<ReturnType<typeof createAxisSweep> | null>(null)
  const [selected, setSelected] = useState<ControlId>('forward')
  const advanced = useRef<HTMLDetailsElement>(null)
  const guided = useGuidedSetup(device.connection, setDraft)
  const mode = modeForDraft(draft)
  const playStation = device.mapping === 'standard' && Boolean(identifyPlayStation(device.id))
  const canGuide = playStation && device.axes.length >= 4
  const { connection } = device
  const currentDevice = () => gamepads.getDevices().find((sample) => sample.connection === connection)

  useEffect(() => {
    if (!sweeping) return
    return gamepads.subscribe(() => {
      const sample = gamepads.getDevices().find((item) => item.connection === connection)
      if (sample) sweepRef.current?.add(sample)
    })
  }, [connection, sweeping])

  function change(stick: Stick, changes: Partial<(typeof draft)[Stick]>) {
    setSaveMessage(null)
    setDraft((previous) => ({ ...previous, [stick]: { ...previous[stick], ...changes } }))
  }

  function applyPreset() {
    setSaveMessage(null)
    setDraft((previous) => modeDraft('2', previous))
  }

  function toggleSweep(stick: Stick, axis: number) {
    const sample = currentDevice()
    if (!sample) return
    if (sweeping === stick) {
      sweepRef.current?.add(sample)
      change(stick, { range: sweepRef.current?.finish() ?? null, trim: null })
      sweepRef.current = null
      setSweeping(null)
    } else {
      const sweep = createAxisSweep(sample, axis)
      sweep.add(sample)
      sweepRef.current = sweep
      setSweeping(stick)
      setSaveMessage(null)
    }
  }

  const checked = {
    forward: checkAxis(draft, 'forward', device.axes.length),
    right: checkAxis(draft, 'right', device.axes.length),
    yawRight: checkAxis(draft, 'yawRight', device.axes.length),
    throttle: checkAxis(draft, 'throttle', device.axes.length),
  }

  function save() {
    setAttempted(true)
    setSaveMessage(null)
    const { forward, right, yawRight, throttle } = checked
    if (!currentDevice() || guided.active || sweeping !== null) return
    if (!forward.binding || !right.binding || !yawRight.binding || !throttle.binding) {
      if (advanced.current) advanced.current.open = true
      return
    }
    guided.clearResult()
    const calibration = { forward: forward.binding, right: right.binding, yawRight: yawRight.binding, throttle: throttle.binding }
    if (writeInputCalibration(device.id, calibration)) {
      setStored({ status: 'saved', calibration })
      setSaveMessage('saved')
    } else {
      setSaveMessage('failed')
    }
  }

  return (
    <Section title="Calibration" className="border-t border-line pt-2"
      actions={
        <HelpTip topic="Calibration">
          <div className="space-y-2">
            {canGuide && <p>Choose a stick mode and start guided setup. Follow the arrows and hold each direction until the next step appears.</p>}
            <p>Under Advanced, choose an axis for each stick. Start a sweep, move to both ends, then finish the sweep. Set trim and check the live preview.</p>
            {device.mapping === 'standard' && !playStation && (
              <p>With the standard gamepad preset, left stick controls yaw and throttle. Right stick controls right and forward. Up and right read positive when reverse is off.</p>
            )}
          </div>
        </HelpTip>
      }>
      {stored.status === 'invalid' && <p role="status" className="mb-3 text-warn">Saved calibration is invalid and was ignored.</p>}
      {stored.status === 'unavailable' && <p role="status" className="mb-3 text-warn">Saved calibration could not be read.</p>}
      {incompatible && <p role="status" className="mb-3 text-warn">Saved calibration uses unavailable axes and was ignored.</p>}
      <div className="space-y-2">
        {canGuide && <PlayStationSetup mode={mode} disabled={sweeping !== null} guided={guided}
          onMode={(next) => { setDraft((previous) => modeDraft(next, previous)); setSaveMessage(null); guided.clearResult() }}
          onStart={(next) => { setSaveMessage(null); guided.start(next, draft) }} />}
        <ControllerView device={device} draft={draft} selected={selected} onSelect={setSelected}
          guidance={guided.guidance} guiding={guided.active} />
      </div>
      <form noValidate onSubmit={(event) => { event.preventDefault(); save() }}>
        <details ref={advanced} className="mt-3 border-t border-line">
          <summary className="cursor-pointer rounded-sm py-2 font-semibold focus-visible:outline-2 focus-visible:outline-accent">Advanced</summary>
          {device.mapping === 'standard' && !playStation && (
            <Button type="button" disabled={sweeping !== null || device.axes.length < 4} onClick={applyPreset}>
              Use standard gamepad preset
            </Button>
          )}
          <AdvancedCalibration device={device} draft={draft} checked={checked} attempted={attempted} sweeping={sweeping}
            guided={guided.active} playStation={playStation} change={change} toggleSweep={toggleSweep}
            currentDevice={currentDevice} onSelect={setSelected} />
        </details>
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3">
          <Button type="submit" variant="primary" disabled={sweeping !== null || guided.active}>Save calibration</Button>
          {saveMessage === 'saved' && <p role="status" className="text-ok">Calibration saved.</p>}
          {saveMessage === 'failed' && <p role="status" className="text-fault">Calibration could not be saved.</p>}
        </div>
      </form>
    </Section>
  )
}
