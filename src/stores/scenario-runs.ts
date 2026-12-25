/**
 * Scenario entries, results and the "Run all" progress, per project, until the app closes. Recordings are
 * the permanent copy.
 */
import { create } from 'zustand'
import type { DamageConfig, ScenarioRunOutput } from '../../electron/ipc/contract'
import type { BuiltinScenarioName } from '../../electron/main/engine/protocol'
import type { TuningOverrides } from '../domain/controller-params'
import type { FlightGate } from '../features/flight/readiness'
import { NO_ENTRIES, scenarioRunInput, type BuiltinInfo, type ScenarioEntries } from '../features/scenarios/scenarios'

export type RunState = { status: 'running' } | { status: 'done'; result: ScenarioRunOutput } | { status: 'error'; message: string }
export interface StoredRun { key: string; state: RunState }
export interface Batch { names: BuiltinScenarioName[]; current: number; skipped: number; status: 'running' | 'stopping' | 'stopped' | 'finished' }

/** Everything the engine is sent for this scenario. Null while the build or conditions are not ready. */
export function scenarioRunKey(gate: FlightGate, terrainAssetId: string | undefined, damage: DamageConfig | undefined, tuning: TuningOverrides, info: BuiltinInfo, entries: ScenarioEntries): string | null {
  const input = scenarioRunInput(gate, info, entries, tuning)
  if (!input) return null
  // The height grid is large; its asset ID stands for it.
  return JSON.stringify([input, terrainAssetId, damage, tuning], (name, value: unknown) => name === 'heightsM' ? undefined : value)
}

interface ProjectRuns { runs: Partial<Record<BuiltinScenarioName, StoredRun>>; entries: ScenarioEntries; batch: Batch | null }
const EMPTY: ProjectRuns = { runs: {}, entries: NO_ENTRIES, batch: null }

interface ScenarioRunsState {
  projects: Record<string, ProjectRuns>
  setEntries(projectId: string, patch: Partial<ScenarioEntries>): void
  setRun(projectId: string, name: BuiltinScenarioName, run: StoredRun): void
  /** Runs one after the other. After stop(), the current one finishes and the rest never start. */
  runBatch(projectId: string, names: BuiltinScenarioName[], skipped: number, runOne: (name: BuiltinScenarioName) => Promise<void>): Promise<void>
  stop(projectId: string): void
}

/** All projects share one engine. */
export const scenariosBusy = (s: Pick<ScenarioRunsState, 'projects'>) => Object.values(s.projects).some((p) =>
  p.batch?.status === 'running' || p.batch?.status === 'stopping' || Object.values(p.runs).some((r) => r.state.status === 'running'))

export function createScenarioRunsStore() {
  return create<ScenarioRunsState>((set, get) => {
    const update = (projectId: string, change: (p: ProjectRuns) => Partial<ProjectRuns>) => set((s) => {
      const project = s.projects[projectId] ?? EMPTY
      return { projects: { ...s.projects, [projectId]: { ...project, ...change(project) } } }
    })
    const updateBatch = (projectId: string, patch: Partial<Batch>) => update(projectId, (p) => ({ batch: p.batch && { ...p.batch, ...patch } }))
    return {
      projects: {},
      setEntries: (projectId, patch) => update(projectId, (p) => ({ entries: { ...p.entries, ...patch } })),
      setRun: (projectId, name, run) => update(projectId, (p) => ({ runs: { ...p.runs, [name]: run } })),
      async runBatch(projectId, names, skipped, runOne) {
        if (scenariosBusy(get())) return
        update(projectId, (p) => {
          const runs = { ...p.runs }
          for (const name of names) delete runs[name]
          return { runs, batch: { names, current: 0, skipped, status: 'running' } }
        })
        for (const [i, name] of names.entries()) {
          if (get().projects[projectId]!.batch!.status !== 'running') break
          try {
            await runOne(name)
          } catch (e) {
            get().setRun(projectId, name, { key: '', state: { status: 'error', message: (e as Error).message } })
          }
          updateBatch(projectId, { current: i + 1 })
        }
        updateBatch(projectId, { status: get().projects[projectId]!.batch!.current === names.length ? 'finished' : 'stopped' })
      },
      stop(projectId) {
        if (get().projects[projectId]?.batch?.status === 'running') updateBatch(projectId, { status: 'stopping' })
      },
    }
  })
}

export const useScenarioRuns = createScenarioRunsStore()
