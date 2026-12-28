import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopApi, EngineStatus, Project, SystemStatus } from '../../electron/ipc/contract'
import { createProjectsStore } from '../../src/stores/projects'
import { createSystemStore } from '../../src/stores/system'

const project = (id: string, name: string): Project => ({
  id,
  name,
  frameType: 'quad-x',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

function pendingList() {
  type Result = Awaited<ReturnType<DesktopApi['projects']['list']>>
  let resolve!: (result: Result) => void
  let reject!: (error: Error) => void
  const promise = new Promise<Result>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function fakeApi(overrides: Partial<DesktopApi['projects']> = {}): DesktopApi {
  return {
    dataOverview: vi.fn(),
    diagnostics: { openLogFolder: vi.fn(), save: vi.fn(), reportRendererError: vi.fn() },
    window: { command: vi.fn(), onFullScreen: vi.fn() },
    graphics: { status: vi.fn(), command: vi.fn(), onPowerChange: vi.fn() },
    projects: {
      list: vi.fn(async () => ({ ok: true as const, data: [project('a', 'A')] })),
      create: vi.fn(async (i) => ({ ok: true as const, data: project('b', i.name) })),
      rename: vi.fn(async (i) => ({ ok: true as const, data: project(i.id, i.name) })),
      delete: vi.fn(async () => ({ ok: true as const, data: null })),
      export: vi.fn(),
      import: vi.fn(),
      ...overrides,
    },
    database: { listBackups: vi.fn(), restore: vi.fn() },
    runs: { listRecent: vi.fn(async () => ({ ok: true as const, data: [] })) },
    assembly: {
      load: vi.fn(),
      save: vi.fn(),
      saveSync: vi.fn(),
    },
    assets: { list: vi.fn(), import: vi.fn(), importBoard: vi.fn(), readBoard: vi.fn(), saveBoard: vi.fn() },
    terrain: { list: vi.fn(), import: vi.fn(), read: vi.fn() },
    viewport: { onUnrealFrame: vi.fn(), localUnrealStatus: vi.fn(), closeLocalUnreal: vi.fn(), openUnreal: vi.fn(), startSitl: vi.fn(), stopSitl: vi.fn(), sitlStatus: vi.fn(), autopilot: vi.fn(), autopilotSettings: vi.fn(), savePng: vi.fn(), twinFrame: vi.fn(), saveAutopilotModel: vi.fn(), openSketch: vi.fn(), exportSketch: vi.fn() },
    engine: { dropTest: vi.fn(), flightStart: vi.fn(), flightStep: vi.fn(), flightEnd: vi.fn(), scenarioRun: vi.fn(), stepTest: vi.fn() },
    testHooks: false,
    assistant: { models: vi.fn(), chat: vi.fn(), cancel: vi.fn(), mcp: vi.fn() },
    tuning: { get: vi.fn(), set: vi.fn(), reset: vi.fn() },
    components: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), duplicate: vi.fn(), setFill: vi.fn(), exportPack: vi.fn(), importPack: vi.fn(), refreshPrices: vi.fn() },
    system: {
      status: vi.fn(async () => ({
        ok: true as const,
        data: { engine: { state: 'starting', revision: 1 } } as SystemStatus,
      })),
      onEngineStatus: vi.fn(() => () => {}),
    },
  }
}

describe('projects store', () => {
  beforeEach(() => {
    const values = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    } })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('remembers the current project', () => {
    createProjectsStore().getState().setCurrent('a')
    expect(createProjectsStore().getState().currentId).toBe('a')
  })

  it('forgets a current project that no longer exists', async () => {
    const api = fakeApi()
    const store = createProjectsStore(() => api)
    store.getState().setCurrent('gone')
    vi.mocked(api.projects.list).mockRejectedValueOnce(new Error('unavailable'))
    await store.getState().load()
    expect(store.getState().currentId).toBe('gone')
    await store.getState().load()
    expect(store.getState().currentId).toBeNull()
    expect(createProjectsStore().getState().currentId).toBeNull()
  })

  it('ignores an older load that finishes after a newer load', async () => {
    const api = fakeApi()
    const older = pendingList()
    vi.mocked(api.projects.list).mockReturnValueOnce(older.promise)
    const store = createProjectsStore(() => api)
    store.getState().setCurrent('a')

    const pending = store.getState().load()
    await store.getState().load()
    older.resolve({ ok: true, data: [] })
    await pending

    expect(store.getState()).toMatchObject({ projects: [project('a', 'A')], currentId: 'a', loading: false })
  })

  it('ignores a stale load error while a newer load is pending', async () => {
    const api = fakeApi()
    const older = pendingList()
    const newer = pendingList()
    vi.mocked(api.projects.list).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    const store = createProjectsStore(() => api)

    const pending = store.getState().load()
    const latest = store.getState().load()
    older.reject(new Error('unavailable'))
    await pending
    expect(store.getState()).toMatchObject({ loading: true, error: null })

    newer.resolve({ ok: true, data: [] })
    await latest
    expect(store.getState()).toMatchObject({ loading: false, error: null })
  })

  it('keeps the newly created current project when an older load finishes', async () => {
    const api = fakeApi()
    const older = pendingList()
    const store = createProjectsStore(() => api)
    await store.getState().load()
    // The reload after the create sees the new project, as the database would.
    vi.mocked(api.projects.list).mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce({ ok: true, data: [project('b', 'B'), project('a', 'A')] })

    const pending = store.getState().load()
    const created = await store.getState().create({ name: 'B', frameType: 'quad-x' })
    store.getState().setCurrent(created.id)
    older.resolve({ ok: true, data: [project('a', 'A')] })
    await pending

    await vi.waitFor(() => expect(store.getState().loading).toBe(false))
    expect(store.getState()).toMatchObject({ projects: [created, project('a', 'A')], currentId: created.id, loading: false })
  })

  it('loads again when a project is created during the first load', async () => {
    const api = fakeApi()
    const first = pendingList()
    vi.mocked(api.projects.list).mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ ok: true, data: [project('b', 'B'), project('a', 'A')] })
    const store = createProjectsStore(() => api)

    const pending = store.getState().load()
    const created = await store.getState().create({ name: 'B', frameType: 'quad-x' })
    first.resolve({ ok: true, data: [project('a', 'A')] })
    await pending
    await vi.waitFor(() => expect(store.getState().loading).toBe(false))

    expect(api.projects.list).toHaveBeenCalledTimes(2)
    expect(store.getState().projects).toEqual([created, project('a', 'A')])
  })

  it('forgets the current project when it is deleted', async () => {
    const api = fakeApi()
    const store = createProjectsStore(() => api)
    await store.getState().load()
    await store.getState().create({ name: 'B', frameType: 'hex-x' })
    store.getState().setCurrent('a')
    await store.getState().remove('b')
    expect(store.getState().currentId).toBe('a')
    await store.getState().remove('a')
    expect(store.getState().currentId).toBeNull()
    expect(createProjectsStore().getState().currentId).toBeNull()
  })

  it('loads, creates (prepends), renames (moves to top) and removes', async () => {
    const api = fakeApi()
    const store = createProjectsStore(() => api)
    await store.getState().load()
    expect(store.getState().projects.map((p) => p.id)).toEqual(['a'])

    await store.getState().create({ name: 'B', frameType: 'hex-x' })
    expect(store.getState().projects.map((p) => p.id)).toEqual(['b', 'a'])

    await store.getState().rename('a', 'A2')
    expect(store.getState().projects.map((p) => p.name)).toEqual(['A2', 'B'])

    await store.getState().remove('b')
    expect(store.getState().projects.map((p) => p.id)).toEqual(['a'])
  })

  it('surfaces IPC errors without corrupting state', async () => {
    const api = fakeApi({
      create: vi.fn(async () => ({ ok: false as const, error: { code: 'VALIDATION' as const, message: 'Name is required' } })),
      list: vi.fn(async () => ({ ok: false as const, error: { code: 'INTERNAL' as const, message: 'boom' } })),
    })
    const store = createProjectsStore(() => api)
    await store.getState().load()
    expect(store.getState().error).toBe('boom')
    await expect(store.getState().create({ name: '', frameType: 'quad-x' })).rejects.toThrow('Name is required')
    expect(store.getState().projects).toEqual([])
  })
})

const engineAt = (state: EngineStatus['state'], revision: number) => ({ state, revision }) as EngineStatus

describe('system store', () => {
  it('applies pushed engine status after refresh', async () => {
    const store = createSystemStore(() => fakeApi())
    await store.getState().refresh()
    expect(store.getState().engine?.state).toBe('starting')
    store.getState().applyEngineStatus(engineAt('connected', 2))
    expect(store.getState().engine?.state).toBe('connected')
  })

  it('never lets an older snapshot overwrite a newer push', async () => {
    const api = fakeApi()
    // The snapshot was taken at revision 3, but a push at revision 5 arrived first.
    api.system.status = vi.fn(async () => ({
      ok: true as const,
      data: { engine: engineAt('restarting', 3) } as SystemStatus,
    }))
    const store = createSystemStore(() => api)
    store.getState().applyEngineStatus(engineAt('failed', 5))
    await store.getState().refresh()
    expect(store.getState().engine).toMatchObject({ state: 'failed', revision: 5 })
  })
})
