import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { loadProgress } from './load-progress'

/** Covers the whole window while a flight gets ready. It says nothing about how, except what the user has to do. */
export function FlightLoading({ title, photo, expectedS, stage, done, waitingFor, onCancel, onDone }: {
  title: string
  photo?: string
  expectedS: number
  /** The parts of the load that are finished and the next one to finish, 0–1. The bar stays between them. */
  stage: readonly [reached: number, next: number]
  /** Everything is ready: the bar fills, then `onDone` runs. */
  done: boolean
  /** Something only the user can start, such as their own PX4. */
  waitingFor?: string
  onCancel: () => void
  onDone: () => void
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const opened = useRef(0)
  const [elapsedS, setElapsedS] = useState(0)
  useEffect(() => {
    cancel.current?.focus()
    const started = opened.current = performance.now()
    const timer = setInterval(() => setElapsedS((performance.now() - started) / 1000), 100)
    return () => clearInterval(timer)
  }, [])
  const finish = useEffectEvent(onDone)
  useEffect(() => {
    if (!done) return
    // The full bar and the picture are seen, also when the world loads at once.
    const timer = setTimeout(() => finish(), Math.max(350, 1500 - (performance.now() - opened.current)))
    return () => clearTimeout(timer)
  }, [done])
  const percent = done ? 100 : Math.round(100 * Math.min(stage[1] - 0.01, Math.max(stage[0], loadProgress(elapsedS, expectedS))))
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`Loading ${title}`} data-testid="flight-loading" className="fixed inset-0 z-50 flex flex-col bg-chrome"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onCancel()
        // Cancel is the only control, so focus stays on it.
        if (event.key === 'Tab') event.preventDefault()
      }}>
      <div className="min-h-0 flex-1 overflow-hidden">
        {photo && <img src={photo} alt="" className="h-full w-full object-cover motion-safe:animate-slow-zoom" />}
      </div>
      <div className="shrink-0">
        <div role="progressbar" aria-label="Loading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 bg-well">
          <div className="h-full bg-accent transition-[width] duration-300 ease-out" style={{ width: `${percent}%` }} />
        </div>
        <div className="flex items-center justify-between gap-6 px-8 py-5">
          <div className="min-w-0">
            <p className="truncate text-[26px] font-semibold leading-tight">{title}</p>
            <p role="status" className="mt-1 text-body text-fg-muted">{waitingFor ?? 'Loading…'}</p>
          </div>
          <Button ref={cancel} variant="ghost" onClick={onCancel}>Cancel</Button>
        </div>
      </div>
    </div>, document.body)
}
