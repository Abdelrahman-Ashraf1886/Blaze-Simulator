import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Keyboard } from 'lucide-react'
import { useBlocker, useSearchParams } from 'react-router'
import { Vector3 } from 'three'
import { Button } from '@/components/ui/button'
import type { FlightSensorsDoc } from '../../../electron/ipc/contract'
import { firmware, planAutopilot } from '../../../electron/ipc/firmware'
import type { TuningOverrides } from '@/domain/controller-params'
import { thrustFactorReadout } from '@/domain/thrust-curve'
import { readDetailedPhysics, readFlightDeviceButtons, readInputCalibration, readPref, readRecordRuns, writeDetailedPhysics, writeFlightDeviceButtons, writePref, writeRecordRuns } from '@/lib/prefs'
import { runChecks } from '@/domain/checks'
import { lowestPoint } from '@/domain/collisions'
import { flightMovers, trafficLevels, unrealShowsTraffic, withMovers, type TrafficLevel } from '@/domain/movers'
import { terrainHeightAt } from '@/domain/terrain'
import { isTwinWorldId, TWIN_WORLDS, type TwinWorldId } from '@/domain/twin-worlds'
import { getApi } from '@/services/api'
import { useSystem } from '@/stores/system'
import { useTerrainGrid } from '../workshop/environment/terrain-preview'
import { useAssembly } from '../workshop/assembly-store'
import { worldMatrix } from '../workshop/assembly-ops'
import { useAssets } from '../workshop/asset-store'
import { checkInput } from '../workshop/check-input'
import { massBodies } from '../workshop/mass-input'
import { useWorkshopView } from '../workshop/view-store'
import { createLiveCalibratedInputReader, gamepads, type LiveCalibratedInput } from '../input/device-input'
import { NO_DEVICES, type DeviceHandle } from '../input/gamepads'
import { LIVE_CAPACITY, LIVE_WINDOW_S } from '../telemetry/LiveGraphs'
import { useLiveTelemetry } from '../telemetry/use-live-telemetry'
import { DebugPanel, endReason } from './DebugPanel'
import { damageNote, partNameMap } from './damage-notes'
import { damageForFlight, EngineFlightSource, idleFrame } from './EngineFlightSource'
import { FlightProject, type FlightBuild } from './FlightProject'
import { FlightRunStrip, FlightStatusBar } from './FlightToolbar'
import { FlightAlerts } from './FlightAlerts'
import { AutopilotTools } from './AutopilotTools'
import { useGameMode, type FlightKey } from './use-game-mode'
import { Flash, FlightMenu, FlightNotices, Notice } from './FlightMenu'
import { FlightSidePanel, isFlightPanelTab, type FlightPanelTab } from './FlightSidePanel'
import type { AutopilotSensors } from './AutopilotSetup'
import { expectedLoadS, groundStationHint, readAutopilot, readGraphics, readLastSetup, readPictureHeight, rememberLoad, worldPhoto, writeAutopilot, writeGraphics, writeLastSetup, writePictureHeight, type CampusLook, type CampusView, type Graphics, type PictureHeight } from './flight-choices'
import { FlightLoading } from './FlightLoading'
import { Preflight } from './Preflight'
import { UnrealAssembly } from './UnrealAssembly'
import { FlightView, StickPreview } from './FlightView'
import { FlightInstruments } from './FlightInstruments'
import { headingRad, instruments } from './instruments'
import { LeaveFlightDialog } from './LeaveFlightDialog'
import { flightExternalActions, pollLocalUnreal, pollSitlUnreal, pollTwinSession } from './flight-external'
import { DigitalTwin } from './DigitalTwin'
import type { AutoCommand, FlightFrame, FlightMode, Px4Sticks } from './frame'
import { flightCommandActions, flightPause, flightPauseAction, inputBlocker, pauseLabels, selectFlightCommand, type InputBlocker, type PauseReason } from './flight-controls'
import { createDeviceButtonEdges, runDeviceButton } from './device-buttons'
import { focusWhenPresent } from './field-links'
import { flightStartWithTuning } from './flight-mode'
import { loadFlightTuning, watchRecordingSize } from './flight-run-data'
import { assemblyThrust, collisionIndicator, instabilityIndicator, layoutIndicator, massIndicator } from './indicators'
import { conditionsOf, EMPTY_CONDITIONS, enginePayload, flightGate, startBlock, terrainLandingWarning, type FlightConditions } from './readiness'
import { rateLoopLabel, sensorSources } from './sensors/settings'
import { mapPx4Sticks, mapSticks, STICK_KEYS, updateHeadingHold, type HeadingHold } from './sticks'

export default function FlightPage() {
  return <FlightProject run={FlightRun} />
}

type InputStatus = { paused: PauseReason | null; blocker: InputBlocker | null; sticks: Px4Sticks | null }
const readyInput: InputStatus = { paused: null, blocker: null, sticks: null }

function sameSticks(a: Px4Sticks | null, b: Px4Sticks | null) {
  return a === b || (a !== null && b !== null && Object.is(a.forward, b.forward) && Object.is(a.right, b.right)
    && Object.is(a.yawRight, b.yawRight) && Object.is(a.throttle, b.throttle))
}

const loadLimitS = 120
/** Names what only the user can start, once it is clear that nothing has joined by itself. */
const joinHintAfterMs = 4000

function FlightRun({ project, doc, display, geo, mass, components }: FlightBuild) {
  const assets = useAssets((s) => s.assets)
  const engineState = useSystem((s) => s.engine?.state)
  const conditions = conditionsOf(doc)
  const sources = useMemo(() => sensorSources(doc.parts, components), [doc.parts, components])
  const [autopilotSensorOverrides, setAutopilotSensorOverrides] = useState<Partial<AutopilotSensors>>({})
  const [localUnrealOpen, setLocalUnrealOpen] = useState(false)
  const [localUnrealError, setLocalUnrealError] = useState<string>()
  const [unrealUnverified, setUnrealUnverified] = useState(false)
  const [openingLocalUnreal, setOpeningLocalUnreal] = useState(false)
  const [sitlUnverified, setSitlUnverified] = useState(false)
  const ownsLocalUnreal = useRef(false)
  const transitionUnreal = useRef(Promise.resolve())
  const [aircraftMesh, setAircraftMesh] = useState<string>()
  const [unrealPreview, setUnrealPreview] = useState<string>()
  const [unrealPicture, setUnrealPicture] = useState<'shared' | 'failed'>()
  const [unrealFallback, setUnrealFallback] = useState<{ reason: string; jpeg: boolean }>()
  const [recordUnreal, setRecordUnreal] = useState(false)
  useEffect(() => {
    if (!localUnrealOpen) return
    return pollLocalUnreal(setLocalUnrealOpen, setLocalUnrealError, setUnrealPreview, setUnrealUnverified, setUnrealFallback, unrealPicture)
  }, [localUnrealOpen, unrealPicture])
  const [unrealTooSlow, setUnrealTooSlow] = useState(false)
  const [phase, setPhase] = useState<'setup' | 'loading' | 'flight'>('setup')
  const [autopilot, setAutopilot] = useState(() => readAutopilot(project.id))
  const loadStarted = useRef(0)
  const launches = useRef(0)
  const [autopilotJoined, setAutopilotJoined] = useState(false)
  const [autopilotShown, setAutopilotShown] = useState(false)
  const [askToJoin, setAskToJoin] = useState(false)
  const [managedSitl, setManagedSitl] = useState(false)
  const [sitlError, setSitlError] = useState<string>()
  const ownsSitl = useRef(false)
  useEffect(() => {
    if (managedSitl) return pollSitlUnreal(setSitlUnverified)
  }, [managedSitl])
  useEffect(() => () => {
    if (ownsSitl.current) void getApi().viewport.stopSitl()
    ownsSitl.current = false
  }, [project.id])
  const [exportPending, setExportPending] = useState(false)
  const [exportError, setExportError] = useState<string>()
  const worldPref = `flight.world.${project.id}`
  const [worldId, setWorldId] = useState<TwinWorldId | undefined>(() => {
    const saved = readPref<unknown>(worldPref, navigator.userAgent.includes('Windows') ? 'alamein-v9' : null)
    return isTwinWorldId(saved) ? saved : undefined
  })
  const [localAir, setLocalAir] = useState(true)
  const [gustSeed, setGustSeed] = useState<number>()
  const [campusShelter, setCampusShelter] = useState(true)
  const [detailed, setDetailed] = useState(readDetailedPhysics)
  const [lastSetup] = useState(() => readLastSetup(project.id, worldId))
  const [traffic, setTraffic] = useState<TrafficLevel>(lastSetup.traffic)
  const [campusView, setCampusView] = useState<CampusView>(lastSetup.campusView)
  const [campusLook, setCampusLook] = useState<CampusLook>(lastSetup.campusLook)
  const movers = flightMovers(worldId, traffic)
  const world = worldId ? TWIN_WORLDS[worldId] : undefined
  const windowsSitlAvailable = navigator.userAgent.includes('Windows')
  const localUnrealAvailable = windowsSitlAvailable
  const [graphics, setGraphics] = useState<Graphics>(readGraphics)
  const [pictureHeight, setPictureHeight] = useState<PictureHeight>(readPictureHeight)
  const highGraphics = localUnrealAvailable && graphics === 'high' && unrealShowsTraffic(worldId, traffic)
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
  const importedTerrain = useTerrainGrid(world?.terrain ? undefined : terrainId)
  const terrain = world?.terrain ?? importedTerrain
  const payload = useMemo(() => enginePayload(simulationDoc, geo, components, assets, {
    terrain, spawnXYM: world?.spawnXYM,
    airflow: worldId === 'alamein' && localAir
      ? { profile: campusShelter ? 'alamein-v2' : 'alamein-v1', ...(gustSeed !== undefined && { gustSeed }) }
      : undefined,
  }, detailed), [simulationDoc, geo, components, assets, terrain, world, worldId, localAir, gustSeed, campusShelter, detailed])
  const landingWarning = useMemo(() => terrainLandingWarning(payload), [payload])
  const gate = useMemo(() => flightGate(payload, conditions), [payload, conditions])
  const engineBlock = engineState === 'connected' ? null : 'The engine is not connected.'
  const idle = useMemo(() => {
    let position: [number, number, number] = payload.ok ? payload.payload.startPositionM : [world?.spawnXYM?.[0] ?? 0, world?.spawnXYM?.[1] ?? 0, 0]
    const grid = terrain?.grid
    const height = grid && terrainHeightAt(grid, position[0], position[1])
    if (height !== undefined) {
      // Preview only. The engine resolves the actual start from the collision shapes and clearance.
      position = [position[0], position[1], height - lowestPoint(massBodies(doc, geo, components, assets))]
    }
    return idleFrame(mass.motors.length, position, mass.mp.com ?? [0, 0, 0])
  }, [mass, payload, terrain, doc, geo, components, assets, world])
  const [recordRuns, setRecordRuns] = useState(readRecordRuns)
  const [search, setSearch] = useSearchParams()
  const [panelTab, setPanelTab] = useState<FlightPanelTab>(() => {
    const saved = readPref<unknown>('flight.panelTab', 'debug')
    return isFlightPanelTab(saved) ? saved : 'debug'
  })
  const focusLinkedField = useEffectEvent(() => {
    const field = search.get('field')
    if (field === null) return
    if (field) focusWhenPresent(field)
    const next = new URLSearchParams(search)
    next.delete('field')
    setSearch(next, { replace: true })
  })
  useEffect(() => { focusLinkedField() }, [])
  const liveOpen = useRef(false)
  const choosePanelTab = (tab: FlightPanelTab) => {
    liveOpen.current = tab === 'recording'
    writePref('flight.panelTab', tab)
    setPanelTab(tab)
  }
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
  const [mode, setMode] = useState<FlightMode>(lastSetup.mode)
  const selectedMode = useRef<FlightMode>(lastSetup.mode)
  useEffect(() => writeLastSetup(project.id, { mode, traffic, campusView, campusLook }), [project.id, mode, traffic, campusView, campusLook])
  const [device, setDevice] = useState<DeviceHandle | null>(null)
  const devices = useSyncExternalStore(gamepads.subscribe, gamepads.getDevices, () => NO_DEVICES)
  const deviceOptions = devices.map(({ id, index, connection, mapping }) => ({
    id, index, connection, mapping, calibrated: readInputCalibration(id).status === 'saved',
  }))
  const selectedDevice = deviceOptions.find(({ id, index }) => id === device?.id && index === device.index)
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
  useEffect(() => loadFlightTuning(project.id, setSaved, setTuningError), [project.id, tuningAttempt])
  const tuning = saved === null ? null : flightStartWithTuning(mode, saved, gate.ok ? gate.thrustFit : null)
  const [running, setRunning] = useState(false)
  const startReason = startBlock({
    engineBlock, gateOk: gate.ok,
    device: device === null ? 'none' : mode === 'attitudeHold' ? 'attitude-hold' : selectedDevice?.calibrated ? 'ready' : 'uncalibrated',
    tuning: tuning !== null ? 'ready' : tuningError !== null ? 'failed' : 'loading',
  })
  const aircraftReady = !localUnrealAvailable || Boolean(aircraftMesh)
  const autopilotPlan = planAutopilot(autopilot.profile, gate.ok && payload.ok
    ? { vehicleLoad: payload.payload, twinWorldId: worldId, sensorProfile: autopilotSensors } : undefined, windowsSitlAvailable)
  const launchReason = exportPending ? 'Wait for the export to finish.' : !autopilot.on ? startReason
    : !gate.ok ? startReason ?? null : typeof autopilotPlan === 'string' ? autopilotPlan : aircraftReady ? null : 'Preparing the aircraft model…'
  const [externalSession, setExternalSession] = useState<string>()
  const dismissedSession = useRef<string | undefined>(undefined)
  const waitForExternalIdle = useRef(false)
  useEffect(() => {
    if (phase === 'loading' || running || managedSitl || externalSession || localUnrealOpen || openingLocalUnreal) return
    return pollTwinSession(project.id, dismissedSession, waitForExternalIdle, setExternalSession)
  }, [project.id, phase, running, managedSitl, externalSession, localUnrealOpen, openingLocalUnreal])
  const [engineError, setEngineError] = useState<string | null>(null)
  const source = useRef<EngineFlightSource | null>(null)
  const teardown = useRef<(() => void) | null>(null)
  const flushHandle = useRef<number | null>(null)
  const keys = useRef(new Set<string>())
  const headingHold = useRef<HeadingHold | null>(null)
  const [heldHeading, setHeldHeading] = useState(() => headingRad(idle))
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set())
  const sticksRegion = useRef<HTMLDivElement>(null)
  const tolerance = useWorkshopView((s) => s.balanceTolerance)
  const clearKeys = () => {
    keys.current.clear()
    headingHold.current = updateHeadingHold(headingHold.current, keys.current, headingRad(latest.current))
    setHeldHeading(headingHold.current.headingRad)
    setPressed(new Set())
  }
  const [viewFocused, setViewFocused] = useState(false)
  const leave = useBlocker(({ currentLocation, nextLocation }) => running && currentLocation.pathname !== nextLocation.pathname)
  const clearOnLeave = useEffectEvent(clearKeys)
  useEffect(() => {
    if (leave.state === 'blocked' && !running) leave.proceed()
  }, [leave, running])
  useEffect(() => {
    if (leave.state === 'blocked') clearOnLeave()
  }, [leave.state])
  const [dataShown, setDataShown] = useState(false)
  const [menu, setMenu] = useState(false)
  const menuPaused = useRef(false)
  const [note, setNote] = useState<{ id: number; text: string }>()
  const nextCamera = useRef<(() => string) | null>(null)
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
      setMenu(true)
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
    const loseFocus = () => {
      updateRunInput.current?.('input', 'blur')
      keys.current.clear()
      headingHold.current = updateHeadingHold(headingHold.current, keys.current, headingRad(latest.current))
      setHeldHeading(headingHold.current.headingRad)
      setPressed(new Set())
    }
    const blur = () => { if (!document.hasFocus()) loseFocus() }
    const visibility = () => { if (document.hidden) loseFocus() }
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
  useEffect(() => watchRecordingSize(recordingId, running, setTotalBytes, setRunBytes, setRecordingError), [recordingId, running])

  const start = (restart = false) => {
    if (!gate.ok || !tuning || (running && !restart) || startReason !== null) return
    stopSource()
    setRecordingId(undefined)
    setRecordingError(undefined)
    setRunBytes(undefined)
    setSamplesEnabled(recordRuns || liveOpen.current)
    setRunSensorMode(conditions.sensors?.mode)
    liveTelemetry.reset()
    const damage = damageForFlight(doc, geo, components, assets)
    const next = new EngineFlightSource(getApi().engine, {
      ...withMovers(gate.input, movers), ...tuning.session,
      ...(damage === undefined ? {} : { damage }),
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
        setMenu(true)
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
    headingHold.current = updateHeadingHold(null, keys.current, headingRad(idle))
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
      headingHold.current = updateHeadingHold(headingHold.current, keys.current, headingRad(latest.current))
      setHeldHeading(headingHold.current.headingRad)
      return mapSticks(keys.current, headingHold.current.headingRad)
    })
    if (conditions.damage === false) setConditions('Reset damage for next flight', { damage: true })
    sticksRegion.current?.focus()
  }
  const findings = useMemo(() => runChecks(checkInput(doc, geo, components)), [doc, geo, components])
  const partNames = useMemo(() => partNameMap(doc, geo.arms.length), [doc, geo.arms.length])
  const thrust = useMemo(() => assemblyThrust(doc, geo, components, mass, conditions).indicator, [doc, geo, components, mass, conditions])
  const indicators = {
    'Unbalanced mass': massIndicator(mass, tolerance),
    'Motor layout': layoutIndicator(findings, mass, doc.parts.filter((p) => p.kind === 'motor').length),
    'Collisions': collisionIndicator(frame),
    'Thrust / weight': thrust,
    'Instability': instabilityIndicator(history),
  }
  const externalActions = () => flightExternalActions({
    projectId: project.id, doc, geo, components, assets, payload, gate, worldId, movers, campusView, pictureHeight, campusLook, aircraftMesh, autopilotSensors, exporting: exportPending,
    ownsSitl, ownsLocalUnreal, setExportPending, setExportError, setSitlError, setManagedSitl,
    setOpeningLocalUnreal, setLocalUnrealOpen, setLocalUnrealError,
  })
  const blockers = gate.ok ? [] : gate.blockers
  const reason = endReason(frame.ended)
  const openUnreal = useEffectEvent(() => externalActions().openLocalUnreal())
  const wantsUnreal = phase !== 'setup' && !autopilot.on && highGraphics && !unrealTooSlow
  const showUnreal = wantsUnreal && gate.ok && payload.ok && Boolean(aircraftMesh) && !managedSitl && !externalSession
  useEffect(() => {
    if (!showUnreal) return
    let active = true
    transitionUnreal.current = transitionUnreal.current.then(async () => {
      if (active) await openUnreal()
    })
    return () => {
      active = false
      ownsLocalUnreal.current = false
      transitionUnreal.current = transitionUnreal.current.then(async () => {
        await getApi().viewport.closeLocalUnreal()
        setLocalUnrealOpen(false)
        setUnrealPreview(undefined)
        setUnrealFallback(undefined)
      }).catch(console.error)
    }
  }, [project.id, showUnreal, worldId, aircraftMesh, movers, campusView, pictureHeight, campusLook])

  const launch = async () => {
    if (launchReason !== null || phase !== 'setup') return
    setLocalUnrealError(undefined)
    setUnrealTooSlow(false)
    setSitlError(undefined)
    setEngineError(null)
    setAutopilotJoined(false)
    setAutopilotShown(false)
    setAskToJoin(false)
    loadStarted.current = performance.now()
    setPhase('loading')
    const launched = ++launches.current
    if (!autopilot.on) return
    // A cancelled start can end late. It must not close the next one.
    if (!await externalActions().startSitl(autopilot.profile) && launched === launches.current) setPhase('setup')
  }
  const stopAutopilot = async () => {
    if (ownsSitl.current) {
      waitForExternalIdle.current = true
      ownsSitl.current = false
      await getApi().viewport.stopSitl()
    }
    setManagedSitl(false)
  }
  const backToSetup = () => {
    stopSource()
    clearKeys()
    setRunning(false)
    setMenu(false)
    menuPaused.current = false
    setRunSensorMode(undefined)
    setPhase('setup')
    setHistory([])
    setFrame(idle)
    latest.current = idle
    historyRef.current = []
  }
  // The viewer can fail or take too long. The flight then goes ahead in low graphics.
  const loaded = autopilot.on ? managedSitl && autopilotShown : !wantsUnreal || Boolean(unrealPreview) || unrealPicture === 'shared' || unrealFallback?.jpeg === false || Boolean(localUnrealError)
  const waitsForFirmware = autopilot.on && managedSitl && !autopilotJoined
    && !(autopilot.profile.stack === 'ardupilot' && autopilot.profile.mode === 'SITL')
  useEffect(() => {
    if (phase !== 'loading' || autopilot.on) return
    const timer = setTimeout(() => {
      setUnrealTooSlow(true)
      setLocalUnrealError('Unreal took too long to open this world.')
    }, loadLimitS * 1000)
    return () => clearTimeout(timer)
  }, [phase, autopilot.on])
  useEffect(() => {
    if (!waitsForFirmware) return
    const timer = setTimeout(() => setAskToJoin(true), joinHintAfterMs)
    return () => clearTimeout(timer)
  }, [waitsForFirmware])
  const loadKey = worldId ?? 'project'
  const finishLoading = () => {
    if (!waitsForFirmware && !askToJoin && !localUnrealError) rememberLoad(loadKey, highGraphics ? 'high' : 'low', (performance.now() - loadStarted.current) / 1000)
    setPhase('flight')
    if (autopilot.on) return
    if (startReason === null) start()
    else setMenu(true)
  }
  const focusView = () => sticksRegion.current?.focus()
  const flyAgain = () => {
    setMenu(false)
    menuPaused.current = false
    start(true)
  }
  const openMenu = () => {
    menuPaused.current = running && inputStatus.paused === null
    if (menuPaused.current) runDeviceControls.current?.pause()
    setMenu(true)
  }
  const closeMenu = () => {
    setMenu(false)
    if (menuPaused.current && inputStatus.paused === 'manual') runDeviceControls.current?.pause()
    menuPaused.current = false
  }
  const resume = () => {
    setMenu(false)
    if (inputStatus.paused === 'manual') runDeviceControls.current?.pause()
    menuPaused.current = false
  }
  const showData = (shown: boolean) => {
    liveOpen.current = shown && panelTab === 'recording'
    setDataShown(shown)
    // Whatever had the focus in the window is gone.
    if (!shown) focusView()
  }
  const flash = (text: string) => setNote((last) => ({ id: (last?.id ?? 0) + 1, text }))
  const autopilotFlies = managedSitl || externalSession !== undefined
  const onFlightKey = (key: FlightKey) => {
    if (key === 'menu') return openMenu()
    if (key === 'data') return showData(!dataShown)
    if (key === 'camera') return flash(nextCamera.current?.() ?? 'High graphics keeps one camera for the whole flight. Choose it in the setup window.')
    if (autopilotFlies) return flash('Controlled by your ground station.')
    if (!running) return
    if (key === 'pause') return runDeviceControls.current?.pause()
    if (mode === 'attitudeHold') return flash('Attitude hold has no automatic flight. Choose Position in the setup window.')
    const action = flightCommandActions(command, takeoffHeight, inputStatus.paused !== null, (next) => runDeviceControls.current?.command(next)).actions[key]
    if (!action.disabled) action.run()
  }
  useGameMode(phase === 'flight' || autopilotFlies, onFlightKey)
  // The loading screen holds the focus until it closes.
  const focusFlight = useEffectEvent(focusView)
  useEffect(() => { if (phase === 'flight') focusFlight() }, [phase])
  const stage = autopilot.on ? !managedSitl ? [0, 0.3] as const : !autopilotJoined ? [0.3, 0.6] as const : [0.6, 1] as const
    : !wantsUnreal ? [0, 1] as const : !aircraftMesh ? [0, 0.15] as const : !localUnrealOpen ? [0.15, 0.35] as const : [0.35, 1] as const
  const loadingScreen = phase === 'loading' && <FlightLoading title={world?.name ?? project.name}
    photo={worldPhoto(worldId, highGraphics && campusLook.night)} expectedS={expectedLoadS(loadKey, highGraphics ? 'high' : 'low')} stage={stage} done={loaded}
    waitingFor={askToJoin && waitsForFirmware ? `Waiting for your ${firmware[autopilot.profile.stack].name} to connect. Start it now.` : undefined}
    onCancel={() => { void stopAutopilot().finally(backToSetup) }} onDone={finishLoading} />

  const cutoff = conditions.cutoffValue === null ? null : { type: conditions.cutoffType, value: conditions.cutoffValue }
  const endAutopilotFlight = async () => {
    setMenu(false)
    await stopAutopilot()
    dismissedSession.current = externalSession
    setExternalSession(undefined)
    setPhase('setup')
  }
  const noteLine = note && <Flash key={note.id} seconds={4}>{note.text}</Flash>
  if (autopilotFlies) {
    return <div className="h-full" data-testid="flight-test" data-phase={phase}>
      {loadingScreen}
      <DigitalTwin projectId={project.id} name={project.name} doc={display} geo={geo} idle={idle} worldId={worldId} managedSitl={managedSitl} recordUnreal={recordUnreal}
        lowGraphics={!highGraphics} connectHint={managedSitl ? groundStationHint(autopilot.profile) : undefined} movers={movers} region={sticksRegion} nextCamera={nextCamera}
        dataShown={dataShown} unverified={sitlUnverified} notices={phase !== 'loading' && noteLine}
        data={(twin) => <>
          <FlightInstruments frame={twin} cutoff={cutoff} />
          {managedSitl && autopilot.profile.stack === 'ardupilot' && autopilot.profile.mode === 'SITL' && <AutopilotTools />}
          <div className="px-3 pb-3"><DebugPanel frame={twin} mass={mass.mp} indicators={{ ...indicators, Collisions: collisionIndicator(twin) }} source="live" partNames={partNames} /></div>
        </>}
        onConnected={() => setAutopilotJoined(true)} onShown={() => setAutopilotShown(true)} />
      {menu && <FlightMenu title="Flight menu" description="Your ground station controls this flight, so it keeps flying while this menu is open."
        primary={{ label: 'Resume', run: closeMenu }} dataShown={dataShown} onData={() => { closeMenu(); showData(!dataShown) }}
        endLabel={managedSitl ? 'End flight' : 'Back to setup'} onEnd={() => void endAutopilotFlight()} onClose={closeMenu} focusView={focusView} />}
    </div>
  }
  const alerts = <FlightAlerts ready={phase === 'setup' && launchReason === null} projectId={project.id} blockers={blockers}
    onFlightField={() => { if (!running) backToSetup() }}
    frame={frame} partNames={partNames} locked={running} sensorMode={conditions.sensors?.mode}
    messages={{ engineBlock, landingWarning, sitlError, localUnrealError, unrealUnverified: localUnrealOpen && unrealUnverified, recordingError, exportError, tuningError, runSensorMode,
      loadingTuning: tuning === null, unsupported: tuning?.unsupported,
      onRetryTuning: () => { setTuningError(null); setTuningAttempt(tuningAttempt + 1) } }} />
  const input = { options: deviceOptions, selected: device, locked: running, mode, onChange: setDevice,
    buttons: { enabled: buttonsEnabled, onChange: (enabled: boolean) => {
      liveButtonsEnabled.current = enabled
      setButtonsEnabled(enabled)
      writeFlightDeviceButtons(enabled)
      runDeviceControls.current?.resetButtons()
    } } }
  const recordingChoice = { enabled: recordRuns, onChange: (enabled: boolean) => { writeRecordRuns(enabled); setRecordRuns(enabled) } }
  // First in every layout, so moving between setup and flight does not draw it again.
  const aircraft = localUnrealAvailable && <UnrealAssembly doc={doc} geo={geo} onCapture={setAircraftMesh} />
  if (phase === 'setup') {
    return <div className="h-full min-h-0" data-testid="flight-test" data-phase={phase}>
      {aircraft}
      <Preflight projectId={project.id} projectName={project.name} alerts={alerts}
        world={{ id: worldId, localAir, setLocalAir, gustSeed, setGustSeed, campusShelter, setCampusShelter, campusView, setCampusView, campusLook, setCampusLook,
          graphics: localUnrealAvailable ? graphics : undefined, pictureHeight, setPictureHeight: (value) => { writePictureHeight(value); setPictureHeight(value) },
          setGraphics: (value) => { writeGraphics(value); setGraphics(value) },
          traffic, setTraffic: (value) => { setTraffic(value); setFrame(idle) },
          onChange: (next) => {
            setLocalUnrealError(undefined)
            writePref(worldPref, next ?? null)
            setWorldId(next)
            if (next === 'old-town') setTraffic('town')
            else if (!trafficLevels(next).includes(traffic)) setTraffic('off')
            setFrame(idle)
          } }}
        setup={{ conditions, onChange: setConditions, blockers, environment: payload.ok ? payload.payload : undefined, terrainId, locked: running,
          sensorSources: sources, sensorMountOf: (partId) =>
            // Match the pose relative to the airframe origin used in mass-input.ts.
            new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, partId)).toArray() }}
        detailed={{ value: detailed, hasBoard: !!doc.boardFeed, onChange: (value) => { writeDetailedPhysics(value); setDetailed(value) } }}
        thrustFactor={saved !== null && gate.ok ? thrustFactorReadout(gate.thrustFit, saved) : undefined}
        autopilot={{ choice: autopilot, onChange: (next) => { writeAutopilot(project.id, next); setAutopilot(next) }, plan: autopilotPlan,
          sensors: autopilotSensors, onSensorChange: (key, checked) => setAutopilotSensorOverrides((previous) => ({ ...previous, [key]: checked })),
          flightController: display.parts.find((p) => p.kind === 'flight-controller' && p.componentId) as { name: string; componentId: string } | undefined, projectId: project.id, exportDisabled: !gate.ok || exportPending, onExport: () => void externalActions().exportAutopilotModel(), input, onMode: chooseMode,
          record: highGraphics && worldId ? { checked: recordUnreal, onChange: setRecordUnreal } : undefined }}
        recording={recordingChoice} start={{ reason: launchReason, onStart: () => void launch() }} />
    </div>
  }
  if (phase === 'loading' && autopilot.on) return <div className="h-full" data-testid="flight-test" data-phase={phase}>{aircraft}{loadingScreen}</div>
  const ended = reason ? `Run ended: ${reason} at ${frame.timeS.toFixed(3)} s` : null
  const lastDamage = frame.damage?.at(-1)
  const unrealVisible = wantsUnreal && !localUnrealError && (phase === 'loading' || localUnrealOpen || openingLocalUnreal)
  const followLayout = unrealVisible && campusView !== 'onboard'
  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden [--flight-data:min(40%,400px)]" data-testid="flight-test" data-phase={phase}>
      {aircraft}
      {loadingScreen}
      {leave.state === 'blocked' && <LeaveFlightDialog recording={!!recordingId && !recordingError}
        onKeep={leave.reset} focusView={focusView}
        onStop={() => { stopSource(); setRunning(false) }} />}
      <FlightView doc={display} geo={geo} projectId={project.id} projectName={project.name} worldId={worldId} movers={movers} frame={frame} idle={idle}
        running={running} mode={mode} device={device !== null} clean={!dataShown} nextCamera={nextCamera}
        unrealOpen={unrealVisible} unrealPreview={unrealPreview} unrealPicture={unrealPicture}
        unrealFallback={localUnrealOpen ? unrealFallback : undefined} pictureAboveControls={followLayout && dataShown}
        onUnrealPicture={setUnrealPicture} region={sticksRegion} onViewFocus={setViewFocused} onBlur={clearKeys}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || !running || device || inputStatus.paused || !STICK_KEYS.includes(event.code) || event.ctrlKey || event.metaKey || event.altKey) return
          event.preventDefault(); keys.current.add(event.code); setPressed(new Set(keys.current))
          headingHold.current = updateHeadingHold(headingHold.current, keys.current, headingRad(latest.current))
          setHeldHeading(headingHold.current.headingRad)
        }}
        onKeyUp={(event) => {
          if (event.target !== event.currentTarget || device || !STICK_KEYS.includes(event.code)) return
          event.preventDefault(); keys.current.delete(event.code); setPressed(new Set(keys.current))
          headingHold.current = updateHeadingHold(headingHold.current, keys.current, headingRad(latest.current))
          setHeldHeading(headingHold.current.headingRad)
        }} />
      {phase === 'flight' && <FlightNotices dataShown={dataShown}>
        {running && <Flash key={recordingId ?? 'start'}>F: flight data · Esc: menu · Space: pause</Flash>}
        {noteLine}
        {localUnrealError && <Flash key={localUnrealError} seconds={8} tone="warn">Showing low graphics. {localUnrealError}</Flash>}
        {recordingError && <Flash key={recordingError} seconds={8} tone="fault">Recording stopped: {recordingError}</Flash>}
        {running && frame !== idle && instruments(frame, cutoff).low && <Flash tone="warn">Battery low</Flash>}
        {lastDamage && <Flash key={`${lastDamage.timeS}-${lastDamage.partId}-${lastDamage.kind}`} tone="fault">{damageNote(lastDamage, partNames)}</Flash>}
        {running && inputStatus.paused && !menu && <Notice tone="warn">{inputStatus.paused === 'manual' ? 'Paused' : pauseLabels[inputStatus.paused]} · Space: resume</Notice>}
        {!running && !menu && <Notice>{ended ?? 'The flight has stopped.'} · Esc: menu</Notice>}
        {running && !inputStatus.paused && device === null && !viewFocused && !menu &&
          <div role="status" data-testid="flight-keyboard-cue" className="pointer-events-auto flex items-center gap-2 rounded-sm bg-chrome/85 px-3 py-1.5 text-label text-warn">
            <Keyboard size={16} aria-hidden />Keyboard is not controlling the drone
            <Button size="sm" onClick={focusView}>Resume control</Button>
          </div>}
      </FlightNotices>}
      {phase === 'flight' && dataShown && <div className={followLayout ? 'z-10 flex shrink-0 bg-panel' : 'pointer-events-none absolute inset-0 z-10 flex items-end [&_aside]:self-stretch'} data-testid="flight-data">
        <div className={followLayout ? 'w-[calc(100%-var(--flight-data))] min-w-0' : 'pointer-events-auto min-w-0 flex-1 bg-panel/75'}>
          <FlightStatusBar running={running} paused={inputStatus.paused} engineError={engineError} ended={ended} input={input} onMode={chooseMode} />
          {running && device === null && <StickPreview mode={mode} pressed={pressed} heldHeading={heldHeading} />}
          {/* Until the engine's first frame, the idle frame's battery reads 0 V. */}
          {running && frame !== idle && <FlightInstruments frame={frame} cutoff={cutoff} />}
          {running && <FlightRunStrip pause={{ paused: inputStatus.paused, blocker: inputStatus.blocker, device: device !== null,
            sticks: inputStatus.sticks, onToggle: () => runDeviceControls.current?.pause() }}
            command={mode === 'attitudeHold' ? undefined : { command, height: takeoffHeight, paused: inputStatus.paused !== null,
              onHeight: (height) => { liveTakeoffHeight.current = height; setTakeoffHeight(height) },
              onCommand: (next) => runDeviceControls.current?.command(next) }} />}
        </div>
        <div className={followLayout ? 'absolute inset-y-0 right-0 flex w-(--flight-data) bg-panel [&>aside]:w-full' : 'contents'}>
          <FlightSidePanel alerts={alerts} tab={panelTab} onTabChange={choosePanelTab}
            recording={{ ...recordingChoice, runBytes, totalBytes, graphs: { source: liveTelemetry.source, hasBoard: !!doc.boardFeed, needsNewFlight: running && !samplesEnabled } }}
            debug={{ frame, mass: mass.mp, indicators, source: 'live', rateLoop: rateLoopLabel(runSensorMode), partNames }} />
        </div>
      </div>}
      {menu && <FlightMenu title={engineError ? 'The flight stopped' : running ? 'Paused' : ended ? 'Run ended' : 'The flight has stopped'}
        description={engineError ? `Engine: ${engineError}` : ended ?? (running ? undefined : startReason ?? undefined)}
        primary={running ? { label: 'Resume', run: resume } : { label: 'Fly again', run: flyAgain }} onRestart={running ? flyAgain : undefined}
        dataShown={dataShown} onData={() => { closeMenu(); showData(!dataShown) }}
        endLabel={running ? 'End flight' : 'Back to setup'} onEnd={backToSetup} onClose={closeMenu} focusView={focusView} />}
    </div>
  )
}
