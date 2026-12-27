import { create } from 'zustand'
import type { AeroRunResult } from '../../../electron/ipc/contract'
import { readPref, writePref } from '@/lib/prefs'
import type { AeroDesign } from '../analysis/aero-design'

/** The last ML run behind the workshop's drag notes, and whether the notes are shown. */
interface DragNotesState {
  enabled: boolean
  setEnabled(on: boolean): void
  status: 'idle' | 'running' | 'ready' | 'error'
  error: string | null
  /** The design file the shown result was made from (JSON), so a changed build is re-run. */
  json: string | null
  design: AeroDesign | null
  result: AeroRunResult | null
  at: Date | null
  run(design: AeroDesign, json: string): Promise<void>
}

let seq = 0

export const useDragNotes = create<DragNotesState>((set) => ({
  enabled: readPref('workshop.dragNotes', false),
  setEnabled(enabled) {
    writePref('workshop.dragNotes', enabled)
    set({ enabled })
  },
  status: 'idle',
  error: null,
  json: null,
  design: null,
  result: null,
  at: null,
  async run(design, json) {
    const api = window.api?.analysis
    if (!api) return set({ status: 'error', error: 'Drag notes need the desktop app (the ML model runs in Python).' })
    const mine = ++seq
    set({ status: 'running', error: null })
    const r = await api.runAero({ design: json })
    if (mine !== seq) return                           // a newer build was sent meanwhile
    if (!r.ok) return set({ status: 'error', error: r.error.message, json })
    set({ status: 'ready', result: r.data, design, json, at: new Date() })
  },
}))
