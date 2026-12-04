import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Link, useParams } from 'react-router'
import { Vector3 } from 'three'
import type { AssemblyDocument, FlightSensorsDoc, Project } from '../../../electron/ipc/contract'
import { PageHeader } from '@/components/page-header'
import { EmptyState, Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import type { TuningOverrides } from '@/domain/controller-params'
import { thrustFactorReadout } from '@/domain/thrust-curve'
import { readFlightDeviceButtons, readInputCalibration, readPref, readRecordRuns, writeFlightDeviceButtons, writePref, writeRecordRuns } from '@/lib/prefs'
import { runChecks } from '@/domain/checks'
import { lowestPoint } from '@/domain/collisions'
import { terrainHeightAt } from '@/domain/terrain'
import { isTwinWorldId, TWIN_WORLDS, TWIN_WORLD_IDS, type TwinWorldId } from '@/domain/twin-worlds'
import { getApi, unwrap } from '@/services/api'
import { useProjects } from '@/stores/projects'
import { useComponents } from '@/stores/components'
import { useSystem } from '@/stores/system'
import { useTerrainGrid } from '../workshop/environment/terrain-preview'
import { buildFrame, type FrameGeometry } from '@/three/frame-geometry'
import { useAssembly } from '../workshop/assembly-store'
import { worldMatrix } from '../workshop/assembly-ops'
import { useAssets } from '../workshop/asset-store'
import { useComponentIndex } from '../workshop/component-index'
import { checkInput } from '../workshop/check-input'
import { resolveLinks, type ComponentIndex } from '../workshop/links'
import { massBodies, massState, type MassState } from '../workshop/mass-input'
import { useWorkshopView } from '../workshop/view-store'
import { createLiveCalibratedInputReader, gamepads, type LiveCalibratedInput } from '../input/device-input'
import { NO_DEVICES, type DeviceHandle } from '../input/gamepads'
import { LIVE_CAPACITY, LIVE_WINDOW_S, LiveGraphs } from '../telemetry/LiveGraphs'
import { useLiveTelemetry } from '../telemetry/use-live-telemetry'
import { DebugPanel, endReason } from './DebugPanel'
import { EngineFlightSource, idleFrame } from './EngineFlightSource'
import { FlightCommandControls, FlightInputSelector, FlightPauseControls } from './FlightControls'
import { FlightSetup } from './FlightSetup'
import { FlightViewport } from './FlightViewport'
import { cameraMount } from './camera-view'
import { DigitalTwin } from './DigitalTwin'
import type { AutoCommand, FlightFrame, FlightMode, Px4Sticks } from './frame'
import { flightCommandActions, flightPause, flightPauseAction, inputBlocker, pauseLabels, selectFlightCommand, type InputBlocker, type PauseReason } from './flight-controls'
import { createDeviceButtonEdges, runDeviceButton } from './device-buttons'
import { FLIGHT_MODE_LABELS, flightStartWithTuning } from './flight-mode'
import { FlightModeStatus } from './FlightModeStatus'
import { PixhawkFirmware } from './PixhawkFirmware'
import { assemblyThrust, collisionIndicator, instabilityIndicator, layoutIndicator, massIndicator } from './indicators'
import { conditionsOf, EMPTY_CONDITIONS, enginePayload, flightGate, terrainLandingWarning, type FlightConditions } from './readiness'
import { rateLoopLabel, sensorSources } from './sensors/settings'
import { SensorNotice } from './sensors/SensorSection'
import { mapPx4Sticks, mapSticks, STICK_KEYS, updateHeadingHold, type HeadingHold } from './sticks'

const autopilotSensorLabels = {
  imu: 'IMU',
  compass: 'Compass',
  barometer: 'Barometer',
  gps: 'GPS',
  positionEstimator: 'Position estimation',
} as const

type AutopilotSensors = Record<keyof typeof autopilotSensorLabels, boolean>

export default function FlightPage() {
  const { projectId } = useParams()
  const projects = useProjects((s) => s.projects)
  const loading = useProjects((s) => s.loading)
  const error = useProjects((s) => s.error)
  useEffect(() => { void useProjects.getState().load() }, [])
  if (!projectId) return <>
    <PageHeader title="Flight Simulator" />
    <div className="mx-auto w-full max-w-[1600px] px-6 pb-10 pt-5">
      <Section title="Open a project" count={projects.length}>
        {error ? <EmptyState>{error}</EmptyState> : projects.length === 0 ? <EmptyState>{loading ? 'Loading…' : 'No projects yet. Create one on the Dashboard.'}</EmptyState> :
          <ul className="border-t border-line">{projects.map((p) => <li key={p.id} className="border-b border-line/60"><Link to={`/flight/${p.id}`} className="block py-2 text-[13px] hover:text-accent">{p.name}</Link></li>)}</ul>}
      </Section>
    </div>
  </>
  const project = projects.find((p) => p.id === projectId)
  if (!project) return <EmptyState>{error ?? (loading ? 'Loading…' : 'This project no longer exists.')}</EmptyState>
  return <LoadFlight key={project.id} project={project} />
}

function LoadFlight({ project }: { project: Project }) {
  const doc = useAssembly((s) => s.projectId === project.id ? s.doc : null)
  const assemblyError = useAssembly((s) => s.error)
  const components = useComponentIndex()
  const assets = useAssets((s) => s.assets)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    const load = async () => {
      // Preserve pending workshop edits before switching the shared assembly store.
      await useAssembly.getState().flush()
      if (useAssembly.getState().projectId !== project.id || !useAssembly.getState().doc) await useAssembly.getState().load(project.id)
      await Promise.all([useComponents.getState().load(), useAssets.getState().load()])
      if (useComponents.getState().error) throw new Error(useComponents.getState().error!)
      if (alive) setReady(true)
    }
    void load().catch((e: unknown) => { if (alive) setError((e as Error).message) })
    return () => { alive = false }
  }, [project.id])
  const geo = useMemo(() => doc ? buildFrame(project.frameType, doc.frame, doc.motors) : null, [doc, project.frameType])
  const mass = useMemo(() => doc && geo ? massState(doc, geo, components, assets) : null, [doc, geo, components, assets])
  const display = useMemo(() => doc ? resolveLinks(doc, components) : null, [doc, components])
  if (error || assemblyError) return <EmptyState>{error ?? assemblyError}</EmptyState>
  if (!ready || !doc || !display || !geo || !mass) return <EmptyState>Loading flight build…</EmptyState>
  return <FlightRun project={project} doc={doc} display={display} geo={geo} mass={mass} components={components} />
}

function heading(frame: FlightFrame) {
  const [x, y, z, w] = frame.quaternion
  return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
}

type InputStatus = { paused: PauseReason | null; blocker: InputBlocker | null; sticks: Px4Sticks | null }
const readyInput: InputStatus = { paused: null, blocker: null, sticks: null }

function sameSticks(a: Px4Sticks | null, b: Px4Sticks | null) {
  return a === b || (a !== null && b !== null && Object.is(a.forward, b.forward) && Object.is(a.right, b.right)
    && Object.is(a.yawRight, b.yawRight) && Object.is(a.throttle, b.throttle))
}

function FlightRun({ project, doc, display, geo, mass, components }: {
  project: Project; doc: AssemblyDocument; display: AssemblyDocument; geo: FrameGeometry; mass: MassState; components: ComponentIndex
}) {
  const assets = useAssets((s) => s.assets)
  const engineState = useSystem((s) => s.engine?.state)
  const conditions = conditionsOf(doc)
  const sources = useMemo(() => sensorSources(doc.parts, components), [doc.parts, components])
  const [autopilotSensorOverrides, setAutopilotSensorOverrides] = useState<Partial<AutopilotSensors>>({})
  const [localUnrealOpen, setLocalUnrealOpen] = useState(false)
  const [localUnrealError, setLocalUnrealError] = useState<string>()
  const [openingLocalUnreal, setOpeningLocalUnreal] = useState(false)
  const ownsLocalUnreal = useRef(false)
  useEffect(() => () => {
    if (ownsLocalUnreal.current) void getApi().viewport.closeLocalUnreal()
    ownsLocalUnreal.current = false
  }, [project.id])
  useEffect(() => {
    if (!localUnrealOpen) return
    let active = true
    const timer = setInterval(() => {
      void getApi().viewport.localUnrealStatus().then((result) => {
        if (!active) return
        const status = unwrap(result)
        setLocalUnrealOpen(status.open)
        setLocalUnrealError(status.error)
      }).catch((error) => { if (active) setLocalUnrealError(String(error)) })
    }, 750)
    return () => { active = false; clearInterval(timer) }
  }, [localUnrealOpen])
  const [managedSitl, setManagedSitl] = useState(false)
  const [startingSitl, setStartingSitl] = useState(false)
  const [sitlError, setSitlError] = useState<string>()
  const ownsSitl = useRef(false)
  useEffect(() => () => {
    if (ownsSitl.current) void getApi().viewport.stopSitl()
    ownsSitl.current = false
  }, [project.id])
  const [exportPending, setExportPending] = useState(false)
  const [exportError, setExportError] = useState<string>()
  const worldPref = `flight.world.${project.id}`
  const [worldId, setWorldId] = useState<TwinWorldId | undefined>(() => {
    const saved = readPref<unknown>(worldPref, null)
    return isTwinWorldId(saved) ? saved : undefined
  })
  const world = worldId ? TWIN_WORLDS[worldId] : undefined
  const windowsSitlAvailable = navigator.userAgent.includes('Windows')
  const localUnrealAvailable = windowsSitlAvailable || navigator.userAgent.includes('Linux')
  const autopilotSensors: AutopilotSensors = {
    imu: windowsSitlAvailable || sources.flightControllerPartId.length > 0,
    compass: windowsSitlAvailable && sources.flightControllerPartId.length > 0,
    barometer: sources.flightControllerPartId.length > 0,
    gps: sources.gpsPartId.length > 0,
    positionEstimator: true,
    ...autopilotSensorOverrides,
  }

  const setConditions = (label: string, patch: Partial<FlightConditions>) =>
    useAssembly.getState().edit(label, (d) => ({ ...d, flight: { ...(d.flight ?? EMPTY_CONDITIONS), ...patch } }))
  // The assembly's engine payload (or what is still missing), then the user's flight conditions on top.
  const simulationDoc = useMemo(() => world ? { ...doc, environment: world.environment } : doc, [doc, world])
  const terrainId = simulationDoc.environment?.terrain?.assetId
  const terrain = useTerrainGrid(terrainId)
  const payload = useMemo(() => enginePayload(simulationDoc, geo, components, assets, { terrain }), [simulationDoc, geo, components, assets, terrain])
  const landingWarning = useMemo(() => terrainLandingWarning(payload), [payload])
  const gate = useMemo(() => flightGate(payload, conditions), [payload, conditions])
  const engineBlock = engineState === 'connected' ? null : 'The engine is not connected.'
  const idle = useMemo(() => {
    let position: [number, number, number] = payload.ok ? payload.payload.startPositionM : [0, 0, 0]
    const grid = terrain?.grid
    const height = grid && terrainHeightAt(grid, 0, 0)
    if (height !== undefined) {
      // Preview only. The engine resolves the actual start from the collision shapes and clearance.
      position = [0, 0, height - lowestPoint(massBodies(doc, geo, components, assets))]
    }
    return idleFrame(mass.motors.length, position, mass.mp.com ?? [0, 0, 0])
  }, [mass, payload, terrain, doc, geo, components, assets])
  const [recordRuns, setRecordRuns] = useState(readRecordRuns)
  const [showLive, setShowLive] = useState(() => readPref<unknown>('flight.liveTelemetry', false) === true)
  const liveOpen = useRef(showLive)
  const [samplesEnabled, setSamplesEnabled] = useState(false)
  const [runSensorMode, setRunSensorMode] = useState<FlightSensorsDoc['mode']>()
  const liveTelemetry = useLiveTelemetry(LIVE_WINDOW_S, LIVE_CAPACITY)
  const [recordingId, setRecordingId] = useState<string>()
  const [recordingError, setRecordingError] = useState<string>()
  const [runBytes, setRunBytes] = useState<number>()
  const [totalBytes, setTotalBytes] = useState<number>()
  const [frame, setFrame] = useState(idle)
  const latest = useRef(idle)
  const historyRef = useRef<FlightFrame[]>([])
  const [history, setHistory] = useState<FlightFrame[]>([])
  const [mode, setMode] = useState<FlightMode>('attitudeHold')
  const selectedMode = useRef<FlightMode>('attitudeHold')
  const [device, setDevice] = useState<DeviceHandle | null>(null)
  const devices = useSyncExternalStore(gamepads.subscribe, gamepads.getDevices, () => NO_DEVICES)
  const deviceOptions = devices.map(({ id, index, connection, mapping }) => ({
    id, index, connection, mapping, calibrated: readInputCalibration(id).status === 'saved',
  }))
  const selectedDevice = deviceOptions.find(({ id, index }) => id === device?.id && index === device.index)
  const deviceBlocked = device !== null && (mode === 'attitudeHold' || !selectedDevice?.calibrated)
  const [inputStatus, setInputStatus] = useState(readyInput)
  const updateRunInput = useRef<((event: 'pause' | 'resume' | 'input', issue?: InputBlocker) => InputStatus) | null>(null)
  const activeCommand = useRef<AutoCommand | null>(null)
  const [command, setCommand] = useState<AutoCommand | null>(null)
  const [takeoffHeight, setTakeoffHeight] = useState<string | null>('')
  const liveTakeoffHeight = useRef(takeoffHeight)
  const [buttonsEnabled, setButtonsEnabled] = useState(readFlightDeviceButtons)
  const liveButtonsEnabled = useRef(buttonsEnabled)
  const runDeviceControls = useRef<{ pause: () => void; command: (next: AutoCommand | null) => void; resetButtons: () => void } | null>(null)
  const [saved, setSaved] = useState<TuningOverrides | null>(null)
  const [tuningError, setTuningError] = useState<string | null>(null)
  const [tuningAttempt, setTuningAttempt] = useState(0)
  useEffect(() => {
    let alive = true
    async function load() {
      try {
        const result = await getApi().tuning.get(project.id)
        if (!alive) return
        if (result.ok) setSaved(result.data.overrides)
        else setTuningError(result.error.message)
      } catch (error) {
        if (alive) setTuningError((error as Error).message)
      }
    }
    void load()
    return () => { alive = false }
  }, [project.id, tuningAttempt])
  const tuning = saved === null ? null : flightStartWithTuning(mode, saved, gate.ok ? gate.thrustFit : null)
  const [running, setRunning] = useState(false)
  const [externalSession, setExternalSession] = useState<string>()
  const dismissedSession = useRef<string | undefined>(undefined)
  const waitForExternalIdle = useRef(false)
  useEffect(() => {
    if (running || startingSitl || managedSitl || externalSession || localUnrealOpen || openingLocalUnreal) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const packet = unwrap(await getApi().viewport.twinFrame(project.id))
        if (!active) return
        if (!packet) waitForExternalIdle.current = false
        if (!waitForExternalIdle.current && packet && packet.sessionId !== dismissedSession.current) {
          setExternalSession(packet.sessionId)
          return
        }
      } catch {
        // A disconnected external viewer must not interrupt the local simulator.
      }
      if (active) timer = setTimeout(() => void poll(), 500)
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [project.id, running, startingSitl, managedSitl, externalSession, localUnrealOpen, openingLocalUnreal])
  const [engineError, setEngineError] = useState<string | null>(null)
  const source = useRef<EngineFlightSource | null>(null)
  const teardown = useRef<(() => void) | null>(null)
  const flushHandle = useRef<number | null>(null)
  const keys = useRef(new Set<string>())
  const headingHold = useRef<HeadingHold | null>(null)
  const [heldHeading, setHeldHeading] = useState(() => heading(idle))
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set())
  const sticksRegion = useRef<HTMLDivElement>(null)
  const tolerance = useWorkshopView((s) => s.balanceTolerance)
  const clearKeys = () => {
    keys.current.clear()
    headingHold.current = updateHeadingHold(headingHold.current, keys.current, heading(latest.current))
    setHeldHeading(headingHold.current.headingRad)
    setPressed(new Set())
  }
  // The source publishes at most one frame per animation frame; React state follows at the render rate, once.
  const flush = () => {
    flushHandle.current = null
    setFrame(latest.current)
    setHistory(historyRef.current)
  }
  const onFrame = (next: FlightFrame) => {
    latest.current = next
    // Retain time, not a fixed sample count.
    historyRef.current = [...historyRef.current.filter((f) => f.timeS >= next.timeS - 2 && f.timeS < next.timeS), next]
    if (next.ended) {
      if (flushHandle.current !== null) cancelAnimationFrame(flushHandle.current)
      flush()
      stopSource()
      setRunning(false)
      keys.current.clear()
      setPressed(new Set())
    } else if (flushHandle.current === null) flushHandle.current = requestAnimationFrame(flush)
  }
  const stopSource = () => {
    source.current?.stop()
    source.current = null
    teardown.current?.()
    teardown.current = null
    updateRunInput.current = null
    runDeviceControls.current = null
    activeCommand.current = null
    setInputStatus(readyInput)
    setCommand(null)
  }
  useEffect(() => {
    const held = keys.current
    const blur = () => {
      updateRunInput.current?.('input', 'blur')
      keys.current.clear()
      headingHold.current = updateHeadingHold(headingHold.current, keys.current, heading(latest.current))
      setHeldHeading(headingHold.current.headingRad)
      setPressed(new Set())
    }
    const visibility = () => { if (document.hidden) blur() }
    window.addEventListener('blur', blur)
    document.addEventListener('visibilitychange', visibility)
    // The flight conditions are saved with the project: like the workshop, save pending edits when
    // leaving (the workshop reloads the assembly on entry) and synchronously when the window closes.
    const onUnload = () => useAssembly.getState().flushSync()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      void useAssembly.getState().flush()
      source.current?.stop()
      teardown.current?.()
      if (flushHandle.current !== null) cancelAnimationFrame(flushHandle.current)
      held.clear()
      window.removeEventListener('blur', blur)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])
  const chooseMode = (next: FlightMode) => {
    if ((running || device !== null) && next === 'attitudeHold') return
    selectedMode.current = next
    setMode(next)
  }
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const api = getApi()
    async function refresh() {
      const [total, run] = await Promise.allSettled([
        api.recording?.totalSize(),
        recordingId ? api.runs.get?.(recordingId) : undefined,
      ])
      if (!active) return
      if (total.status === 'fulfilled' && total.value?.ok) setTotalBytes(total.value.data)
      const current = run.status === 'fulfilled' && run.value?.ok ? run.value.data : null
      if (current?.bytes != null) setRunBytes(current.bytes)
      if (current && !current.open && current.incomplete && current.status === 'failed' && current.endReason) setRecordingError(current.endReason)
      if (recordingId && (running || current?.open)) timer = setTimeout(() => void refresh(), 1000)
    }
    void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [recordingId, running])

  const start = () => {
    if (!gate.ok || engineBlock || !tuning || running || deviceBlocked) return
    stopSource()
    setRecordingId(undefined)
    setRecordingError(undefined)
    setRunBytes(undefined)
    setSamplesEnabled(recordRuns || liveOpen.current)
    setRunSensorMode(conditions.sensors?.mode)
    liveTelemetry.reset()
    const next = new EngineFlightSource(getApi().engine, {
      ...gate.input, ...tuning.session,
      ...(recordRuns ? { recording: { projectId: project.id, title: 'Flight Simulator' } } : {}),
    }, {
      liveTelemetry: { ...liveTelemetry, isOpen: () => liveOpen.current },
      onRecording: ({ recordingId, recordingError }) => {
        if (recordingId) setRecordingId(recordingId)
        if (recordingError) setRecordingError(recordingError)
      },
    })
    const readDevice = selectedDevice ? createLiveCalibratedInputReader(selectedDevice) : null
    let inputStatus = readyInput
    const buttonEdges = createDeviceButtonEdges()
    const readButtons = (input: LiveCalibratedInput | null) =>
      liveButtonsEnabled.current && selectedMode.current !== 'attitudeHold' ? input?.buttons : undefined
    // Use held buttons at Start as the baseline for the first flight step.
    buttonEdges(readButtons(readDevice?.() ?? null), true)

    const updateInput = (event: 'pause' | 'resume' | 'input', issue?: InputBlocker, input = readDevice?.() ?? null) => {
      const blocker = readDevice ? issue ?? inputBlocker(input, document.hasFocus() && !document.hidden) : null
      const paused = flightPause(inputStatus.paused, event, blocker)
      const sticks = issue === 'disconnect' || !input?.connected ? null : input.sticks
      if (issue) buttonEdges(undefined)
      if (paused !== inputStatus.paused) {
        buttonEdges(blocker ? undefined : readButtons(input), true)
        next.resetStepClock()
        clearKeys()
      }
      if (paused !== inputStatus.paused || blocker !== inputStatus.blocker || !sameSticks(sticks, inputStatus.sticks)) {
        inputStatus = { paused, blocker, sticks }
        setInputStatus(inputStatus)
      }
      return inputStatus
    }
    const togglePause = (input = readDevice?.() ?? null) => {
      const status = updateInput(inputStatus.paused ? 'resume' : 'pause', undefined, input)
      if (status.paused === null) sticksRegion.current?.focus()
    }
    const chooseCommand = (command: AutoCommand | null, status: InputStatus) => {
      if (status.paused !== null) return
      activeCommand.current = selectFlightCommand(activeCommand.current, command, selectedMode.current, status.paused)
      setCommand(activeCommand.current)
      sticksRegion.current?.focus()
    }
    runDeviceControls.current = {
      pause: () => togglePause(),
      command: (command) => chooseCommand(command, updateInput('input')),
      resetButtons: () => { buttonEdges(undefined) },
    }
    const unsubscribe = [
      next.subscribe(onFrame),
      next.onError((message) => {
        stopSource()
        setEngineError(message)
        setRunning(false)
        clearKeys()
      }),
    ]
    if (selectedDevice) {
      unsubscribe.push(gamepads.subscribe((event) => {
        if (event === 'disconnect' && !gamepads.getDevices().some(({ id, index }) => id === selectedDevice.id && index === selectedDevice.index)) {
          updateInput('input', 'disconnect')
        }
      }))
    }
    updateRunInput.current = updateInput
    source.current = next
    teardown.current = () => unsubscribe.forEach((u) => u())
    clearKeys()
    historyRef.current = []
    latest.current = idle
    setHistory([])
    setFrame(idle)
    setEngineError(null)
    setRunning(true)
    headingHold.current = updateHeadingHold(null, keys.current, heading(idle))
    setHeldHeading(headingHold.current.headingRad)
    next.start(() => {
      const sampled = readDevice?.() ?? null
      const before = updateInput('input', undefined, sampled)
      const edges = buttonEdges(before.blocker === null ? readButtons(sampled) : undefined)
      for (const edge of edges) {
        runDeviceButton(edge, {
          ...flightCommandActions(activeCommand.current, liveTakeoffHeight.current, inputStatus.paused !== null,
            (command) => chooseCommand(command, inputStatus)).actions,
          pause: flightPauseAction(inputStatus.paused, inputStatus.blocker, () => togglePause(sampled)),
        }, selectedMode.current, chooseMode)
        if (inputStatus.paused !== before.paused) break
      }
      if (inputStatus.paused !== null || before.paused !== null) return null
      const input = inputStatus
      const currentMode = selectedMode.current
      if (currentMode !== 'attitudeHold') {
        if (activeCommand.current) return { command: activeCommand.current }
        if (readDevice) return input.sticks && { mode: currentMode, sticks: input.sticks }
        return { mode: currentMode, sticks: mapPx4Sticks(keys.current) }
      }
      headingHold.current = updateHeadingHold(headingHold.current, keys.current, heading(latest.current))
      setHeldHeading(headingHold.current.headingRad)
      return mapSticks(keys.current, headingHold.current.headingRad)
    })
    sticksRegion.current?.focus()
  }
  const findings = useMemo(() => runChecks(checkInput(doc, geo, components)), [doc, geo, components])
  const thrust = useMemo(() => assemblyThrust(doc, geo, components, mass, conditions).indicator, [doc, geo, components, mass, conditions])
  const indicators = {
    'Unbalanced mass': massIndicator(mass, tolerance),
    'Motor layout': layoutIndicator(findings, mass, doc.parts.filter((p) => p.kind === 'motor').length),
    'Collisions': collisionIndicator(frame),
    'Thrust / weight': thrust,
    'Instability': instabilityIndicator(history),
  }
  const setpoint = mapSticks(pressed, heldHeading)
  const sticks = mapPx4Sticks(pressed)
  const autopilotModel = () => {
    if (!gate.ok || !payload.ok) return
    const { vehicle, propulsion, aero } = payload.payload
    const { environment, wind, groundEffect, startPositionM, startClearanceM, airDensityKgM3, cutoff } = gate.input
    const mountedCamera = doc.parts.map((part) => cameraMount(doc, geo, part)).find(Boolean)
    return {
      vehicleLoad: { vehicle, propulsion, aero },
      flightStart: { environment, wind, groundEffect, startPositionM, startClearanceM, airDensityKgM3, cutoff },
      motorChannels: vehicle.motors.map((_, index) => index + 1),
      sensorProfile: autopilotSensors,
      twinProjectId: project.id,
      ...(worldId && { twinWorldId: worldId }),
      visualization: {
        camera: mountedCamera ?? { positionM: [doc.frame.motorDiagonal * 0.65, 0, 0.09], quaternion: [0, 0, 0, 1], fovDeg: 60 },
        ...(world && {
          groundColor: world.groundColor,
          obstacleColors: Object.fromEntries(world.props.map(({ obstacle, color }) => [obstacle.id, color])),
          markings: world.markings,
        }),
      },
    }
  }
  const exportAutopilotModel = async () => {
    const model = autopilotModel()
    if (!model || exportPending) return
    setExportPending(true)
    setExportError(undefined)
    try {
      unwrap(await getApi().viewport.saveAutopilotModel(JSON.stringify(model) + '\n'))
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Could not export the autopilot model.')
    } finally {
      setExportPending(false)
    }
  }
  const startSitl = async () => {
    const model = autopilotModel()
    if (!model || startingSitl) return
    if (!model.sensorProfile.imu) {
      setSitlError('Enable the simulated Pixhawk IMU in External autopilot sensors. ArduCopter needs it to start.')
      return
    }
    const channels = model.vehicleLoad.vehicle.motors.map(({ position: [forward, left], spin }) => {
      if (Math.abs(forward) < 1e-5 || Math.abs(left) < 1e-5) return 0
      const channel = forward > 0 ? (left > 0 ? 3 : 1) : (left > 0 ? 2 : 4)
      return spin === (channel <= 2 ? 'ccw' : 'cw') ? channel : 0
    })
    if (channels.length !== 4 || channels.includes(0) || new Set(channels).size !== 4) {
      setSitlError('One-click SITL requires a Quad X with the standard ArduCopter motor rotation directions.')
      return
    }
    setSitlError(undefined)
    setStartingSitl(true)
    ownsSitl.current = true
    try {
      unwrap(await getApi().viewport.startSitl(JSON.stringify({ ...model, motorChannels: channels })))
      if (ownsSitl.current) {
        setManagedSitl(true)
      }
    } catch (error) {
      ownsSitl.current = false
      setSitlError(error instanceof Error ? error.message : 'Could not start SITL.')
    } finally {
      setStartingSitl(false)
    }
  }
  const blockers = gate.ok ? [] : gate.blockers
  const reason = endReason(frame.ended)
  const openLocalUnreal = async () => {
    const model = autopilotModel()
    if (!model || !worldId) return
    setLocalUnrealError(undefined)
    setOpeningLocalUnreal(true)
    ownsLocalUnreal.current = true
    try {
      const opened = unwrap(await getApi().viewport.openUnreal(false, JSON.stringify(model)))
      if (opened && !ownsLocalUnreal.current) void getApi().viewport.closeLocalUnreal()
      else setLocalUnrealOpen(opened)
    } catch (error) {
      setLocalUnrealError(error instanceof Error ? error.message : 'Could not open the Unreal viewer.')
    } finally {
      setOpeningLocalUnreal(false)
    }
  }
  if (managedSitl || externalSession) {
    return <DigitalTwin projectId={project.id} name={project.name} doc={display} geo={geo} idle={idle} worldId={worldId} managedSitl={managedSitl} onBack={() => {
      if (ownsSitl.current) {
        waitForExternalIdle.current = true
        void getApi().viewport.stopSitl()
      }
      ownsSitl.current = false
      setManagedSitl(false)
      dismissedSession.current = externalSession
      setExternalSession(undefined)
    }} />
  }
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="flight-test">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-[12.5px]">
        <h1 className="mr-2 font-semibold">{project.name} · Flight Simulator</h1>
        {windowsSitlAvailable && <Button size="sm" disabled={!gate.ok || running || startingSitl || exportPending}
          onClick={() => void startSitl()}>{startingSitl ? 'Starting SITL?' : 'SITL'}</Button>}
        {localUnrealAvailable && (localUnrealOpen
          ? <Button size="sm" onClick={() => void getApi().viewport.closeLocalUnreal()}>Close Unreal view</Button>
          : <Button size="sm" disabled={!gate.ok || !worldId || openingLocalUnreal || startingSitl}
              onClick={() => void openLocalUnreal()}>Open Unreal Engine 5 view</Button>)}
        <label className="flex items-center gap-2">
          Mode
          <select data-testid="flight-mode" className="h-7 rounded-sm border border-line-strong bg-chrome px-2" value={mode}
            disabled={running && mode === 'attitudeHold'}
            onChange={(event) => chooseMode(event.target.value as FlightMode)}>
            {(Object.keys(FLIGHT_MODE_LABELS) as FlightMode[]).map((option) => (
              <option key={option} value={option} disabled={(running || device !== null) && option === 'attitudeHold' && mode !== 'attitudeHold'}>{FLIGHT_MODE_LABELS[option]}</option>
            ))}
          </select>
        </label>
        <FlightInputSelector options={deviceOptions} selected={device} locked={running} mode={mode} onChange={setDevice}
          buttons={{ enabled: buttonsEnabled, onChange: (enabled) => {
            liveButtonsEnabled.current = enabled
            setButtonsEnabled(enabled)
            writeFlightDeviceButtons(enabled)
            runDeviceControls.current?.resetButtons()
          } }} />
        <Button size="sm" data-testid="flight-start" disabled={running || deviceBlocked || !gate.ok || engineBlock !== null || tuning === null} title={engineBlock ?? (gate.ok ? undefined : 'Enter the missing values first (Flight setup).')} onClick={start}>Start</Button>
        <Button size="sm" data-testid="flight-stop" disabled={!running} onClick={() => { stopSource(); setRunning(false); clearKeys() }}>Stop</Button>
        <Button size="sm" data-testid="flight-reset" onClick={() => {
          stopSource(); setRunning(false); clearKeys(); historyRef.current = []; setHistory([]); setFrame(idle); latest.current = idle; setEngineError(null)
          setRunSensorMode(undefined)
          headingHold.current = updateHeadingHold(null, keys.current, heading(idle))
          setHeldHeading(headingHold.current.headingRad)
        }}>Reset</Button>
        <span role="status" data-testid="flight-status">{reason ? `Run ended: ${reason} at ${frame.timeS.toFixed(3)} s`
          : running ? inputStatus.paused ? `Paused · ${pauseLabels[inputStatus.paused]}` : 'Running' : 'Stopped'}</span>
        {engineError && <span role="alert" className="text-fault" data-testid="flight-error">Engine: {engineError}</span>}
        <Link className="ml-auto text-accent" to={`/workshop/${project.id}`}>Workshop</Link>
      </div>
      <div className="shrink-0 space-y-1 border-b border-line px-3 py-2 text-[12px] text-fg-muted">
        <FlightModeStatus frame={frame} />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <div className="flex items-center gap-2">
            <label htmlFor="flight-world">World</label>
            <select id="flight-world" className="h-7 rounded-sm border border-line-strong bg-chrome px-2 text-fg" value={worldId ?? ''} disabled={running || localUnrealOpen || openingLocalUnreal}
              onChange={(event) => {
                const next = isTwinWorldId(event.target.value) ? event.target.value : undefined
                writePref(worldPref, next ?? null)
                setWorldId(next)
                setFrame(idle)
              }}>
              <option value="">Project environment</option>
              {TWIN_WORLD_IDS.map((id) => <option key={id} value={id}>{TWIN_WORLDS[id].name}</option>)}
            </select>
          </div>
          {world && <span>{world.description}</span>}
        </div>
        {startingSitl && <p role="status">Starting ArduCopter. The first launch downloads the Windows runtime.</p>}
        {sitlError && <p role="alert" className="whitespace-pre-wrap text-fault">{sitlError}</p>}
        <PixhawkFirmware />
        <details>
          <summary className="cursor-pointer">External autopilot sensors</summary>
          <fieldset className="mt-2 flex flex-wrap items-center gap-3">
            <legend className="sr-only">Sensors available to PX4 or ArduPilot</legend>
            {(Object.keys(autopilotSensorLabels) as (keyof AutopilotSensors)[]).map((key) =>
              <label className="flex items-center gap-1.5" key={key}>
                <input type="checkbox" checked={autopilotSensors[key]} onChange={(event) => {
                  const checked = event.target.checked
                  setAutopilotSensorOverrides((previous) => ({ ...previous, [key]: checked }))
                }} />
                {autopilotSensorLabels[key]}
              </label>
            )}
            <Button size="sm" disabled={!gate.ok || running || exportPending} onClick={() => void exportAutopilotModel()}>Export autopilot model</Button>
          </fieldset>
          {exportError && <p role="alert" className="mt-1 text-fault">{exportError}</p>}
          <p className="mt-1">Match the sensors connected to the simulated Pixhawk. Waypoints in this profile require an IMU, compass, GPS and position estimation.</p>
        </details>

        <div className="flex flex-wrap items-center gap-x-3">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={recordRuns} onChange={(event) => {
              const enabled = event.target.checked
              writeRecordRuns(enabled)
              setRecordRuns(enabled)
            }} /> Record runs
          </label>
          <Button size="sm" aria-expanded={showLive} aria-controls="flight-live-telemetry" onClick={() => {
            const next = !showLive
            liveOpen.current = next
            writePref('flight.liveTelemetry', next)
            setShowLive(next)
          }}>{showLive ? 'Hide live graphs' : 'Show live graphs'}</Button>
          <span>This run {runBytes === undefined ? '—' : `${runBytes.toLocaleString()} B`}</span>
          <span>On disk {totalBytes === undefined ? '—' : `${totalBytes.toLocaleString()} B`}</span>
        </div>
        {recordingError && <p role="alert" className="text-fault">Recording stopped: {recordingError}</p>}
        {running && <FlightPauseControls paused={inputStatus.paused} blocker={inputStatus.blocker}
          device={device !== null} sticks={inputStatus.sticks} onToggle={() => runDeviceControls.current?.pause()} />}
        {running && mode !== 'attitudeHold' && <FlightCommandControls command={command} height={takeoffHeight}
          paused={inputStatus.paused !== null} onHeight={(height) => {
            liveTakeoffHeight.current = height
            setTakeoffHeight(height)
          }} onCommand={(next) => runDeviceControls.current?.command(next)} />}
        {tuningError ? <p role="alert" className="text-fault">Saved tuning: {tuningError}{' '}
          <button className="text-accent" type="button" onClick={() => { setTuningError(null); setTuningAttempt(tuningAttempt + 1) }}>Retry</button>
        </p> : tuning === null ? <p role="status">Loading saved tuning…</p> : null}
        {saved !== null && gate.ok && <p data-testid="thrust-factor">{thrustFactorReadout(gate.thrustFit, saved)}</p>}
        {tuning && tuning.unsupported.length > 0 && (
          <p className="text-warn" role="status">Attitude hold cannot use these saved overrides: {tuning.unsupported.join(', ')}. Choose a PX4 mode to apply them.</p>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto @min-[1000px]:flex-row">
        <div className="flex min-h-[320px] min-w-0 flex-1 flex-col">
          <div ref={sticksRegion} tabIndex={0} aria-label={device ? 'Flight view' : 'Keyboard sticks: W S vertical, A D yaw, arrow keys pitch and roll'} className="min-h-[240px] flex-1 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
            onBlur={clearKeys}
            onKeyDown={(event) => {
              if (!running || device || inputStatus.paused || !STICK_KEYS.includes(event.code) || event.ctrlKey || event.metaKey || event.altKey) return
              event.preventDefault(); keys.current.add(event.code); setPressed(new Set(keys.current))
              headingHold.current = updateHeadingHold(headingHold.current, keys.current, heading(latest.current))
              setHeldHeading(headingHold.current.headingRad)
            }}
            onKeyUp={(event) => {
              if (device || !STICK_KEYS.includes(event.code)) return
              event.preventDefault(); keys.current.delete(event.code); setPressed(new Set(keys.current))
              headingHold.current = updateHeadingHold(headingHold.current, keys.current, heading(latest.current))
              setHeldHeading(headingHold.current.headingRad)
            }}>
            {localUnrealError && <p role="alert" className="px-3 py-2 text-fault">{localUnrealError}</p>}
            {localUnrealOpen
              ? <p className="p-3 text-sm text-fg-muted">The Unreal Engine 5 window shows this flight. Keep controls focused here.</p>
              : <FlightViewport frame={!running && frame.timeS === 0 ? idle : frame} doc={display} geo={geo} projectId={project.id} running={running} worldId={worldId} />}
          </div>
          <div className="shrink-0 space-y-1 border-t border-line px-3 py-2 text-[12px] text-fg-muted">
            <p>Live engine: this build&apos;s mass, motors, battery and drag, flown by the PX4-style controller. The start and contacts use the project’s ground surface and obstacles.</p>
            {!device && <p>Focus the view while running. W / S: throttle up / down. A / D: yaw left / right. ↑ / ↓: forward / back. ← / →: left / right. Release to centre. Focus loss clears keys.</p>}
            {mode === 'attitudeHold' ? <>
              <p>Limits: ±2 m/s climb, ±90 deg/s yaw, 30° combined tilt. Centred throttle targets zero vertical speed. Attitude hold uses fixed MPC_THR_HOVER.</p>
              <p className="num">Stick preview: vz {setpoint.verticalVelocityMps.toFixed(1)} m/s · yaw {setpoint.yawRateRadps.toFixed(3)} rad/s · attitude x/y/z/w {setpoint.attitude.map((n) => n.toFixed(3)).join(' / ')}</p>
            </> : <>
              <p>PX4 parameters set the stick response and limits.</p>
              {!device && <p className="num">Stick preview: forward {sticks.forward} · right {sticks.right} · yaw right {sticks.yawRight} · throttle {sticks.throttle}</p>}
            </>}
            <p>Z-up · +X forward · +Y left · body → world quaternion · The run ends at your battery cut-off.</p>
          </div>
        </div>
        <aside aria-label="Physics debug panel" className="w-full shrink-0 overflow-y-auto border-t border-line bg-chrome px-4 py-3 @min-[1000px]:w-[400px] @min-[1000px]:border-l @min-[1000px]:border-t-0">
          {showLive && <div className="mb-5"><LiveGraphs source={liveTelemetry.source} needsNewFlight={running && !samplesEnabled} /></div>}
          <div className="mb-5">
            {landingWarning && <p role="status" className="mb-2 text-[12px] text-warn" data-testid="flight-terrain-landing-warning">{landingWarning}</p>}
            <FlightSetup projectId={project.id} conditions={conditions} onChange={setConditions} blockers={blockers}
              environment={payload.ok ? payload.payload : undefined} terrainId={terrainId} engineBlock={engineBlock} locked={running}
              sensorSources={sources} sensorMountOf={(partId) =>
                // Use the same pose relative to the airframe origin as mass-input.ts:111–121.
                new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, partId)).toArray()} />
          </div>
          {running && runSensorMode !== conditions.sensors?.mode && <SensorNotice mode={runSensorMode} />}
          <DebugPanel frame={frame} mass={mass.mp} indicators={indicators} source="live" rateLoop={rateLoopLabel(runSensorMode)} />
        </aside>
      </div>
    </div>
  )
}
