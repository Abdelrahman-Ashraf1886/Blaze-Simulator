import { expect, it, vi } from 'vitest'
import type { DesktopApi, Project } from '../../electron/ipc/contract'
import { createProject } from '../../src/features/projects/create-project'
import { DRONE_PRESETS } from '../../src/features/projects/preset-definitions'

const preset = DRONE_PRESETS[0]!
const project: Project = { id: 'new-project', name: 'Survey', frameType: 'quad-x', createdAt: 'now', updatedAt: 'now' }

function fakeBackend(created = project) {
  const assembly = {
    load: vi.fn<DesktopApi['assembly']['load']>().mockResolvedValue({
      ok: true,
      data: { projectId: created.id, revision: 0, updatedAt: created.updatedAt, frame: preset.frame, motors: {}, parts: [] },
    }),
    save: vi.fn<DesktopApi['assembly']['save']>().mockResolvedValue({ ok: false, error: { code: 'INTERNAL', message: 'disk full' } }),
  }
  const components = { list: vi.fn<DesktopApi['components']['list']>().mockResolvedValue({ ok: true, data: [] }) }
  const api = vi.fn(() => ({ assembly, components }) as unknown as DesktopApi)
  const projects = { create: vi.fn().mockResolvedValue(created), remove: vi.fn().mockResolvedValue(undefined) }
  return { assembly, api, projects }
}

it('returns the project created from a frame', async () => {
  const created: Project = { ...project, frameType: 'hex-x' }
  const deps = fakeBackend(created)

  await expect(createProject({ name: 'Survey', frameType: 'hex-x', presetId: null }, deps)).resolves.toBe(created)
  expect(deps.projects.create).toHaveBeenCalledWith({ name: 'Survey', frameType: 'hex-x' })
  expect(deps.assembly.load).not.toHaveBeenCalled()
  expect(deps.assembly.save).not.toHaveBeenCalled()
})

it('returns the project created from a preset once its parts are saved', async () => {
  const deps = fakeBackend()
  deps.assembly.save.mockResolvedValue({ ok: true, data: { revision: 1, updatedAt: 'now' } })

  await expect(createProject({ name: 'Survey', frameType: 'hex-x', presetId: preset.id }, deps)).resolves.toBe(project)
  expect(deps.assembly.save.mock.calls[0]![0]).toMatchObject({ projectId: project.id, baseRevision: 0 })
  expect(deps.assembly.save.mock.calls[0]![0].parts.length).toBeGreaterThan(0)
  expect(deps.projects.remove).not.toHaveBeenCalled()
})

it('removes the project when its preset cannot be added', async () => {
  const deps = fakeBackend()

  await expect(createProject({ name: 'Survey', frameType: 'hex-x', presetId: preset.id }, deps)).rejects.toMatchObject({
    message: "The preset's parts could not be added, so the project was not created: disk full",
  })
  expect(deps.projects.create).toHaveBeenCalledWith({ name: 'Survey', frameType: preset.frameType })
  expect(deps.assembly.save).toHaveBeenCalledOnce()
  expect(deps.projects.remove).toHaveBeenCalledWith(project.id)
})

it('says when an empty project is left behind', async () => {
  const deps = fakeBackend()
  deps.projects.remove.mockRejectedValue(new Error('delete failed'))

  await expect(createProject({ name: 'Survey', frameType: 'quad-x', presetId: preset.id }, deps)).rejects.toMatchObject({
    message: "The preset's parts could not be added: disk full. An empty project named “Survey” was left; delete it from Projects.",
  })
  expect(deps.projects.remove).toHaveBeenCalledWith(project.id)
})
