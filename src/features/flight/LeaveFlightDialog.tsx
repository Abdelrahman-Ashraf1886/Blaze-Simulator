import { useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'

export function LeaveFlightDialog({ recording, onKeep, onStop, focusView }: { recording: boolean; onKeep: () => void; onStop: () => void; focusView: () => void }) {
  const keep = useRef<HTMLButtonElement>(null)
  const returning = useRef(false)
  const keepFlying = () => {
    returning.current = true
    onKeep()
  }
  return <Dialog open onOpenChange={(open) => { if (!open) keepFlying() }}>
    <DialogContent title="Stop this flight?"
      description={'Leaving this page ends the flight.' + (recording ? ' The recording is saved up to this point.' : '')}
      onOpenAutoFocus={(event) => { event.preventDefault(); keep.current?.focus() }}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        if (returning.current) focusView()
      }}>
      <div data-testid="leave-flight" className="flex justify-end gap-2">
        <Button onClick={onStop}>Stop and leave</Button>
        <Button ref={keep} variant="primary" onClick={keepFlying}>Keep flying</Button>
      </div>
    </DialogContent>
  </Dialog>
}
