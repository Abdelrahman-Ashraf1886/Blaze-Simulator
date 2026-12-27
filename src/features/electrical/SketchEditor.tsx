import { Download, FolderOpen, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { BenchBoard, PinWire } from '../../../electron/ipc/contract'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog'
import type { BenchIndex } from '@/domain/pins'
import { newSketch, pinDefinitions, sketchName, withPins } from '@/domain/sketch'
import { getApi } from '@/services/api'
import { useAssembly } from '../workshop/assembly-store'
import { setSketch } from './wiring-ops'

/** The board's Arduino sketch: open, write and export. Blaze does not compile or run it. */
export function SketchEditor({ board, index, wires, onClose }: { board: BenchBoard; index: BenchIndex; wires: readonly PinWire[]; onClose: () => void }) {
  const definitions = pinDefinitions(index, board.id, wires)
  const saved = board.sketch ?? newSketch(definitions)
  const [text, setText] = useState(saved)
  const [status, setStatus] = useState<string | null>(null)
  const [opened, setOpened] = useState<string | null>(null)
  // Undo and other edits outside the box replace its text.
  const [seen, setSeen] = useState(saved)
  if (board.sketch !== undefined && board.sketch !== seen) {
    setSeen(board.sketch)
    setText(board.sketch)
  }
  const save = (next: string) => {
    if (next === board.sketch) return
    setSeen(next)
    useAssembly.getState().edit(`Edit the sketch of ${board.name}`, (d) => setSketch(d, board.id, next))
  }
  // Typing is saved after a pause, and when the editor closes.
  const latest = useRef({ text, save })
  useEffect(() => { latest.current = { text, save } })
  useEffect(() => {
    if (text === saved) return
    const timer = setTimeout(() => latest.current.save(text), 800)
    return () => clearTimeout(timer)
  }, [text, saved])
  useEffect(() => () => {
    const { text, save } = latest.current
    if (board.sketch !== undefined || text !== newSketch(definitions)) save(text)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the editor closes
  }, [])
  const replace = (next: string) => { setText(next); save(next) }
  const open = async () => {
    const result = await getApi().viewport.openSketch()
    if (!result.ok) return setStatus(result.error.message)
    if (!result.data) return
    if (text.trim() && text !== newSketch(definitions)) setOpened(result.data.text)
    else replace(result.data.text)
    setStatus(null)
  }
  const exportSketch = async () => {
    save(text)
    const result = await getApi().viewport.exportSketch({ name: sketchName(board.name), text })
    setStatus(result.ok ? (result.data ? `Exported to ${result.data.path}` : null) : result.error.message)
  }
  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={`Arduino sketch of ${board.name}`} data-testid="sketch-editor">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
        <h2 className="mr-auto text-body font-semibold">{board.name} · Arduino sketch</h2>
        <Button size="sm" onClick={() => void open().catch((e: unknown) => setStatus(String(e)))}><FolderOpen /> Open .ino</Button>
        <Button size="sm" onClick={() => replace(withPins(text, definitions))}>Update pins from wiring</Button>
        <Button size="sm" onClick={() => void exportSketch().catch((e: unknown) => setStatus(String(e)))}><Download /> Export .ino</Button>
        <Button size="sm" variant="ghost" aria-label="Close the sketch" onClick={onClose}><X /></Button>
      </header>
      <textarea aria-label="Sketch" spellCheck={false} maxLength={200_000} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => save(text)}
        className="num min-h-0 flex-1 resize-none bg-well px-3 py-2 text-label leading-relaxed text-fg outline-offset-[-2px]" />
      <p className="shrink-0 border-t border-line px-3 py-1.5 text-label text-fg-muted" role="status">{status ?? 'Saved with the project. Compile and upload it with the Arduino IDE.'}</p>
      {opened !== null && <Dialog open onOpenChange={(o) => !o && setOpened(null)}>
        <DialogContent title="Replace this sketch?" description="The opened file replaces the sketch of this board. You can undo it.">
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button variant="primary" onClick={() => { replace(opened); setOpened(null) }}>Replace sketch</Button>
          </div>
        </DialogContent>
      </Dialog>}
    </section>
  )
}
