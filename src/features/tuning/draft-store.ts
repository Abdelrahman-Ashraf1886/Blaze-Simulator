import { create } from 'zustand'

export type TuningDraft = Record<string, string>

interface TuningDraftsState {
  drafts: Record<string, TuningDraft>
  set(projectId: string, draft: TuningDraft): void
  clearIfSame(projectId: string, sent: TuningDraft | undefined): void
}

export const useTuningDrafts = create<TuningDraftsState>()((set) => ({
  drafts: {},
  set: (projectId, draft) => set((s) => ({ drafts: { ...s.drafts, [projectId]: draft } })),
  clearIfSame: (projectId, sent) => set((s) => {
    if (sent === undefined || s.drafts[projectId] !== sent) return s
    const drafts = { ...s.drafts }
    delete drafts[projectId]
    return { drafts }
  }),
}))
