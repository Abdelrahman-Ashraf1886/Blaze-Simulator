import { Code, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { BENCH_BOARDS, WIRE_COLORS, type AssemblyDocument, type BenchBoardModel, type PinEnd, type PinWire, type WireColor } from '../../../electron/ipc/contract'
import { EmptyState, Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { BOARDS, type Board } from '@/domain/boards'
import { join, type BenchIndex, type BenchPart } from '@/domain/pins'
import { useAssembly } from '../workshop/assembly-store'
import { CONTACT_CAUTION, voltsText, type BenchSelection } from './WiringBench'
import { addBoard, addPinWire, addWire, removeBoard, removePinWire, updatePinWire } from './wiring-ops'

const edit = (label: string, recipe: (d: AssemblyDocument) => AssemblyDocument) => useAssembly.getState().edit(label, recipe)

/** Joins two contacts as one undo step. Returns what to tell the user, if anything. */
export function joinContacts(index: BenchIndex, doc: AssemblyDocument, from: PinEnd, to: PinEnd): { done: boolean; message: string | null } {
  const result = join(index, from, to, doc.wires)
  if (result.type === 'refused') return { done: false, message: result.reason }
  const label = `Connect ${index.label(from)} to ${index.label(to)}`
  if (result.type === 'cable') edit(label, (d) => addWire(d, result.from, result.to))
  else {
    const same = (a: PinEnd, b: PinEnd) => a.partId === b.partId && index.pin(a)?.id === index.pin(b)?.id
    const exists = doc.pinWires?.some((w) => (same(w.from, from) && same(w.to, to)) || (same(w.from, to) && same(w.to, from)))
    if (!exists) edit(label, (d) => addPinWire(d, result.from, result.to))
  }
  return { done: true, message: result.type === 'pin' ? (result.problem?.message ?? null) : null }
}

export function BoardShelf({ onAdded }: { onAdded: (id: string) => void }) {
  const [model, setModel] = useState<BenchBoardModel>('arduino-uno-r3')
  return (
    <Section title="Microcontrollers" testId="bench-boards">
      <div className="flex gap-2">
        <Select aria-label="Microcontroller" className="min-w-0 flex-1" value={model} onChange={(e) => setModel(e.target.value as BenchBoardModel)}>
          {BENCH_BOARDS.map((id) => <option key={id} value={id}>{BOARDS[id].name}</option>)}
        </Select>
        <Button size="sm" onClick={() => {
          const id = crypto.randomUUID()
          edit(`Add ${BOARDS[model].name}`, (d) => addBoard(d, model, BOARDS[model].name, id))
          onAdded(id)
        }}>Add</Button>
      </div>
      <p className="mt-1.5 text-label text-fg-subtle">A microcontroller is on the bench only. It adds no weight to the drone.</p>
    </Section>
  )
}

/** The keyboard route to a wire between two contacts (WCAG 2.1.1). */
export function JoinContacts({ doc, index, parts, start, onJoin }: { doc: AssemblyDocument; index: BenchIndex; parts: readonly BenchPart[]; start: PinEnd | null; onJoin: (from: PinEnd, to: PinEnd) => boolean }) {
  const [ends, setEnds] = useState<{ from: PinEnd; to: PinEnd }>({ from: { partId: '', pin: '' }, to: { partId: '', pin: '' } })
  const from = start ?? ends.from
  const ready = index.pin(from) && index.pin(ends.to)
  const result = ready ? join(index, from, ends.to, doc.wires) : null
  const row = (label: string, end: PinEnd, set: (end: PinEnd) => void) => (
    <div className="flex gap-2">
      <Select aria-label={`${label} part`} className="min-w-0 flex-1" value={end.partId} onChange={(e) => set({ partId: e.target.value, pin: '' })}>
        <option value="">{label}…</option>
        {parts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select>
      <Select aria-label={`${label} contact`} className="min-w-0 flex-1" value={end.pin} disabled={!end.partId} onChange={(e) => set({ ...end, pin: e.target.value })}>
        <option value="">Contact…</option>
        {index.pins(end.partId).filter((p) => p.role !== 'none').map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
      </Select>
    </div>
  )
  return (
    <Section title="Join two contacts" testId="join-contacts" collapsible defaultOpen={false} persistKey="electrical.join">
      <div className="space-y-2">
        {row('From', from, (next) => setEnds({ ...ends, from: next }))}
        {row('To', ends.to, (next) => setEnds({ ...ends, to: next }))}
        {[from, ends.to].some((end) => index.pin(end)?.notVerified.length) && <p className="text-label text-warn">{CONTACT_CAUTION}</p>}
        {result?.type === 'refused' && <p className="text-label text-warn">{result.reason}</p>}
        {result?.type === 'pin' && result.problem && <p className="text-label text-warn">{result.problem.message}</p>}
        <Button size="sm" disabledReason={!ready ? 'Choose two contacts.' : result?.type === 'refused' ? result.reason : null}
          onClick={() => { if (onJoin(from, ends.to)) setEnds({ from: { partId: '', pin: '' }, to: { partId: '', pin: '' } }) }}>Connect</Button>
      </div>
    </Section>
  )
}

export function PinWireList({ wires, index, selected, onSelect }: { wires: readonly PinWire[]; index: BenchIndex; selected: string | null; onSelect: (selection: BenchSelection) => void }) {
  if (wires.length === 0) return null
  return (
    <Section title="Single wires" count={wires.length} testId="pin-wires">
      <ul className="border-t border-line pt-1">
        {wires.map((w) => <li key={w.id}>
          <button type="button" data-testid="pin-wire-row" aria-pressed={w.id === selected} onClick={() => onSelect({ kind: 'pin-wire', id: w.id })}
            className={cn('-mx-2 w-[calc(100%+1rem)] rounded-sm px-2 py-1.5 text-left text-label hover:bg-hover', w.id === selected ? 'bg-selected text-fg' : 'text-fg-muted')}>
            {index.label(w.from)} → {index.label(w.to)}
          </button>
        </li>)}
      </ul>
    </Section>
  )
}

export function PinWireInspector({ wire, index, onDone }: { wire?: PinWire; index: BenchIndex; onDone: () => void }) {
  if (!wire) return null
  return (
    <Section title="Wire" testId="pin-wire-inspector">
      <p className="border-t border-line py-2 text-label">{index.label(wire.from)} → {index.label(wire.to)}</p>
      {[wire.from, wire.to].some((end) => index.pin(end)?.notVerified.length) && <p className="pb-2 text-label text-warn">{CONTACT_CAUTION}</p>}
      <div className="flex items-center gap-2">
        <Select aria-label="Wire colour" className="flex-1" value={wire.color ?? ''}
          onChange={(e) => edit('Set wire colour', (d) => updatePinWire(d, wire.id, { color: (e.target.value || null) as WireColor | null }))}>
          <option value="">Colour by signal</option>
          {WIRE_COLORS.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
        <Button size="sm" variant="danger" onClick={() => { edit('Delete wire', (d) => removePinWire(d, wire.id)); onDone() }}><Trash2 /> Delete wire</Button>
      </div>
    </Section>
  )
}

export function BoardDetails({ part, index, onSketch, onDone }: { part: BenchPart; index: BenchIndex; onSketch: () => void; onDone: () => void }) {
  const pins = index.pins(part.id)
  return <>
    <Section title={part.name} testId="bench-part">
      {!part.part && <div className="flex gap-2 border-t border-line pt-2">
        <Button size="sm" onClick={onSketch}><Code /> Arduino sketch</Button>
        <Button size="sm" variant="danger" onClick={() => { edit(`Remove ${part.name}`, (d) => removeBoard(d, part.id)); onDone() }}><Trash2 /> Remove</Button>
      </div>}
      {!part.board && <p className="border-t border-line py-2 text-label text-fg-subtle">Ports without a confirmed socket match use generic contacts.</p>}
    </Section>
    {part.board?.flightStacks && <FlightSoftware board={part.board} stacks={part.board.flightStacks} />}
    <Section title="Contacts" count={pins.length} collapsible defaultOpen={false} persistKey="electrical.contacts" testId="bench-contacts">
      <ul className="border-t border-line pt-1 text-label">
        {pins.map((p) => <li key={p.id} className="flex justify-between gap-3 py-0.5">
          <span className="min-w-0 break-words">{p.label}{p.signal !== p.label && <span className="text-fg-subtle"> {p.signal}</span>}
            {p.notVerified.length > 0 && <span className="block text-warn">{CONTACT_CAUTION}</span>}
          </span>
          <span className="num shrink-0 text-fg-muted">{p.role === 'none' ? 'Not used' : voltsText(p)}</span>
        </li>)}
      </ul>
    </Section>
  </>
}

const statusText = { supported: 'Supported', 'not supported': 'Not supported', 'not verified': 'Not verified' } as const

/** What the board can run, each answer with the page it comes from. */
function FlightSoftware({ board, stacks }: { board: Board; stacks: NonNullable<Board['flightStacks']> }) {
  return (
    <Section title="Software for this board" testId="board-software">
      <ul className="border-t border-line pt-1 text-label">
        {Object.entries(stacks).map(([name, { status, detail, source }]) => (
          <li key={name} className="py-1.5">
            <div className="flex justify-between gap-3"><span>{name}</span><span className={status === 'supported' ? 'text-ok' : status === 'not verified' ? 'text-warn' : 'text-fg-muted'}>{statusText[status]}</span></div>
            <p className="text-fg-subtle">{detail} {board.sources[source] && <a className="text-accent hover:underline" href={board.sources[source].url} target="_blank" rel="noreferrer">Source</a>}</p>
          </li>
        ))}
      </ul>
    </Section>
  )
}

export const EmptyBench = () => <div className="pointer-events-none absolute inset-x-0 top-6 text-center"><EmptyState>No electrical parts yet. Add them in the Workshop, or add a microcontroller here.</EmptyState></div>
