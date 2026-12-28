import { useEffect, useState } from 'react'
import type { CalibrationDraft } from './calibration-draft'
import { gamepads } from './device-input'
import { createStepCapture, movementFor, MOVEMENTS } from './guided-steps'
import type { StickMode } from './playstation-capture'

type Capture = ReturnType<typeof createStepCapture>
type Update = ReturnType<Capture['update']>
type Progress = Extract<Update, { step: number }>

export function useGuidedSetup(connection: number, onCapture: (draft: CalibrationDraft) => void) {
  const [session, setSession] = useState<{ capture: Capture; mode: StickMode } | null>(null)
  const [progress, setProgress] = useState<Progress>({ status: 'move', step: 0 })
  const [measured, setMeasured] = useState(false)

  useEffect(() => {
    if (!session) return
    let frame: number
    const tick = (now: number) => {
      const sample = gamepads.getDevices().find((item) => item.connection === connection)
      const next = session.capture.update(sample, now)
      if (next.status === 'cancelled' || next.status === 'done') {
        setSession(null)
        if (next.status === 'done') {
          onCapture(next.draft)
          setMeasured(true)
        }
        return
      }
      setProgress((previous) => previous.status === next.status && previous.step === next.step ? previous : next)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [connection, onCapture, session])

  return {
    active: Boolean(session),
    guidance: session ? movementFor(session.mode, progress.step) : null,
    progress,
    measured,
    start(mode: StickMode, draft: CalibrationDraft) {
      const sample = gamepads.getDevices().find((item) => item.connection === connection)
      if (!sample) return
      setMeasured(false)
      setProgress({ status: 'move', step: 0 })
      setSession({ capture: createStepCapture(sample, mode, draft), mode })
    },
    back() {
      if (!session) return
      setProgress({ status: 'move', step: session.capture.back() })
    },
    cancel: () => setSession(null),
    clearResult: () => setMeasured(false),
  }
}

export const GUIDED_STEP_COUNT = MOVEMENTS.length + 1

