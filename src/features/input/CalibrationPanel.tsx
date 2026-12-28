import { useCallback, useEffect, useRef, useState } from 'react'
import { Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import { HelpTip } from '@/components/ui/help-tip'
import { readInputCalibration, writeInputCalibration } from '@/lib/prefs'
import { applyGamepadAxisSign } from '../../domain/input-mapping'
import { STICKS, stickNames, type Stick } from './calibration'
import { checkAxis, createAxisSweep, type CalibrationDraft } from './calibration-draft'
import { gamepads } from './device-input'
import { identifyPlayStation } from './playstation'
import { PlayStationSetup } from './PlayStationSetup'
import { AdvancedCalibration } from './AdvancedCalibration'
import { ControllerView, type ControlId } from './ControllerView'
import { axisDirection, createSweepSteps, initialDraft, modeDraft, modeForDraft } from './guided-steps'
import { useGuidedSetup } from './use-guided-setup'
import type { InputDevice } from './gamepads'

function checkDraft(draft: CalibrationDraft, axisCount: number) {
  return {
    forward: checkAxis(draft, 'forward', axisCount),
    right: checkAxis(draft, 'right', axisCount),
    yawRight: checkAxis(draft, 'yawRight', axisCount),
    throttle: checkAxis(draft, 'throttle', axisCount),
  }
}

export function CalibrationPanel({ device }: { device: InputDevice }) {
  const [stored, setStored] = useState(() => readInputCalibration(device.id))
  const incompatible = stored.status === 'saved' && stickNames.some((stick) => stored.calibration[stick].axis >= device.axes.length)
  const [draft, setDraft] = useState(() => initialDraft(device, stored.status === 'saved' && !incompatible ? stored.calibration : undefined))
  const [attempted, setAttempted] = useState(false)
  const [saveMessage, setSaveMessage] = useState<'saved' | 'failed' | null>(null)
  const [sweeping, setSweeping] = useState<Stick | null>(null)
  const [sweepSign, setSweepSign] = useState<number | null>(null)
  const sweepRef = useRef<{ range: ReturnType<typeof createAxisSweep>; steps: ReturnType<typeof createSweepSteps>; axis: number } | null>(null)
  const [selected, setSelected] = useState<ControlId>('forward')
  const advanced = useRef<HTMLDetailsElement>(null)
  const { id: deviceId, axes: { length: axisCount } } = device
  const persist = useCallback((next: CalibrationDraft) => {
    const checks = checkDraft(next, axisCount)
    const { forward, right, yawRight, throttle } = checks
    if (!forward.binding || !right.binding || !yawRight.binding || !throttle.binding) return false
    const calibration = { forward: forward.binding, right: right.binding, yawRight: yawRight.binding, throttle: throttle.binding }
    if (writeInputCalibration(deviceId, calibration)) {
      setStored({ status: 'saved', calibration })
      setSaveMessage('saved')
    } else {
      setSaveMessage('failed')
    }
    return true
  }, [axisCount, deviceId])
  const finishGuided = useCallback((next: CalibrationDraft) => {
    setDraft(next)
    if (!persist(next)) setSaveMessage('failed')
  }, [persist])
  const guided = useGuidedSetup(device.connection, finishGuided)
  const mode = modeForDraft(draft)
  const playStation = device.mapping === 'standard' && Boolean(identifyPlayStation(device.id))
  const canGuide = playStation && device.axes.length >= 4
  const { connection } = device
  const currentDevice = () => gamepads.getDevices().find((sample) => sample.connection === connection)

  useEffect(() => {
    if (!sweeping) return
    // Read every frame: a stick held still sends no new samples, but its rest time still counts.
    let frame: number
    const tick = (now: number) => {
      const sample = gamepads.getDevices().find((item) => item.connection === connection)
      const sweep = sweepRef.current
      if (sample && sweep) {
        sweep.range.add(sample)
        const next = sweep.steps(sample.axes[sweep.axis], now)
        if (next.status === 'done') {
          const range = sweep.range.finish()
          sweepRef.current = null
          setDraft((previous) => ({ ...previous, [sweeping]: { ...previous[sweeping], range, trim: next.trim, trimMethod: 'centre' } }))
          setSweeping(null)
          return
        }
        setSweepSign(next.status === 'move' ? next.sign : null)
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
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
      sweepRef.current?.range.add(sample)
      change(stick, { range: sweepRef.current?.range.finish() ?? null, trim: null })
      sweepRef.current = null
      setSweeping(null)
    } else {
      const range = createAxisSweep(sample, axis)
      range.add(sample)
      const sign = applyGamepadAxisSign(draft[stick].reverse ? -1 : 1, axis, device.mapping)
      sweepRef.current = { range, steps: createSweepSteps(sign), axis }
      setSweepSign(sign)
      setSweeping(stick)
      setSaveMessage(null)
    }
  }

  const checked = checkDraft(draft, axisCount)
  const sweepAxis = sweeping && draft[sweeping].axis
  const sweepGuidance = sweeping && sweepAxis !== null && sweepSign !== null
    ? { stick: sweeping, axis: sweepAxis, rawSign: sweepSign, label: STICKS[sweeping], ...axisDirection(sweepAxis, sweepSign) }
    : null
  const sweepPrompt = !sweepGuidance ? 'Both ends measured. Release the stick to finish.'
    : device.mapping === 'standard' && sweepGuidance.axis < 4
      ? `Move the ${sweepGuidance.side.toLowerCase()} stick fully ${sweepGuidance.direction}.`
      : 'Move the stick to both ends, then release it.'

  function save() {
    setAttempted(true)
    setSaveMessage(null)
    if (!currentDevice() || guided.active || sweeping !== null) return
    if (persist(draft)) guided.clearResult()
    else if (advanced.current) advanced.current.open = true
  }

  return (
    <Section title="Calibration" className="border-t border-line pt-2"
      actions={
        <HelpTip topic="Calibration">
          <div className="space-y-2">
            {canGuide && <p>Choose a stick mode and start guided setup. Follow the arrows and hold each direction until the next step appears. The calibration is saved at the end.</p>}
            <p>Under Advanced, choose an axis for each stick. Start a sweep, move to both ends, then release the stick. The sweep finishes and sets trim by itself. For a stick that does not return to its centre, select Finish sweep.</p>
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
          guidance={guided.guidance ?? sweepGuidance} guiding={guided.active || sweeping !== null} />
      </div>
      <form noValidate onSubmit={(event) => { event.preventDefault(); save() }}>
        <details ref={advanced} className="mt-3 border-t border-line">
          <summary className="cursor-pointer rounded-sm py-2 font-semibold focus-visible:outline-2 focus-visible:outline-accent">Advanced</summary>
          {device.mapping === 'standard' && !playStation && (
            <Button type="button" disabled={sweeping !== null || device.axes.length < 4} onClick={applyPreset}>
              Use standard gamepad preset
            </Button>
          )}
          <AdvancedCalibration device={device} draft={draft} checked={checked} attempted={attempted} sweeping={sweeping} sweepPrompt={sweepPrompt}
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
