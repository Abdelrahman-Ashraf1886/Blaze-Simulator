import { create } from 'zustand'
import type { CreateProjectInput, DesktopApi, Project } from '../../electron/ipc/contract'
import { readPref, writePref } from '../lib/prefs'
import { getApi, unwrap } from '../services/api'

export interface ProjectsState {
  projects: Project[]
  currentId: string | null
  setCurrent(id: string | null): void
  loading: boolean
  error: string | null
  load(): Promise<void>
  create(input: CreateProjectInput): Promise<Project>
  rename(id: string, name: string): Promise<void>
  remove(id: string): Promise<void>
}

export function createProjectsStore(api: () => DesktopApi = getApi) {
  return create<ProjectsState>((set, get) => ({
    projects: [],
    currentId: readPref<string | null>('project.current', null),
    setCurrent(id) {
      writePref('project.current', id)
      set({ currentId: id })
    },
    loading: false,
    error: null,
    async load() {
      set({ loading: true, error: null })
      try {
        const projects = unwrap(await api().projects.list())
        const { currentId, setCurrent } = get()
        if (currentId !== null && !projects.some((p) => p.id === currentId)) setCurrent(null)
        set({ projects, loading: false })
      } catch (e) {
        set({ error: (e as Error).message, loading: false })
      }
    },
    async create(input) {
      const project = unwrap(await api().projects.create(input))
      set({ projects: [project, ...get().projects] })
      return project
    },
    async rename(id, name) {
      const updated = unwrap(await api().projects.rename({ id, name }))
      set({ projects: [updated, ...get().projects.filter((p) => p.id !== id)] })
    },
    async remove(id) {
      unwrap(await api().projects.delete(id))
      if (get().currentId === id) get().setCurrent(null)
      set({ projects: get().projects.filter((p) => p.id !== id) })
    },
  }))
}

export const useProjects = createProjectsStore()
