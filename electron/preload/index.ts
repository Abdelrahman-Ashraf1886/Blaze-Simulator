import { contextBridge, ipcRenderer, sharedTexture } from 'electron'
import type { DesktopApiWithRecordings, EngineStatus, MeasuredApi, RecordingVerifyProgress } from '../ipc/contract'

// Channel names are duplicated as literals on purpose: importing the contract
// module at runtime would bundle zod into the sandboxed preload.
let showUnrealFrame: ((frame?: VideoFrame) => void) | undefined
let videoGeneration = 0

if (process.isMainFrame) {
  const reset = (generation: number) => {
    if (generation <= videoGeneration) return
    videoGeneration = generation
    showUnrealFrame?.()
  }
  ipcRenderer.on('viewport:unrealVideoReset', (_event, generation: number) => reset(generation))
  sharedTexture.setSharedTextureReceiver(async ({ importedSharedTexture }, generation: number) => {
    let frame: VideoFrame | undefined
    try {
      if (generation < videoGeneration) return
      reset(generation)
      if (!showUnrealFrame || document.hidden) return
      frame = importedSharedTexture.getVideoFrame()
      showUnrealFrame(frame)
      frame = undefined // The page now owns the frame.
    } finally {
      frame?.close()
      importedSharedTexture.release()
    }
  })
}

let lastRendererError = -Infinity
const api: DesktopApiWithRecordings & { measured: MeasuredApi } = {
  measured: {
    capture: (input) => ipcRenderer.invoke('measured:capture', input),
    configurations: (projectId) => ipcRenderer.invoke('measured:configurations', { projectId }),
    importLog: (input) => ipcRenderer.invoke('measured:importLog', input),
    logs: (projectId) => ipcRenderer.invoke('measured:logs', { projectId }),
    samples: (input) => ipcRenderer.invoke('measured:samples', input),
    setOffset: (input) => ipcRenderer.invoke('measured:setOffset', input),
    compare: (input) => ipcRenderer.invoke('measured:compare', input),
    deleteLog: (id) => ipcRenderer.invoke('measured:deleteLog', { id }),
    exportSnapshot: (input) => ipcRenderer.invoke('measured:exportSnapshot', input),
    importSnapshot: () => ipcRenderer.invoke('measured:importSnapshot'),
  },
  analysis: {
    exportCsv: (input) => ipcRenderer.invoke('analysis:exportCsv', input),
    exportDesign: (input) => ipcRenderer.invoke('analysis:exportDesign', input),
    runAero: (input) => ipcRenderer.invoke('analysis:runAero', input),
    exportInputs: (input) => ipcRenderer.invoke('analysis:exportInputs', input),
    printPdf: (input) => ipcRenderer.invoke('analysis:printPdf', input),
  },
  dataOverview: (action) => ipcRenderer.invoke('settings:dataOverview', action),
  diagnostics: {
    openLogFolder: () => ipcRenderer.invoke('diagnostics:openLogFolder'),
    save: (input) => ipcRenderer.invoke('diagnostics:save', input),
    reportRendererError: (message) => {
      const now = performance.now()
      // Match the main process limit to avoid sending an IPC for every repeated error.
      if (now - lastRendererError < 1000 || typeof message !== 'string' || !message) return
      lastRendererError = now
      ipcRenderer.send('diagnostics:rendererError', message)
    },
  },
  window: {
    command: (command) => ipcRenderer.invoke('window:command', command),
    onFullScreen: (listener) => {
      const receive = (_event: unknown, fullScreen: boolean) => listener(fullScreen)
      ipcRenderer.on('window:fullScreen', receive)
      return () => ipcRenderer.removeListener('window:fullScreen', receive)
    },
  },
  graphics: {
    status: () => ipcRenderer.invoke('graphics:status'),
    command: (input) => ipcRenderer.invoke('graphics:command', input),
    onPowerChange: (listener) => {
      const receive = (_event: unknown, onBattery: boolean) => listener(onBattery)
      ipcRenderer.on('graphics:status', receive)
      return () => ipcRenderer.removeListener('graphics:status', receive)
    },
  },
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    create: (input) => ipcRenderer.invoke('projects:create', input),
    rename: (input) => ipcRenderer.invoke('projects:rename', input),
    delete: (id) => ipcRenderer.invoke('projects:delete', { id }),
    export: (input) => ipcRenderer.invoke('projects:export', input),
    import: () => ipcRenderer.invoke('projects:import'),
  },
  database: {
    listBackups: () => ipcRenderer.invoke('database:list-backups'),
    restore: (id) => ipcRenderer.invoke('database:restore', { id }),
  },
  runs: {
    listRecent: (limit) => ipcRenderer.invoke('runs:listRecent', { limit }),
    list: (id) => ipcRenderer.invoke('runs:list', { id }),
    get: (id) => ipcRenderer.invoke('runs:get', { id }),
    delete: (id) => ipcRenderer.invoke('runs:delete', { id }),
  },
  recording: {
    summary: (id) => ipcRenderer.invoke('recording:summary', { id }),
    readSamples: (query) => ipcRenderer.invoke('recording:readSamples', query),
    readRequests: (id) => ipcRenderer.invoke('recording:readRequests', { id }),
    readDamage: (id) => ipcRenderer.invoke('recording:readDamage', { id }),
    readDetached: (id) => ipcRenderer.invoke('recording:readDetached', { id }),
    verify: (id, requestId) => ipcRenderer.invoke('recording:verify', { id, requestId }),
    cancelVerify: (requestId) => ipcRenderer.invoke('recording:verifyCancel', { requestId }),
    onVerifyProgress: (listener) => {
      const receive = (_event: unknown, progress: RecordingVerifyProgress) => listener(progress)
      ipcRenderer.on('recording:verifyProgress', receive)
      return () => ipcRenderer.removeListener('recording:verifyProgress', receive)
    },
    totalSize: () => ipcRenderer.invoke('recording:totalSize'),
    printReportPdf: () => ipcRenderer.invoke('recording:printReportPdf'),
    exportCsv: (query) => ipcRenderer.invoke('recording:exportCsv', query),
  },
  tuning: {
    get: (projectId) => ipcRenderer.invoke('tuning:get', { id: projectId }),
    set: (input) => ipcRenderer.invoke('tuning:set', input),
    reset: (projectId) => ipcRenderer.invoke('tuning:reset', { id: projectId }),
  },
  assembly: {
    load: (projectId) => ipcRenderer.invoke('assembly:load', { id: projectId }),
    save: (input) => ipcRenderer.invoke('assembly:save', input),
    saveSync: (input) => ipcRenderer.sendSync('assembly:saveSync', input),
  },
  components: {
    list: (category) => ipcRenderer.invoke('components:list', { category }),
    get: (id) => ipcRenderer.invoke('components:get', { id }),
    create: (input) => ipcRenderer.invoke('components:create', input),
    update: (id, baseRevision, input) => ipcRenderer.invoke('components:update', { id, baseRevision, input }),
    delete: (id) => ipcRenderer.invoke('components:delete', { id }),
    duplicate: (id) => ipcRenderer.invoke('components:duplicate', { id }),
    setFill: (id, key, spec) => ipcRenderer.invoke('components:setFill', { id, key, spec }),
    exportPack: (ids, name) => ipcRenderer.invoke('components:exportPack', { ids, name }),
    importPack: () => ipcRenderer.invoke('components:importPack'),
    refreshPrices: (force) => ipcRenderer.invoke('components:refreshPrices', { force }),
  },
  viewport: {
    savePng: (input) => ipcRenderer.invoke('viewport:savePng', input),
    twinFrame: (projectId) => ipcRenderer.invoke('viewport:twinFrame', projectId),
    startSitl: (profile, json) => ipcRenderer.invoke('viewport:startSitl', { profile, json }),
    openUnreal: (capture, model) => ipcRenderer.invoke('viewport:openUnreal', { capture, ...(model !== undefined && { model }) }),
    localUnrealStatus: (picture) => ipcRenderer.invoke('viewport:localUnrealStatus', picture),
    onUnrealFrame: (callback) => { showUnrealFrame = callback },
    closeLocalUnreal: () => ipcRenderer.invoke('viewport:closeLocalUnreal'),
    stopSitl: () => ipcRenderer.invoke('viewport:stopSitl'),
    sitlStatus: () => ipcRenderer.invoke('viewport:sitlStatus'),
    autopilot: (request) => ipcRenderer.invoke('viewport:autopilot', request),
    autopilotSettings: (projectId, reset) => ipcRenderer.invoke('viewport:autopilotSettings', { projectId, reset }),
    saveAutopilotModel: (json) => ipcRenderer.invoke('viewport:saveAutopilotModel', json),
    openSketch: () => ipcRenderer.invoke('sketch:open'),
    exportSketch: (input) => ipcRenderer.invoke('sketch:export', input),
  },
  assets: {
    list: () => ipcRenderer.invoke('assets:list'),
    import: () => ipcRenderer.invoke('assets:import'),
    importBoard: () => ipcRenderer.invoke('assets:import-board'),
    readBoard: (id) => ipcRenderer.invoke('assets:read-board', id),
    saveBoard: (id) => ipcRenderer.invoke('assets:save-board', id),
  },
  terrain: {
    import: (input) => ipcRenderer.invoke('terrain:import', input),
    read: (id) => ipcRenderer.invoke('terrain:read', id),
    list: () => ipcRenderer.invoke('terrain:list'),
  },
  engine: {
    dropTest: (input) => ipcRenderer.invoke('engine:dropTest', input),
    flightStart: (input) => ipcRenderer.invoke('engine:flightStart', input),
    flightStep: (input) => ipcRenderer.invoke('engine:flightStep', input),
    flightEnd: (sessionId) => ipcRenderer.invoke('engine:flightEnd', sessionId),
    scenarioRun: (input) => ipcRenderer.invoke('engine:scenarioRun', input),
    stepTest: (input) => ipcRenderer.invoke('engine:stepTest', input),
  },
  assistant: {
    models: () => ipcRenderer.invoke('assistant:models'),
    chat: (input) => ipcRenderer.invoke('assistant:chat', input),
    cancel: () => ipcRenderer.invoke('assistant:cancel'),
    mcp: () => ipcRenderer.invoke('assistant:mcp'),
  },
  // Main adds this argument only when started for end-to-end tests (BLAZE_UAV_TEST_HOOKS=1).
  testHooks: process.argv.includes('--blaze-test-hooks'),
  system: {
    status: () => ipcRenderer.invoke('system:status'),
    onEngineStatus: (listener) => {
      const handler = (_e: unknown, status: EngineStatus) => listener(status)
      ipcRenderer.on('engine:statusChanged', handler)
      return () => ipcRenderer.removeListener('engine:statusChanged', handler)
    },
  },
}

contextBridge.exposeInMainWorld('api', api)

if (process.isMainFrame) {
  // Rejection events are dispatched in the world where the rejected promise lives.
  contextBridge.executeInMainWorld({
    func: () => {
      const page = globalThis as unknown as {
        api: DesktopApiWithRecordings
        addEventListener(type: 'error', listener: (event: {
          error: unknown; message: string; filename: string; lineno: number; colno: number
        }) => void): void
        addEventListener(type: 'unhandledrejection', listener: (event: { reason: unknown }) => void): void
      }
      const report = page.api.diagnostics.reportRendererError
      page.addEventListener('error', ({ error, message, filename, lineno, colno }) => {
        report(error instanceof Error ? error.stack ?? error.message : `${message} (${filename}:${lineno}:${colno})`)
      })
      page.addEventListener('unhandledrejection', ({ reason }) => {
        let message: string
        try {
          message = reason instanceof Error ? reason.stack ?? reason.message : String(reason)
        } catch {
          message = '[Could not format rejection reason]'
        }
        report(`unhandledrejection: ${message}`)
      })
    },
  })
}
