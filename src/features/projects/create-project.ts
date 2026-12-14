import type { DesktopApi, FrameType, Project } from '../../../electron/ipc/contract'
import { getApi, unwrap } from '../../services/api'
import { useProjects, type ProjectsState } from '../../stores/projects'
import { DRONE_PRESETS } from './preset-definitions'

type Dependencies = { api: () => DesktopApi; projects: Pick<ProjectsState, 'create' | 'remove'> }

async function createFromPreset(name: string, presetId: string, { api, projects }: Dependencies): Promise<Project> {
  const preset = DRONE_PRESETS.find((p) => p.id === presetId)!
  const { presetAssembly } = await import('./presets')
  const project = await projects.create({ name, frameType: preset.frameType })
  try {
    const desktop = api()
    const { projectId, revision, updatedAt, ...base } = unwrap(await desktop.assembly.load(project.id))
    void updatedAt
    const components = Object.fromEntries(unwrap(await desktop.components.list()).map((c) => [c.id, c]))
    unwrap(await desktop.assembly.save({ ...presetAssembly(preset, base, components), projectId, baseRevision: revision }))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    try {
      await projects.remove(project.id)
    } catch {
      throw new Error(`The preset's parts could not be added: ${message}. An empty project named “${project.name}” was left; delete it from Projects.`, { cause: err })
    }
    throw new Error(`The preset's parts could not be added, so the project was not created: ${message}`, { cause: err })
  }
  return project
}

export async function createProject(
  { name, frameType, presetId }: { name: string; frameType: FrameType; presetId: string | null },
  deps: Dependencies = { api: getApi, projects: useProjects.getState() },
): Promise<Project> {
  if (presetId === null) return deps.projects.create({ name, frameType })
  return createFromPreset(name, presetId, deps)
}
