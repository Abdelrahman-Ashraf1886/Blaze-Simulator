/**
 * Edits to a project's wiring. Pure: each returns a new document (or the same one
 * when nothing changes), so every edit is one undo step in the assembly store.
 */
import type { AssemblyDocument, BenchBoard, PinEnd, PinWire, Wire, WireEnd } from '../../../electron/ipc/contract'
import { autoWire, type WiringPart } from '../../domain/wiring'

export function addWire(doc: AssemblyDocument, from: WireEnd, to: WireEnd, id: string = crypto.randomUUID()): AssemblyDocument {
  const exists = (doc.wires ?? []).some(
    (w) =>
      (w.from.partId === from.partId && w.from.port === from.port && w.to.partId === to.partId && w.to.port === to.port) ||
      (w.from.partId === to.partId && w.from.port === to.port && w.to.partId === from.partId && w.to.port === from.port),
  )
  if (exists) return doc
  return { ...doc, wires: [...(doc.wires ?? []), { id, from, to, gaugeAwg: null, lengthMm: null, color: null }] }
}

export function removeWire(doc: AssemblyDocument, id: string): AssemblyDocument {
  return { ...doc, wires: (doc.wires ?? []).filter((w) => w.id !== id) }
}

export function updateWire(doc: AssemblyDocument, id: string, patch: Partial<Omit<Wire, 'id'>>): AssemblyDocument {
  return { ...doc, wires: (doc.wires ?? []).map((w) => (w.id === id ? { ...w, ...patch } : w)) }
}

/** Moves one end of a wire to another port of the same part. */
export function movePort(doc: AssemblyDocument, id: string, end: 'from' | 'to', port: string): AssemblyDocument {
  return { ...doc, wires: (doc.wires ?? []).map((w) => (w.id === id ? { ...w, [end]: { ...w[end], port } } : w)) }
}

export function placeNode(doc: AssemblyDocument, partId: string, x: number, y: number): AssemblyDocument {
  return { ...doc, schematic: { ...doc.schematic, [partId]: { x: Math.round(x), y: Math.round(y) } } }
}

export function addPinWire(doc: AssemblyDocument, from: PinEnd, to: PinEnd, id: string = crypto.randomUUID()): AssemblyDocument {
  const same = (a: PinEnd, b: PinEnd) => a.partId === b.partId && a.pin === b.pin
  const wires = doc.pinWires ?? []
  if (wires.some((w) => (same(w.from, from) && same(w.to, to)) || (same(w.from, to) && same(w.to, from)))) return doc
  return { ...doc, pinWires: [...wires, { id, from, to, color: null }] }
}

export function updatePinWire(doc: AssemblyDocument, id: string, patch: Partial<Pick<PinWire, 'color'>>): AssemblyDocument {
  return { ...doc, pinWires: (doc.pinWires ?? []).map((w) => (w.id === id ? { ...w, ...patch } : w)) }
}

export function removePinWire(doc: AssemblyDocument, id: string): AssemblyDocument {
  return { ...doc, pinWires: (doc.pinWires ?? []).filter((w) => w.id !== id) }
}

export function addBoard(doc: AssemblyDocument, model: BenchBoard['model'], label: string, id: string = crypto.randomUUID()): AssemblyDocument {
  const boards = doc.boards ?? []
  let n = 1
  while (boards.some((b) => b.name === `${label} ${n}`)) n++
  return { ...doc, boards: [...boards, { id, model, name: `${label} ${n}` }] }
}

/** Removes a bench board with its wires, position and sketch. */
export function removeBoard(doc: AssemblyDocument, id: string): AssemblyDocument {
  return {
    ...doc,
    boards: (doc.boards ?? []).filter((b) => b.id !== id),
    pinWires: (doc.pinWires ?? []).filter((w) => w.from.partId !== id && w.to.partId !== id),
    bench: Object.fromEntries(Object.entries(doc.bench ?? {}).filter(([k]) => k !== id)),
  }
}

export function setSketch(doc: AssemblyDocument, id: string, sketch: string): AssemblyDocument {
  return { ...doc, boards: (doc.boards ?? []).map((b) => (b.id === id ? { ...b, sketch } : b)) }
}

export function placeOnBench(doc: AssemblyDocument, id: string, x: number, y: number): AssemblyDocument {
  return { ...doc, bench: { ...doc.bench, [id]: { x: Math.round(x), y: Math.round(y) } } }
}

/** Replaces all wires with the auto-wired harness. */
export function applyAutoWire(doc: AssemblyDocument, parts: readonly WiringPart[], newId?: () => string): { doc: AssemblyDocument; notes: string[] } {
  const { wires, notes } = autoWire(parts, newId)
  return { doc: { ...doc, wires }, notes }
}
