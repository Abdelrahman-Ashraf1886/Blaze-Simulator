import { create } from 'zustand'
import type { Card, Reply } from '@/assistant/answer'
import { answer } from '@/assistant/answer'
import type { BuildContext } from '@/assistant/build-report'
import { askLocalModel } from '@/assistant/local-model'
import { REFUSAL, scopeOf } from '@/assistant/scope'
import { useAssets } from '@/features/workshop/asset-store'
import { useAssembly } from '@/features/workshop/assembly-store'
import { readPref, writePref } from '@/lib/prefs'
import { getApi, unwrap } from '@/services/api'
import { useComponents } from '@/stores/components'
import { useProjects } from '@/stores/projects'

/** The built-in assistant, which needs no AI model. */
export const BUILT_IN = 'built-in'
const MODEL_PREF = 'assistant.model'

export interface ChatMessage {
  id: number
  from: 'user' | 'assistant'
  text: string
  cards?: Card[]
  chips?: string[]
  /** Project the cards are about, for their links. */
  projectId?: string
  model?: string
  error?: boolean
}

interface ChatState {
  messages: ChatMessage[]
  busy: boolean
  model: string
  localModels: string[]
  setModel(model: string): void
  findModels(): Promise<void>
  ask(text: string): Promise<void>
  stop(): void
  clear(): void
}

/** The open project as the assistant sees it, with edits that are not saved yet. */
export async function openBuild(): Promise<BuildContext | null> {
  const api = getApi()
  if (!useComponents.getState().components.length) await useComponents.getState().load()
  const { currentId, projects } = useProjects.getState()
  const project = projects.find((p) => p.id === currentId)
  if (!project) return null
  await useAssets.getState().load()
  const open = useAssembly.getState()
  const [doc, runs] = await Promise.all([
    open.projectId === project.id && open.doc ? open.doc : api.assembly.load(project.id).then(unwrap),
    api.runs.list?.(project.id).then(unwrap) ?? [],
  ])
  return {
    projectId: project.id, projectName: project.name, frameType: project.frameType, doc, runs,
    components: Object.fromEntries(useComponents.getState().components.map((c) => [c.id, c])),
    assets: useAssets.getState().assets, balanceTolerance: readPref('workshop.balanceTolerance', 10),
  }
}

let nextId = 1
let turn = 0

export const useChat = create<ChatState>()((set, get) => ({
  messages: [],
  busy: false,
  model: readPref(MODEL_PREF, BUILT_IN),
  localModels: [],
  setModel(model) {
    writePref(MODEL_PREF, model)
    set({ model })
  },
  async findModels() {
    const res = await getApi().assistant.models()
    const localModels = res.ok ? res.data.models : []
    // A model that is gone would fail on every question.
    set((s) => ({ localModels, model: s.model === BUILT_IN || localModels.includes(s.model) ? s.model : BUILT_IN }))
  },
  async ask(raw) {
    const text = raw.trim()
    if (!text || get().busy) return
    const mine = ++turn
    const { model, messages } = get()
    const followsAnswer = messages.some((m) => m.from === 'assistant' && !m.error)
    set({ busy: true, messages: [...messages, { id: nextId++, from: 'user', text }] })
    const say = (m: Omit<ChatMessage, 'id' | 'from'>) => mine === turn && set((s) => ({ busy: false, messages: [...s.messages, { id: nextId++, from: 'assistant', ...m }] }))
    try {
      const ctx = await openBuild()
      const components = Object.fromEntries(useComponents.getState().components.map((c) => [c.id, c]))
      const projectId = ctx?.projectId
      if (model === BUILT_IN) {
        const reply: Reply = await answer(ctx, text, { followsAnswer, components })
        say({ ...reply, projectId })
        return
      }
      const scope = scopeOf(text, { followsAnswer, names: [...Object.values(components).map((c) => c.name), ...(ctx?.doc.parts.map((p) => p.name) ?? [])] })
      if (scope !== 'in') {
        say({ text: REFUSAL[scope] })
        return
      }
      const history = [...messages.filter((m) => !m.error), { from: 'user' as const, text }].map((m) => ({ role: m.from, content: m.text }))
      const reply = await askLocalModel(ctx, model, history, async (input) => {
        if (mine !== turn) throw new Error('Stopped.')
        return unwrap(await getApi().assistant.chat(input))
      })
      say({ text: reply.text, model })
    } catch (e) {
      say({ text: (e as Error).message, error: true })
    }
  },
  stop() {
    turn++
    void getApi().assistant.cancel()
    set((s) => ({ busy: false, messages: [...s.messages, { id: nextId++, from: 'assistant', text: 'Stopped.', error: true }] }))
  },
  clear() {
    turn++
    set({ messages: [], busy: false })
  },
}))
