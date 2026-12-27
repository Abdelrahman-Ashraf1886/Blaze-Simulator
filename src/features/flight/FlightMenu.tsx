import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useFullScreen } from '@/lib/use-full-screen'
import { cn } from '@/lib/utils'

/** Everything that is not on screen during a flight starts here. */
export function FlightMenu({ title, description, primary, onRestart, dataShown, onData, endLabel, onEnd, onClose, focusView }: {
  title: string
  description?: string
  primary: { label: string; run: () => void }
  onRestart?: () => void
  dataShown: boolean
  onData: () => void
  endLabel: string
  onEnd: () => void
  onClose: () => void
  focusView: () => void
}) {
  const { fullScreen, toggle } = useFullScreen()
  const first = useRef<HTMLButtonElement>(null)
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent title={title} description={description} onOpenAutoFocus={(event) => { event.preventDefault(); first.current?.focus() }}
      onCloseAutoFocus={(event) => { event.preventDefault(); focusView() }}>
      <div data-testid="flight-menu" className="grid gap-2">
        <Button ref={first} variant="primary" onClick={primary.run}>{primary.label}</Button>
        {onRestart && <Button data-testid="flight-restart" onClick={onRestart}>Restart</Button>}
        <Button onClick={onData}>{dataShown ? 'Hide flight data' : 'Show flight data'}</Button>
        <Button data-testid="flight-stop" onClick={onEnd}>{endLabel}</Button>
        <Button variant="ghost" onClick={toggle}>{fullScreen ? 'Exit full screen' : 'Full screen'}</Button>
      </div>
      <p className="mt-3 text-label text-fg-muted">F1 lists every key.</p>
    </DialogContent>
  </Dialog>
}

export function FlightNotices({ dataShown, children }: { dataShown: boolean; children: ReactNode }) {
  return <div className={cn('pointer-events-none absolute left-0 top-4 z-20 flex flex-col items-center gap-2 px-4', dataShown ? 'right-(--flight-data)' : 'right-0')} data-testid="flight-notices">{children}</div>
}

const tones = { plain: 'text-fg', warn: 'text-warn', fault: 'text-fault' }
export function Notice({ tone = 'plain', className, children }: { tone?: keyof typeof tones; className?: string; children: ReactNode }) {
  return <div role={tone === 'fault' ? 'alert' : 'status'}
    className={cn('w-fit max-w-[640px] whitespace-pre-wrap break-words rounded-sm bg-chrome/85 px-3 py-1.5 text-center text-label', tones[tone], className)}>{children}</div>
}

/** A notice that leaves by itself. Give it a new `key` to show it again. */
export function Flash({ seconds = 6, ...notice }: { seconds?: number; tone?: keyof typeof tones; children: ReactNode }) {
  const [shown, setShown] = useState(true)
  useEffect(() => {
    const timer = setTimeout(() => setShown(false), seconds * 1000)
    return () => clearTimeout(timer)
  }, [seconds])
  return shown && <Notice {...notice} />
}
