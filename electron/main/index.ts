import { spawn } from 'node:child_process'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, powerMonitor, protocol, screen, session, shell, type MessageBoxOptions } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LocalUnrealView } from './local-unreal'
import { UnrealVideo } from './unreal-video'
import { autopilotProfileSchema, autopilotRequestSchema, WindowsSitl } from './windows-sitl'
import { AutopilotStore } from './autopilot-store'
import type { AutopilotState } from '../ipc/firmware'
import { thirdPartyNoticesPath } from './notices'
import { checkComputer, formatComputerCheck, releaseLaunchOptions, selfCheckPath } from './self-check'
import { ASSET_SCHEME, Channels, MAX_ASSET_BYTES, windowCommands, type AssetInfo, type GpuPreference, type IpcResult, type PriceRefresh, type AssistantChatReply } from '../ipc/contract'
import { createDataOverviewHandler, createDataSafetyHandlers, createDiagnosticsHandlers, createGraphicsHandlers, createHandlers, createIpcGuard, createRecordingCsvHandler, createRecordingHandlers, createRecordingVerifyHandlers, createTerrainHandlers, flightStartForView, flightStepForView, handlePrintReportPdf, importTerrain } from '../ipc/handlers'
import { createRecordingCsvExporter } from './telemetry/csv'
import { RecordingStore } from './telemetry/store'
import { createMeasuredHandlers } from '../ipc/handlers'
import { MeasuredStore, SNAPSHOT_EXTENSION } from './measured/store'
import { printCurrentReportPdf } from './telemetry/report-pdf'
import { analyserFolder, createAnalysisHandlers, printAnalysisPdf } from './analysis'
import { SessionRecorder } from './telemetry/session-recorder'
import { backfillHullsAsync, importAssetFileAsync, readServedAsset, removeAssetFiles } from './assets/store'
import { importBoard, readBlend, readBoard } from './assets/board-store'
import { shutdownHullWorkers } from './assets/hull-async'
import { safeFileName, savePngSchema, writeConfirmedFile } from './screenshot'
import { PackError, buildPack, importPackFile } from './components/pack'
import { Ollama, OllamaError } from './assistant/ollama'
import { assistantChatSchema, sketchSchema } from '../ipc/schemas'
import { readSketch, writeSketch } from './sketch-files'
import { PriceService } from './components/prices'
import { loadBuiltIns } from './components/seed'
import { z } from 'zod'
import { schemaVersion, type Db } from './db/database'
import {
  backupDirectory, DatabaseCheckError, hasPreservedDatabase, listDatabaseBackups, newestGoodBackup,
  openCheckedDatabase, openDatabaseForRecovery, recoverInterruptedRestore, restoreDatabase,
} from './db/safety'
import { PROJECT_EXTENSION } from './projects/container'
import { recoverInterruptedImports } from './projects/publish'
import { ProjectTransfer } from './projects/transfer'
import engineManifest from '../../simulation-engine/Cargo.toml?raw'
import { ConflictError, createRepositories } from './db/repositories'
import { dropTest } from './engine/drop-test'
import { flightEnd } from './engine/flight-session'
import { startTwinReceiver } from './engine/digital-twin'
import { scenarioRun } from './engine/scenario-run'
import { stepTest } from './engine/step-test'
import { EngineSupervisor } from './engine/supervisor'
import { createCrashHandlers } from './logging/crashes'
import { createDiagnostics } from './logging/diagnostics'
import { captureConsole, createLogger } from './logging/logger'
import { GPU_PREFERENCE_FILE, gpuSwitchFor, readGpuPreference, writeGpuPreference } from './gpu-preference'
import { workspaceFolder } from './workspace-folder'

const APP_ID = 'com.blazeuav.app'
/** Fits a 1366×768 laptop at 125 % scaling (1093×566 DIP work area). */
const MIN_SIZE = { width: 880, height: 560 }
const MAX_INITIAL_SIZE = { width: 1680, height: 1050 }
/** Matches --color-bg so the window never flashes white while loading. */
const WINDOW_BACKGROUND = '#131518'

// Resolve the workspace before the single-instance lock. Keep explicit profiles
// (including Playwright's isolated --user-data-dir) separate from real projects.
const launchOptions = releaseLaunchOptions(app.isPackaged, process.env)
if (launchOptions.userData) app.setPath('userData', launchOptions.userData)
else if (!app.commandLine.hasSwitch('user-data-dir')) {
  const folder = workspaceFolder(app.getPath('appData'))
  if (folder) app.setPath('userData', folder)
}

const autopilotArg = process.argv.indexOf('--autopilot', app.isPackaged ? 1 : 2)
const ownsUserData = autopilotArg < 0 && app.requestSingleInstanceLock()
const logger = createLogger(join(app.getPath('userData'), 'logs'))
if (ownsUserData) {
  captureConsole(logger)
  const crashes = createCrashHandlers(logger, {
    showError: (title, message) => dialog.showErrorBox(title, message),
    offerReload: async (contents, options) => {
      if (contents.isDestroyed()) return false
      const win = BrowserWindow.fromWebContents(contents)
      if (!win || win.isDestroyed()) return false
      return (await dialog.showMessageBox(win, options)).response === 0
    },
  })
  process.on('uncaughtException', crashes.uncaughtException)
  process.on('unhandledRejection', crashes.unhandledRejection)
  app.on('render-process-gone', (_event, contents, details) => void crashes.rendererGone(contents, details))
  app.on('child-process-gone', (_event, details) => crashes.childGone(details))
  logger.write('info', 'main', 'Application starting')
}

const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL

// Must be registered before `ready`. Fetch-capable so three.js's loader can read
// imported models; the handler serves only files in the asset store.
protocol.registerSchemesAsPrivileged([
  { scheme: ASSET_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
])

let db: Db | null = null
let dbPath = ''
let engine: EngineSupervisor | null = null
let recordingCsv: ReturnType<typeof createRecordingCsvExporter> | undefined
let recorder: SessionRecorder | undefined
let mainWindow: BrowserWindow | null = null
let twinReceiver: ReturnType<typeof startTwinReceiver> | undefined
let restartRequested = false
const localUnreal = new LocalUnrealView(join(app.getPath('userData'), 'unreal'))
app.on('render-process-gone', () => void sitl.stop())
let launchingSitl = false
const autopilotStore = new AutopilotStore(join(app.getPath('userData'), 'autopilot'))
const sitl = new WindowsSitl(join(app.getPath('userData'), 'sitl'), engineBinaryPath,
  (projectId, listener) => (twinReceiver ??= startTwinReceiver()).watch(projectId, listener), autopilotStore)

if (autopilotArg >= 0) {
  const simulation = spawn(engineBinaryPath(), process.argv.slice(autopilotArg), { stdio: 'inherit' })
  const interrupt = () => simulation.kill()
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  simulation.once('error', (error) => {
    console.error(error.message)
    app.exit(1)
  })
  simulation.once('exit', (code, signal) => {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    app.exit(code ?? (signal === 'SIGINT' ? 130 : 1))
  })
} else if (!ownsUserData) {
  // Another instance owns this userData directory; it will focus its window.
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })
  const preferencePath = join(app.getPath('userData'), GPU_PREFERENCE_FILE)
  const startupPreference = readGpuPreference(preferencePath)
  const gpuSwitch = gpuSwitchFor(startupPreference)
  if (gpuSwitch) app.commandLine.appendSwitch(gpuSwitch)
  void app.whenReady().then(() => start(preferencePath, startupPreference))
}

function engineBinaryPath(): string {
  // Development/test override, e.g. to exercise the "engine missing" path.
  if (launchOptions.engine) return launchOptions.engine
  const exe = process.platform === 'win32' ? 'drone-engine.exe' : 'drone-engine'
  if (app.isPackaged) return join(process.resourcesPath, 'engine', exe)
  return join(app.getAppPath(), 'simulation-engine', 'target', 'app', exe)
}

function applyContentSecurityPolicy(): void {
  const scriptSrc = isDev ? "'self' 'unsafe-inline'" : "'self'" // Vite HMR preamble needs inline in dev
  // blob:/data: are needed by three.js for textures embedded in imported models.
  const assets = `${ASSET_SCHEME}: blob: data:`
  const connectSrc = isDev ? `'self' ${assets} ws://localhost:* http://localhost:*` : `'self' ${assets}`
  const csp = [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } })
  })
}

/** 90 % of the work area of the display under the cursor, clamped, centred. */
function initialBounds() {
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  const minWidth = Math.min(MIN_SIZE.width, workArea.width)
  const minHeight = Math.min(MIN_SIZE.height, workArea.height)
  const width = clamp(Math.round(workArea.width * 0.9), minWidth, Math.min(MAX_INITIAL_SIZE.width, workArea.width))
  const height = clamp(Math.round(workArea.height * 0.9), minHeight, Math.min(MAX_INITIAL_SIZE.height, workArea.height))
  return {
    width,
    height,
    minWidth,
    minHeight,
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
  }
}

const windowFile = () => join(app.getPath('userData'), 'window.json')
/** The app opens in full screen until the user leaves it. Automated tests start in a window unless they ask. */
function opensFullScreen(): boolean {
  try {
    const saved: unknown = JSON.parse(readFileSync(windowFile(), 'utf8'))
    if (saved && typeof saved === 'object' && 'fullScreen' in saved && typeof saved.fullScreen === 'boolean') return saved.fullScreen
  } catch {
    // Nothing saved yet.
  }
  return !launchOptions.testHooks
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    ...initialBounds(),
    show: false,
    fullscreen: opensFullScreen(),
    backgroundColor: WINDOW_BACKGROUND,
    title: app.name,
    autoHideMenuBar: true, // menu stays available on Alt; keeps vertical space for content
    ...(app.isPackaged ? {} : { icon: join(app.getAppPath(), 'build', 'icon.png') }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: launchOptions.devTools,
      // Test hooks (window.__blazeTest) for end-to-end tests only; never set in normal use.
      ...(launchOptions.testHooks ? { additionalArguments: ['--blaze-test-hooks'] } : {}),
    },
  })
  win.once('ready-to-show', () => win.show())
  const onFullScreen = (fullScreen: boolean) => {
    if (win.isDestroyed()) return
    win.webContents.send(Channels.windowFullScreen, fullScreen)
    writeFile(windowFile(), JSON.stringify({ fullScreen }), 'utf8')
      .catch((error: unknown) => logger.write('error', 'main', `Could not save the window mode: ${String(error)}`))
  }
  win.on('enter-full-screen', () => onFullScreen(true))
  win.on('leave-full-screen', () => onFullScreen(false))

  let flushing = false
  let readyToClose = false
  win.on('close', (event) => {
    if (readyToClose || !db?.open || win.webContents.isCrashed()) return
    event.preventDefault()
    if (flushing) return
    flushing = true
    // Wait for the acknowledged revision while the renderer can still receive IPC replies.
    const flush = win.webContents.executeJavaScript(`(() => {
      const detail = {}
      window.dispatchEvent(new CustomEvent('blaze:flush-assembly', { detail }))
      return detail.done
    })()`).catch((error: unknown) => logger.write('error', 'main', `Assembly flush on close failed: ${String(error)}`))
    let timer: ReturnType<typeof setTimeout>
    const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, 3000) })
    void Promise.race([flush, deadline]).then(() => {
      clearTimeout(timer)
      if (win.isDestroyed()) return
      readyToClose = true
      win.close()
    })
  })

  // External links open in the system browser; the app window never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!isDev || !url.startsWith(process.env.ELECTRON_RENDERER_URL!)) e.preventDefault()
  })

  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) void localUnreal.stop()
  })
  win.webContents.on('render-process-gone', () => void localUnreal.stop())
  if (isDev) void win.loadURL(process.env.ELECTRON_RENDERER_URL!)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

function showAbout(): void {
  const e = engine?.status
  const engineLine = e?.engineVersion
    ? `Engine ${e.engineVersion} (protocol v${e.protocolVersion})`
    : `Engine not connected (${e?.state ?? 'stopped'})`
  const options = {
    type: 'info' as const,
    title: `About ${app.name}`,
    message: `${app.name} ${app.getVersion()}`,
    detail: [
      engineLine,
      `Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · Node ${process.versions.node}`,
      `${process.platform}-${process.arch}`,
      '',
      `Data file: ${dbPath}`,
    ].join('\n'),
    buttons: ['OK'],
  }
  void (mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options))
}

let checkingComputer = false
async function showComputerCheck(): Promise<void> {
  if (checkingComputer) return
  checkingComputer = true
  try {
    const path = selfCheckPath(app.isPackaged, process.resourcesPath, app.getAppPath())
    const report = await checkComputer(engineBinaryPath(), path, app.getVersion())
    const options: MessageBoxOptions = {
      type: report.runs.every(({ status }) => status === 'same') ? 'info' : 'warning',
      title: 'Check this computer',
      message: 'Engine replay check',
      detail: formatComputerCheck(report),
      buttons: ['OK'],
    }
    await (mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options))
  } catch (error) {
    dialog.showErrorBox('Could not check this computer', String(error))
  } finally {
    checkingComputer = false
  }
}

function buildMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: 'File', submenu: [{ role: 'quit' }] },
      {
        label: 'View',
        submenu: [
          { role: 'reload' },
          ...(launchOptions.devTools ? [{ role: 'toggleDevTools' as const }] : []),
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      {
        label: 'Help',
        submenu: [
          { label: `About ${app.name}`, click: showAbout },
          { label: 'Check this computer', click: () => void showComputerCheck() },
          {
            label: 'Third-party notices',
            click: () => {
              const file = thirdPartyNoticesPath(app.isPackaged, process.resourcesPath, app.getAppPath())
              void shell.openPath(file).then((error) => {
                if (error) dialog.showErrorBox('Could not open third-party notices', error)
              }).catch((error: unknown) => {
                dialog.showErrorBox('Could not open third-party notices', String(error))
              })
            },
          },
        ],
      },
    ]),
  )
}

async function start(preferencePath: string, startupPreference: GpuPreference): Promise<void> {
  app.setAppUserModelId(APP_ID)
  nativeTheme.themeSource = 'dark' // dark title bar, menus and native controls on Windows
  applyContentSecurityPolicy()
  buildMenu()

  let preference = startupPreference
  const graphics = createGraphicsHandlers({
    status: () => ({ preference, startupPreference, onBattery: powerMonitor.isOnBatteryPower() }),
    setPreference: (value) => {
      writeGpuPreference(preferencePath, value)
      preference = value
    },
    restart: () => {
      if (restartRequested) return
      restartRequested = true
      app.quit()
    },
  })
  const guard = createIpcGuard(() => mainWindow?.webContents,
    isDev ? new URL(process.env.ELECTRON_RENDERER_URL!) : pathToFileURL(join(__dirname, '../renderer/index.html')))
  const handle = (channel: string, handler: Parameters<typeof guard.handle>[1]) =>
    ipcMain.handle(channel, guard.handle(channel, handler))
  const on = (channel: string, listener: Parameters<typeof guard.on>[1]) =>
    ipcMain.on(channel, guard.on(channel, listener))

  handle(Channels.windowCommand, (event, payload: unknown): IpcResult<boolean> => {
    const command = windowCommands.find((entry) => entry === payload)
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!command || !win) return { ok: false, error: { code: 'VALIDATION', message: 'Unknown window command.' } }
    const before = win.isFullScreen()
    if (command === 'toggleFullScreen') win.setFullScreen(!before)
    if (command === 'minimize') win.minimize()
    if (command === 'close') win.close()
    return { ok: true, data: command === 'toggleFullScreen' ? !before : before }
  })
  handle(Channels.graphicsStatus, (_event, payload) => graphics.status(payload))
  handle(Channels.graphicsCommand, (_event, payload) => graphics.command(payload))
  const notifyPowerChange = () => mainWindow?.webContents.send(Channels.graphicsStatus, powerMonitor.isOnBatteryPower())
  powerMonitor.on('on-ac', notifyPowerChange)
  powerMonitor.on('on-battery', notifyPowerChange)

  const root = app.getPath('userData')
  dbPath = join(root, 'blaze-uav.db')
  const copies = backupDirectory(dbPath)
  try {
    recoverInterruptedRestore(dbPath)
    try {
      db = await openCheckedDatabase(dbPath)
    } catch (error) {
      if (!(error instanceof DatabaseCheckError)) throw error
      let newest
      try {
        newest = newestGoodBackup(copies)
      } catch (copyError) {
        console.error('[database] could not inspect recovery copies', copyError)
      }
      const restore = newest ? ['Restore newest good copy'] : []
      const { response } = await dialog.showMessageBox({
        type: 'error',
        title: 'Database integrity check failed',
        message: 'Vinci found a problem in its database.',
        detail: [
          error.message,
          newest
            ? `Restore replaces the database with the verified copy from ${newest.time} and saves the current file beside it. This covers the database only.`
            : 'No usable database copy was found.',
          'Quit closes Vinci without continuing.',
          'Continue read-only opens whatever data SQLite can still read. Some projects may fail to open, and changes cannot be saved.',
        ].join('\n\n'),
        buttons: ['Quit', ...restore, 'Continue read-only at own risk'],
        defaultId: 0,
        cancelId: 0,
      })
      if (response === 0) {
        app.quit()
        return
      }
      db = newest && response === 1 ? await restoreDatabase(dbPath, newest.id) : openDatabaseForRecovery(dbPath)
    }
  } catch (error) {
    dialog.showErrorBox('Vinci cannot open its database', `${dbPath}\n\n${(error as Error).message}`)
    app.exit(1)
    return
  }

  const recordingsDir = join(root, 'recordings')
  const assetsDir = join(root, 'assets')
  const folders = { root, assets: assetsDir, recordings: recordingsDir }
  const readOnly = db.readonly
  const readOnlyError = { ok: false, error: { code: 'VALIDATION', message: 'Data recovery mode is read-only.' } } as const
  const measuredDir = join(root, 'measured')
  const repos = createRepositories(() => db!, undefined, recordingsDir, measuredDir)
  const recordings = new RecordingStore(recordingsDir, repos.runs)
  if (!readOnly) {
    try {
      recoverInterruptedImports(db, folders)
    } catch (error) {
      console.error('[projects] import recovery failed', error)
    }
    try {
      const orphans = await recordings.recover()
      for (const name of orphans) console.warn('[recordings] recording file has no run row', name)
    } catch (error) {
      console.error('[recordings] startup recovery failed', error)
    }
    try {
      const s = loadBuiltIns(repos)
      if (s.added || s.updated) console.log(`[components] built-ins: ${s.added} added, ${s.updated} updated`)
    } catch (e) {
      console.error('[components] built-in data could not be loaded', e)
    }
    try {
      if (!hasPreservedDatabase(dbPath)) removeAssetFiles(assetsDir, repos.assets.collectGarbage())
    } catch (e) {
      console.error('[assets] cleanup failed', e)
    }
    // On worker threads and not awaited, so startup never waits for it.
    void backfillHullsAsync(assetsDir, repos)
      .then((filled) => {
        if (filled.length) console.log(`[assets] computed the hull of ${filled.length} model(s) imported before 4.4`)
      })
      .catch((e: unknown) => console.error('[assets] hull back-fill failed', e))
  }
  protocol.handle(ASSET_SCHEME, async (request) => {
    const bytes = await readServedAsset(request.url, assetsDir, repos)
    if (!bytes) return new Response('Not found', { status: 404 })
    return new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*' },
    })
  })
  handle(Channels.assetsImport, async (event): Promise<IpcResult<AssetInfo | null>> => {
    if (readOnly) return readOnlyError
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Import 3D model',
      properties: ['openFile' as const],
      filters: [{ name: 'glTF 2.0 model', extensions: ['glb', 'gltf'] }],
    }
    const picked = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
    if (picked.canceled || !picked.filePaths[0]) return { ok: true, data: null }
    return importAssetFileAsync(picked.filePaths[0], assetsDir, repos)
  })
  handle(Channels.assetsImportBoard, async (event) => {
    if (readOnly) return readOnlyError
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Import a PCB, PDB or power module',
      properties: ['openFile' as const],
      filters: [{ name: 'Board design', extensions: ['kicad_pcb', 'PcbDoc', 'pcbdoc', 'brd'] }],
    }
    const picked = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
    if (picked.canceled || !picked.filePaths[0]) return { ok: true, data: null }
    const scripts = app.isPackaged ? join(process.resourcesPath, 'boards') : join(app.getAppPath(), 'scripts/alamein/boards')
    return importBoard(picked.filePaths[0], scripts, assetsDir, repos)
  })
  handle(Channels.assetsReadBoard, (_event, id) => readBoard(assetsDir, repos, id))
  handle(Channels.assetsSaveBoard, async (event, id): Promise<IpcResult<boolean>> => {
    try {
      const { bytes, name } = await readBlend(assetsDir, id)
      const win = BrowserWindow.fromWebContents(event.sender)
      const options = {
        title: 'Save Blender board', defaultPath: join(app.getPath('documents'), name + '.blend'),
        filters: [{ name: 'Blender project', extensions: ['blend'] }],
      }
      const picked = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
      if (picked.canceled || !picked.filePath) return { ok: true, data: false }
      await writeConfirmedFile(picked.filePath, '.blend', (path) => writeFile(path, bytes))
      return { ok: true, data: true }
    } catch {
      return { ok: false, error: { code: 'VALIDATION', message: 'Cannot save this board. Check the destination or import the design again.' } }
    }
  })
  handle(Channels.terrainImport, (event, payload: unknown) => readOnly ? readOnlyError : importTerrain(payload, async () => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Import terrain',
      properties: ['openFile' as const],
      filters: [{ name: 'Esri ASCII grid', extensions: ['asc'] }],
    }
    const picked = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
    return picked.canceled ? undefined : picked.filePaths[0]
  }, assetsDir, repos))
  handle(Channels.componentsExportPack, async (event, payload: unknown): Promise<IpcResult<{ path: string; count: number } | null>> => {
    const parsed = z.object({ ids: z.array(z.uuid()).min(1, 'Nothing to export').max(5000), name: z.string().max(200) }).safeParse(payload)
    if (!parsed.success) return { ok: false, error: { code: 'VALIDATION', message: parsed.error.issues[0]!.message } }
    try {
      const components = parsed.data.ids.map((id) => repos.components.get(id))
      const win = BrowserWindow.fromWebContents(event.sender)
      const options = {
        title: 'Export components',
        defaultPath: join(app.getPath('documents'), `${safeFileName(parsed.data.name)}.json`),
        filters: [{ name: 'Vinci component pack', extensions: ['json'] }],
      }
      const picked = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
      if (picked.canceled || !picked.filePath) return { ok: true, data: null }
      const path = await writeConfirmedFile(picked.filePath, '.json',
        (target) => writeFile(target, buildPack(components), 'utf8'))
      return { ok: true, data: { path, count: components.length } }
    } catch (e) {
      return { ok: false, error: { code: 'INTERNAL', message: `Could not export: ${(e as Error).message}` } }
    }
  })
  recordingCsv = createRecordingCsvExporter(recordings)
  const exportCsv = createRecordingCsvHandler(recordingCsv)
  handle(Channels.recordingExportCsv, (event, payload: unknown) =>
    exportCsv(payload, async (suggestedName) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const options = {
        title: 'Export recording',
        defaultPath: join(app.getPath('documents'), suggestedName),
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      }
      const picked = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
      return picked.canceled || !picked.filePath ? null : picked.filePath
    }))

  handle(Channels.componentsImportPack, async (event): Promise<IpcResult<{ imported: number; skipped: number } | null>> => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Import components',
      properties: ['openFile' as const],
      filters: [{ name: 'Vinci component pack', extensions: ['json'] }],
    }
    const picked = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
    if (picked.canceled || !picked.filePaths[0]) return { ok: true, data: null }
    try {
      return { ok: true, data: await importPackFile(repos, picked.filePaths[0]) }
    } catch (e) {
      if (e instanceof PackError) return { ok: false, error: { code: 'VALIDATION', message: e.message } }
      console.error('[components] import failed', e)
      return { ok: false, error: { code: 'INTERNAL', message: 'The pack could not be read. See application log.' } }
    }
  })
  handle(Channels.viewportTwinFrame, (_event, projectId: unknown) => {
    twinReceiver ??= startTwinReceiver()
    return twinReceiver.read(projectId)
  })
  handle(Channels.viewportStartSitl, async (_event, payload: unknown): Promise<IpcResult<null>> => {
    const parsed = z.strictObject({ profile: autopilotProfileSchema, json: z.string().min(1) }).safeParse(payload)
    if (!parsed.success || Buffer.byteLength(parsed.data.json) > MAX_ASSET_BYTES) {
      return { ok: false, error: { code: 'VALIDATION', message: 'The autopilot settings are not valid, or the model is too large.' } }
    }
    const { profile, json } = parsed.data
    if (launchingSitl) {
      return { ok: false, error: { code: 'VALIDATION', message: 'Stop the active simulator first.' } }
    }
    launchingSitl = true
    try {
      twinReceiver ??= startTwinReceiver()
      await localUnreal.stop()
      await sitl.start(profile, json)
      return { ok: true, data: null }
    } catch (error) {
      return { ok: false, error: { code: 'INTERNAL', message: (error as Error).message } }
    } finally {
      launchingSitl = false
    }
  })
  handle(Channels.viewportOpenUnreal, async (_event, payload: unknown): Promise<IpcResult<boolean>> => {
    const parsed = z.strictObject({ capture: z.boolean(), model: z.string().min(1).optional() }).safeParse(payload)
    if (!parsed.success) return { ok: false, error: { code: 'VALIDATION', message: 'Invalid Unreal viewer request.' } }
    const { capture, model } = parsed.data
    if (model !== undefined && sitl.status().running) {
      return { ok: false, error: { code: 'VALIDATION', message: 'Open Unreal from the running SITL session.' } }
    }
    const executable = app.isPackaged
      ? join(process.resourcesPath, 'worlds', 'BlazeUnreal', 'Binaries', 'Win64', 'BlazeUnreal.exe')
      : join(app.getAppPath(), 'release', 'blaze-unreal', 'Windows', 'BlazeUnreal', 'Binaries', 'Win64', 'BlazeUnreal.exe')
    if (process.platform !== 'win32' || !existsSync(executable)) {
      return { ok: false, error: { code: 'INTERNAL', message: 'The bundled Windows Unreal renderer is missing.' } }
    }
    try {
      if (typeof model === 'string') await localUnreal.open(executable, model, capture, new UnrealVideo(mainWindow!))
      else await sitl.openUnrealViewer(executable, capture)
      return { ok: true, data: true }
    } catch (error) {
      return { ok: false, error: { code: 'INTERNAL', message: (error as Error).message } }
    }
  })
  handle(Channels.viewportLocalUnrealStatus, async (_event, picture) => {
    if (picture === 'failed') localUnreal.videoDrawFailed()
    const preview = await localUnreal.preview(picture === 'shared')
    return { ok: true, data: { ...localUnreal.status(), preview } }
  })
  handle(Channels.viewportCloseLocalUnreal, async () => {
    await localUnreal.stop()
    return { ok: true, data: null }
  })
  handle(Channels.viewportStopSitl, async (): Promise<IpcResult<null>> => {
    await sitl.stop()
    return { ok: true, data: null }
  })
  handle(Channels.viewportSitlStatus, async () => ({ ok: true, data: { ...sitl.status(), preview: await sitl.preview() } }))
  handle(Channels.viewportAutopilot, async (_event, payload: unknown): Promise<IpcResult<AutopilotState | null>> => {
    const parsed = autopilotRequestSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: { code: 'VALIDATION', message: 'Invalid autopilot request.' } }
    try {
      return { ok: true, data: await sitl.autopilot(parsed.data) }
    } catch (error) {
      return { ok: false, error: { code: 'INTERNAL', message: (error as Error).message } }
    }
  })
  handle(Channels.viewportAutopilotSettings, async (_event, payload: unknown): Promise<IpcResult<number>> => {
    const parsed = z.strictObject({ projectId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), reset: z.boolean().optional() }).safeParse(payload)
    if (!parsed.success) return { ok: false, error: { code: 'VALIDATION', message: 'Invalid project ID.' } }
    try {
      if (parsed.data.reset) await autopilotStore.resetParameters(parsed.data.projectId)
      return { ok: true, data: Object.keys(await autopilotStore.parameters(parsed.data.projectId)).length }
    } catch (error) {
      return { ok: false, error: { code: 'INTERNAL', message: (error as Error).message } }
    }
  })
  handle(Channels.viewportSaveAutopilotModel, async (event, json: unknown): Promise<IpcResult<{ path: string } | null>> => {
    if (typeof json !== 'string' || !json.length || Buffer.byteLength(json) > MAX_ASSET_BYTES) {
      return { ok: false, error: { code: 'VALIDATION', message: 'The autopilot model is empty or too large.' } }
    }
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Export autopilot model',
      defaultPath: join(app.getPath('documents'), 'vinci-autopilot-model.json'),
      filters: [{ name: 'Vinci autopilot model', extensions: ['json'] }],
    }
    const picked = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
    if (picked.canceled || !picked.filePath) return { ok: true, data: null }
    try {
      const path = await writeConfirmedFile(picked.filePath, '.json', (target) => writeFile(target, json, 'utf8'))
      return { ok: true, data: { path } }
    } catch (error) {
      return { ok: false, error: { code: 'INTERNAL', message: `Could not export the model: ${(error as Error).message}` } }
    }
  })
  handle(Channels.sketchOpen, async (event): Promise<IpcResult<{ name: string; text: string } | null>> => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = { title: 'Open an Arduino sketch', properties: ['openFile' as const], filters: [{ name: 'Arduino sketch', extensions: ['ino'] }] }
    const picked = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
    const path = picked.filePaths[0]
    if (picked.canceled || !path) return { ok: true, data: null }
    try {
      return { ok: true, data: await readSketch(path) }
    } catch (error) {
      return { ok: false, error: { code: 'VALIDATION', message: (error as Error).message } }
    }
  })
  handle(Channels.sketchExport, async (event, payload: unknown): Promise<IpcResult<{ path: string } | null>> => {
    const parsed = sketchSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: { code: 'VALIDATION', message: 'The sketch is too large to export.' } }
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Export Arduino sketch',
      defaultPath: join(app.getPath('documents'), `${safeFileName(parsed.data.name)}.ino`),
      filters: [{ name: 'Arduino sketch', extensions: ['ino'] }],
    }
    const picked = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
    if (picked.canceled || !picked.filePath) return { ok: true, data: null }
    try {
      return { ok: true, data: { path: await writeSketch(picked.filePath, parsed.data.text) } }
    } catch (error) {
      return { ok: false, error: { code: 'INTERNAL', message: (error as Error).message } }
    }
  })
  handle(Channels.viewportSavePng, async (event, payload: unknown): Promise<IpcResult<{ path: string } | null>> => {
    const parsed = savePngSchema.safeParse(payload)
    if (!parsed.success) {
      return { ok: false, error: { code: 'VALIDATION', message: parsed.error.issues.map((i) => i.message).join('; ') } }
    }
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Save image of the view',
      defaultPath: join(app.getPath('pictures'), `${safeFileName(parsed.data.name)}.png`),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    }
    const picked = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
    if (picked.canceled || !picked.filePath) return { ok: true, data: null }
    try {
      const path = await writeConfirmedFile(picked.filePath, '.png', (target) => writeFile(target, parsed.data.bytes))
      return { ok: true, data: { path } }
    } catch (e) {
      return { ok: false, error: { code: 'INTERNAL', message: `Could not write the image: ${(e as Error).message}` } }
    }
  })

  const binaryPath = engineBinaryPath()
  engine = new EngineSupervisor({ binaryPath, log: (line, level) => logger.write(level ?? 'info', 'engine', line) })
  const diagnostics = createDiagnostics({
    logger,
    databasePath: dbPath,
    schemaVersion: () => schemaVersion(db!),
    backupDatabase: (path) => db!.backup(path),
    recordingsDirectory: recordingsDir,
    versions: () => ({ app: app.getVersion(), engine: engine!.status.engineVersion, electron: process.versions.electron }),
    os: () => ({ platform: process.platform, arch: process.arch, release: release() }),
    graphicsPreference: () => preference,
    gpuInfo: () => app.getGPUInfo('basic'),
  })
  const diagnosticsHandlers = createDiagnosticsHandlers({
    ...diagnostics,
    openLogFolder: async () => {
      await mkdir(logger.directory, { recursive: true })
      const error = await shell.openPath(logger.directory)
      if (error) throw new Error(error)
    },
    logRendererError: (message) => logger.write('error', 'renderer', message),
  })
  const dataOverview = createDataOverviewHandler({
    async read() {
      // Model and terrain imports share the flat, content-addressed assets folder.
      const files = await readdir(assetsDir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      let modelBytes = 0
      let terrainBytes = 0
      for (const file of files) {
        if (!file.isFile() || !/^[a-f0-9]{64}\.(glb|gltf|asc)$/.test(file.name)) continue
        const current = await lstat(join(assetsDir, file.name)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
        if (!current?.isFile()) continue
        if (file.name.endsWith('.asc')) terrainBytes += current.size
        else modelBytes += current.size
      }
      return { path: root, databaseBytes: (await lstat(dbPath)).size, modelBytes, terrainBytes }
    },
    async open(target) {
      const path = target === 'open-folder'
        ? root
        : thirdPartyNoticesPath(app.isPackaged, process.resourcesPath, app.getAppPath())
      const error = await shell.openPath(path)
      if (error) throw new Error(error)
    },
  })
  handle(Channels.dataOverview, (_event, payload) => dataOverview(payload))
  handle(Channels.diagnosticsOpenLogFolder, (_event, payload) => diagnosticsHandlers.openLogFolder(payload))
  handle(Channels.diagnosticsSave, (_event, payload) => {
    const win = mainWindow!
    return diagnosticsHandlers.save(payload, async () => {
      const picked = await dialog.showSaveDialog(win, {
        title: 'Save diagnostics',
        defaultPath: join(app.getPath('documents'), 'vinci-diagnostics.zip'),
        filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
      })
      return picked.canceled ? undefined : picked.filePath
    })
  })
  on(Channels.rendererError, (_event, payload) => diagnosticsHandlers.rendererError(payload))
  if (!readOnly) recorder = new SessionRecorder(recordings, (id) => repos.projects.get(id).name, app.getVersion(), () => engine!.status)
  if (!existsSync(binaryPath)) logger.write('error', 'engine', `[engine] binary not found at ${binaryPath}`)

  const versions = () => {
    // engine-core/src/lib.rs:40 takes its version from the workspace Cargo manifest.
    const engineVersion = engine!.status.engineVersion ?? /^version\s*=\s*"([^"]+)"/m.exec(engineManifest)?.[1]
    if (!engineVersion) throw new Error('The engine version is unavailable.')
    return { appVersion: app.getVersion(), engineVersion }
  }
  const projectTransfer = new ProjectTransfer(() => db!, repos, folders, versions)
  const measured = new MeasuredStore(() => db!, repos, measuredDir, versions, recordings)
  if (!readOnly) {
    try {
      measured.recover()
    } catch (error) {
      console.error('[measured] log recovery failed', error)
    }
  }
  const snapshotFilters = [{ name: 'Vinci aircraft snapshot', extensions: [SNAPSHOT_EXTENSION] }]
  const measuredHandlers = createMeasuredHandlers(measured, async (kind) => {
    const options = {
      title: kind === 'log' ? 'Import measured log' : 'Import aircraft snapshot',
      properties: ['openFile' as const],
      filters: kind === 'log' ? [{ name: 'Measured flight log', extensions: ['ulg', 'csv'] }] : snapshotFilters,
    }
    const picked = await (mainWindow ? dialog.showOpenDialog(mainWindow, options) : dialog.showOpenDialog(options))
    return picked.canceled ? undefined : picked.filePaths[0]
  }, async (defaultPath) => {
    const options = { title: 'Export aircraft snapshot', defaultPath, filters: snapshotFilters }
    const picked = await (mainWindow ? dialog.showSaveDialog(mainWindow, options) : dialog.showSaveDialog(options))
    return picked.canceled ? undefined : picked.filePath
  })
  for (const [channel, handler] of Object.entries(measuredHandlers)) {
    handle(channel, (_event, payload) => handler(payload))
  }
  const projectFilters = [{ name: 'Vinci project', extensions: [PROJECT_EXTENSION] }]
  let restoring = false
  const dataSafetyHandlers = createDataSafetyHandlers({
    listBackups: () => listDatabaseBackups(copies),
    async restore(id) {
      if (restoring) throw new ConflictError('A database restore is already in progress.')
      restoring = true
      try {
        const restored = await restoreDatabase(dbPath, id, () => {
          if (!readOnly && repos.runs.listOpen().length) throw new ConflictError('Finish recording before restoring a database copy.')
          return db
        }, (reopened) => { db = reopened })
        // The old renderer still has its assembly in memory and saves on unload.
        // Leave its connection closed until the app restarts.
        restored.close()
        restartRequested = true
        setImmediate(() => app.quit())
        return null
      } catch (error) {
        restoring = false
        throw error
      }
    },
    async exportProject({ id, recordings }) {
      const options = {
        title: 'Export project',
        defaultPath: join(app.getPath('documents'), `${safeFileName(repos.projects.get(id).name)}.${PROJECT_EXTENSION}`),
        filters: projectFilters,
      }
      const picked = await (mainWindow ? dialog.showSaveDialog(mainWindow, options) : dialog.showSaveDialog(options))
      if (picked.canceled || !picked.filePath) return null
      const path = await writeConfirmedFile(picked.filePath, `.${PROJECT_EXTENSION}`,
        (target) => projectTransfer.export(id, recordings, target))
      return { path }
    },
    async importProject() {
      if (readOnly) throw new ConflictError('Data recovery mode is read-only.')
      const options = { title: 'Import project', properties: ['openFile' as const], filters: projectFilters }
      const picked = await (mainWindow ? dialog.showOpenDialog(mainWindow, options) : dialog.showOpenDialog(options))
      if (picked.canceled || !picked.filePaths[0]) return null
      return projectTransfer.import(picked.filePaths[0])
    },
  })
  const prices = new PriceService({
    file: join(app.getPath('userData'), 'prices.json'),
    // Electron's own network stack, so a system proxy is respected.
    fetch: (url, init) => net.fetch(url, init),
    components: () => repos.components.list().filter((c) => c.origin === 'built-in'),
  })
  handle(Channels.componentsRefreshPrices, async (_event, payload: unknown): Promise<IpcResult<PriceRefresh>> => {
    const force = (payload as { force?: unknown } | null)?.force
    if (typeof force !== 'boolean') return { ok: false, error: { code: 'VALIDATION', message: 'force must be true or false' } }
    try {
      return { ok: true, data: await prices.refresh(force) }
    } catch (e) {
      console.error('[prices] refresh failed', e)
      return { ok: false, error: { code: 'INTERNAL', message: 'The prices could not be saved. See application log.' } }
    }
  })
  const ollama = new Ollama()
  handle(Channels.assistantModels, async () => ({ ok: true, data: await ollama.models() }))
  handle(Channels.assistantCancel, () => {
    ollama.cancel()
    return { ok: true, data: null }
  })
  handle(Channels.assistantChat, async (_event, payload: unknown): Promise<IpcResult<AssistantChatReply>> => {
    const input = assistantChatSchema.safeParse(payload)
    if (!input.success) return { ok: false, error: { code: 'VALIDATION', message: 'The question is too long for the local model.' } }
    try {
      return { ok: true, data: await ollama.chat(input.data) }
    } catch (e) {
      if (!(e instanceof OllamaError)) console.error('[assistant] chat failed', e)
      return { ok: false, error: { code: 'INTERNAL', message: e instanceof OllamaError ? e.message : 'The local model failed. See application log.' } }
    }
  })
  handle(Channels.assistantMcp, () => ({
    ok: true,
    data: { command: 'node', args: [app.isPackaged ? join(process.resourcesPath, 'mcp', 'blaze-mcp.mjs') : join(app.getAppPath(), 'out/mcp/blaze-mcp.mjs'), '--data', app.getPath('userData')] },
  }))
  const handlers = createHandlers(repos, () => ({
    engine: engine!.status,
    database: { path: dbPath, schemaVersion: schemaVersion(db!) },
    app: {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: `${process.platform}-${process.arch}`,
    },
  }), prices.overlay)
  for (const [channel, handler] of Object.entries({ ...handlers, ...dataSafetyHandlers, ...createTerrainHandlers(repos, assetsDir), ...createRecordingHandlers(recordings) })) {
    handle(channel, (_event, payload: unknown) =>
      readOnly && channel === Channels.runsDelete ? readOnlyError : handler(payload))
  }
  for (const [channel, handler] of Object.entries(createRecordingVerifyHandlers(recordings, binaryPath))) {
    handle(channel, (event, payload: unknown) => handler(event.sender, payload))
  }
  handle(Channels.recordingPrintReportPdf, (event, payload: unknown) => handlePrintReportPdf(payload, async () => {
    const win = mainWindow!
    return printCurrentReportPdf(event.sender, async (id) => {
      const run = await recordings.get(id)
      return run.title ?? undefined
    }, async (fileName) => {
      const picked = await dialog.showSaveDialog(win, {
        title: 'Save report as PDF', defaultPath: join(app.getPath('documents'), fileName),
        filters: [{ name: 'PDF document', extensions: ['pdf'] }],
      })
      return picked.canceled ? undefined : picked.filePath
    })
  }))
  const analysis = createAnalysisHandlers({
    folder: analyserFolder(app.isPackaged, process.resourcesPath, app.getAppPath()),
    async pickFile(title, defaultName, filter) {
      const options = { title, defaultPath: join(app.getPath('documents'), defaultName), filters: [filter] }
      const picked = await (mainWindow ? dialog.showSaveDialog(mainWindow, options) : dialog.showSaveDialog(options))
      return picked.canceled ? undefined : picked.filePath
    },
    async pickFolder(title) {
      const options = { title, properties: ['openDirectory' as const, 'createDirectory' as const] }
      const picked = await (mainWindow ? dialog.showOpenDialog(mainWindow, options) : dialog.showOpenDialog(options))
      return picked.canceled ? undefined : picked.filePaths[0]
    },
  })
  handle(Channels.analysisExportCsv, (_event, payload) => analysis.exportCsv(payload))
  handle(Channels.analysisExportDesign, (_event, payload) => analysis.exportDesign(payload))
  handle(Channels.analysisRunAero, (_event, payload) => analysis.runAero(payload))
  handle(Channels.analysisExportInputs, (_event, payload) => analysis.exportInputs(payload))
  handle(Channels.analysisPrintPdf, async (event, payload) => {
    const result = await printAnalysisPdf(event.sender, payload, async (fileName) => {
      const options = { title: 'Save analysis report as PDF', defaultPath: join(app.getPath('documents'), fileName), filters: [{ name: 'PDF document', extensions: ['pdf'] }] }
      const picked = await (mainWindow ? dialog.showSaveDialog(mainWindow, options) : dialog.showSaveDialog(options))
      return picked.canceled ? undefined : picked.filePath
    })
    // The header's Export report opens the saved PDF at once, in the system's PDF viewer.
    if (result.ok && result.data && (payload as { summary?: unknown }).summary === true) void shell.openPath(result.data.path)
    return result
  })
  // Same validation and storage as the async save; used only while a window unloads.
  on(Channels.assemblySaveSync, (event, payload: unknown) => {
    event.returnValue = db?.open && !readOnly ? handlers[Channels.assemblySave]!(payload) : readOnlyError
  })

  handle(Channels.engineDropTest, (_event, payload) => dropTest(engine!, payload))
  handle(Channels.engineFlightStart, async (_event, payload) => {
    const result = await flightStartForView(engine!, payload, recorder)
    if (result.ok) {
      localUnreal.reset()
      localUnreal.publish(result.data.diagnostic)
    }
    return result
  })
  handle(Channels.engineFlightStep, async (_event, payload) => {
    const result = await flightStepForView(engine!, payload, recorder)
    if (result.ok) localUnreal.publish(result.data.diagnostic)
    return result
  })
  handle(Channels.engineFlightEnd, (_event, payload) => {
    if (payload === undefined || payload === engine!.sessionId) localUnreal.flightEnded()
    return flightEnd(engine!, recorder, payload)
  })
  handle(Channels.engineScenarioRun, (_event, payload) => scenarioRun(engine!, payload, recorder))
  handle(Channels.engineStepTest, (_event, payload) => stepTest(engine!, payload, recorder))

  engine.on('status', (status) => {
    if ((status.state === 'restarting' || status.state === 'failed') && status.lastError) recorder?.failFlight(status.lastError)
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send(Channels.engineStatusChanged, status)
  })
  engine.start()

  mainWindow = createWindow()
  // 'closed', not 'close': a cancelled close must not end recording.
  mainWindow.on('closed', () => {
    mainWindow = null
    void recorder?.shutdown('window closed')
  })
}

app.on('window-all-closed', () => app.quit())

let quitting = false
app.on('before-quit', (event) => {
  void localUnreal.stop()
  void sitl.stop()
  if (quitting || !engine) return
  event.preventDefault()
  quitting = true
  // Never let a stuck engine keep the app alive: give it 3 s, then quit regardless.
  const deadline = new Promise<void>((resolve) => setTimeout(resolve, 3000))
  const closeRecordings = recorder?.shutdown('app quit')
  const closeCsvExports = recordingCsv?.shutdown()
  const shutdown = Promise.allSettled([closeRecordings, closeCsvExports, engine.stop()]).then(() => logger.flush())
  void Promise.race([shutdown, deadline]).finally(() => app.quit())
})

// The database must outlive the windows: closing a window runs its unload handler,
// which saves the last edit synchronously. `will-quit` fires after all windows closed.
app.on('will-quit', () => {
  twinReceiver?.close()
  shutdownHullWorkers()
  if (db?.open) db.close()
  db = null
  if (restartRequested) {
    app.relaunch()
    app.exit()
  }
})
