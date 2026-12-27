import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Keyboard } from 'lucide-react'
import { useBlocker, useSearchParams } from 'react-router'
import { Vector3 } from 'three'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { FlightSensorsDoc } from '../../../electron/ipc/contract'
import type { TuningOverrides } from '@/domain/controller-params'
import { thrustFactorReadout } from '@/domain/thrust-curve'
import { readDetailedPhysics, readFlightDeviceButtons, readInputCalibration, readPref, readRecordRuns, writeDetailedPhysics, writeFlightDeviceButtons, writePref, writeRecordRuns } from '@/lib/prefs'
import { runChecks } from '@/domain/checks'
import { lowestPoint } from '@/domain/collisions'
import { flightMovers, trafficLevels, unrealShowsTraffic, withMovers, type TrafficLevel } from '@/domain/movers'
import { terrainHeightAt } from '@/domain/terrain'
import { hasLocalView, isTwinWorldId, TWIN_WORLDS, type TwinWorldId } from '@/domain/twin-worlds'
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
import { endReason } from './DebugPanel'
import { partNameMap } from './damage-notes'
import { damageForFlight, EngineFlightSource, idleFrame } from './EngineFlightSource'
import { FlightProject, type FlightBuild } from './FlightProject'
import { FlightToolbar, FlightRunStrip } from './FlightToolbar'
import { FlightAlerts, UnrealUnverifiedNote } from './FlightAlerts'
import { useFlightFullScreen } from './use-flight-full-screen'
import { FlightSidePanel, isFlightPanelTab, type AutopilotSensors, type CampusLook, type CampusView, type FlightPanelTab } from './FlightSidePanel'
import { UnrealAssembly } from './UnrealAssembly'
import { FlightView } from './FlightView'
import { FlightInstruments } from './FlightInstruments'
import { headingRad } from './instruments'
import { LeaveFlightDialog } from './LeaveFlightDialog'
import { flightExternalActions, pollLocalUnreal, pollSitlUnreal, pollTwinSession } from './flight-external'
import { DigitalTwin } from './DigitalTwin'
import type { AutoCommand, FlightFrame, FlightMode, Px4Sticks } from './frame'
import { flightCommandActions, flightPause, flightPauseAction, inputBlocker, selectFlightCommand, type InputBlocker, type PauseReason } from './flight-controls'
import { createDeviceButtonEdges, runDeviceButton } from './device-buttons'
import { focusWhenPresent } from './field-links'
import { flightStartWithTuning } from './flight-mode'
import { loadFlightTuning, watchRecordingSize } from './flight-run-data'
import { assemblyThrust, collisionIndicator, instabilityIndicator, layoutIndicator, massIndicator } from './indicators'
import { conditionsOf, EMPTY_CONDITIONS, enginePayload, flightGate, sitlBlock, startBlock, terrainLandingWarning, type FlightConditions } from './readiness'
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

// The V9 level has to be built and cooked first, so that world starts with the app's own campus model.
const firstCampusView = (worldId: TwinWorldId | undefined): CampusView => worldId === 'alamein-v9' ? 'preview' : 'follow'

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
  const [recordUnreal, setRecordUnreal] = useState(false)
  useEffect(() => {
    if (!localUnrealOpen) return
    return pollLocalUnreal(setLocalUnrealOpen, setLocalUnrealError, setUnrealPreview, setUnrealUnverified)
  }, [localUnrealOpen])
  const [benchActive, setBenchActive] = useState(false)
  const [benchError, setBenchError] = useState<string | null>(null)
  const onBenchActive = useCallback((active: boolean, ended?: string) => {
    setBenchActive(active)
    setBenchError(active ? null : ended || null)
  }, [])
  useEffect(() => () => { void getApi().viewport.stopBench() }, [project.id])
  const [managedSitl, setManagedSitl] = useState(false)
  const [startingSitl, setStartingSitl] = useState(false)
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
    const saved = readPref<unknown>(worldPref, navigator.userAgent.includes('Windows') ? 'forest' : null)
    return isTwinWorldId(saved) ? saved : undefined
  })
  const [localAir, setLocalAir] = useState(true)
  const [gustSeed, setGustSeed] = useState<number>()
  const [campusShelter, setCampusShelter] = useState(true)
  const [detailed, setDetailed] = useState(readDetailedPhysics)
  const [traffic, setTraffic] = useState<TrafficLevel>('off')
  const [campusView, setCampusView] = useState<CampusView>(firstCampusView(worldId))
  const [campusLook, setCampusLook] = useState<CampusLook>({ night: false, effects: true })
  const movers = flightMovers(worldId, traffic)
  const world = worldId ? TWIN_WORLDS[worldId] : undefined
  const windowsSitlAvailable = navigator.userAgent.includes('Windows')
  const localUnrealAvailable = windowsSitlAvailable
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
    const saved = readPref<unknown>('flight.panelTab', 'setup')
    return !search.has('field') && gate.ok && isFlightPanelTab(saved) ? saved : 'setup'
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
  const liveOpen = useRef(panelTab === 'recording')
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
  const [mode, setMode] = useState<FlightMode>('attitudeHold')
  const selectedMode = useRef<FlightMode>('attitudeHold')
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
  const [externalSession, setExternalSession] = useState<string>()
  const dismissedSession = useRef<string | undefined>(undefined)
  const waitForExternalIdle = useRef(false)
  useEffect(() => {
    if (benchActive || running || startingSitl || managedSitl || externalSession || localUnrealOpen || openingLocalUnreal) return
    return pollTwinSession(project.id, dismissedSession, waitForExternalIdle, setExternalSession)
  }, [project.id, benchActive, running, startingSitl, managedSitl, externalSession, localUnrealOpen, openingLocalUnreal])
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
  const screen = useFlightFullScreen(running, sticksRegion, clearKeys)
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

  const start = () => {
    if (benchActive || startingSitl || !gate.ok || !tuning || running || startReason !== null) return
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
    projectId: project.id, doc, geo, components, assets, payload, gate, worldId, movers, campusView, campusLook, aircraftMesh, autopilotSensors, exporting: exportPending, startingSitl,
    ownsSitl, ownsLocalUnreal, setExportPending, setExportError, setStartingSitl, setSitlError, setManagedSitl,
    setOpeningLocalUnreal, setLocalUnrealOpen, setLocalUnrealError,
  })
  const blockers = gate.ok ? [] : gate.blockers
  const reason = endReason(frame.ended)
  const openUnreal = useEffectEvent(() => externalActions().openLocalUnreal())
  const showUnreal = !benchActive && localUnrealAvailable && gate.ok && payload.ok && Boolean(aircraftMesh)
    && !startingSitl && !managedSitl && !externalSession && !(hasLocalView(worldId) && campusView === 'preview') && unrealShowsTraffic(worldId, traffic)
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
      }).catch(console.error)
    }
  }, [project.id, showUnreal, worldId, aircraftMesh, movers, campusView, campusLook])

  if (managedSitl || externalSession) {
    return <div className="flex h-full min-h-0 flex-col">
      {managedSitl && sitlUnverified && <div className="px-3 py-2 text-[12.5px]"><UnrealUnverifiedNote /></div>}
      <div className="min-h-0 flex-1">
        <DigitalTwin screen={screen} projectId={project.id} name={project.name} doc={display} geo={geo} idle={idle} worldId={worldId} managedSitl={managedSitl} recordUnreal={recordUnreal}
          campusModel={worldId === 'alamein-v9' && campusView === 'preview'} movers={movers} onBack={async () => {
          if (ownsSitl.current) {
            waitForExternalIdle.current = true
            await getApi().viewport.stopSitl()
          }
          ownsSitl.current = false
          setManagedSitl(false)
          dismissedSession.current = externalSession
          setExternalSession(undefined)
        }} />
      </div>
    </div>
  }
  const alerts = <FlightAlerts aboveView={screen.panelHidden} projectId={project.id} blockers={blockers}
    onFlightField={() => { choosePanelTab('setup'); screen.setPanelShown(true) }}
    frame={frame} partNames={partNames} locked={running} sensorMode={conditions.sensors?.mode}
    messages={{ benchError, engineBlock, landingWarning, startingSitl, sitlError, localUnrealError, unrealUnverified: localUnrealOpen && unrealUnverified, recordingError, exportError, tuningError, runSensorMode,
      loadingTuning: tuning === null, unsupported: tuning?.unsupported,
      onRetryTuning: () => { setTuningError(null); setTuningAttempt(tuningAttempt + 1) } }} />
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="flight-test">
      {leave.state === 'blocked' && <LeaveFlightDialog recording={!!recordingId && !recordingError}
        onKeep={leave.reset} focusView={() => sticksRegion.current?.focus()}
        onStop={() => { stopSource(); setRunning(false) }} />}
      {localUnrealAvailable && <UnrealAssembly doc={doc} geo={geo} onCapture={setAircraftMesh} />}
      <FlightToolbar screen={screen} projectId={project.id} running={running} paused={inputStatus.paused} engineError={engineError}
        ended={reason ? `Run ended: ${reason} at ${frame.timeS.toFixed(3)} s` : null}
        startDisabled={running || benchActive || startingSitl}
        startReason={running ? null : benchActive ? 'Stop the firmware bench first.' : startingSitl ? 'ArduCopter is starting.' : startReason}
        onStart={start} onStop={() => { stopSource(); setRunning(false); clearKeys() }}
        onReset={() => {
          stopSource(); setRunning(false); clearKeys(); historyRef.current = []; setHistory([]); setFrame(idle); latest.current = idle; setEngineError(null)
          setRunSensorMode(undefined)
          headingHold.current = updateHeadingHold(null, keys.current, headingRad(idle))
          setHeldHeading(headingHold.current.headingRad)
        }} onMode={chooseMode}
        input={{ options: deviceOptions, selected: device, locked: running, mode, onChange: setDevice,
          buttons: { enabled: buttonsEnabled, onChange: (enabled) => {
            liveButtonsEnabled.current = enabled
            setButtonsEnabled(enabled)
            writeFlightDeviceButtons(enabled)
            runDeviceControls.current?.resetButtons()
          } },
        }}
        sitl={windowsSitlAvailable ? { starting: startingSitl,
          reason: benchActive ? 'Stop the firmware bench first.' : startingSitl ? null : sitlBlock({ gateOk: gate.ok, aircraftReady: Boolean(aircraftMesh), running, exporting: exportPending }),
          onStart: () => void externalActions().startSitl() } : undefined}
        recordUnreal={windowsSitlAvailable && worldId && !(worldId === 'alamein-v9' && campusView === 'preview') ? { checked: recordUnreal, onChange: setRecordUnreal } : undefined} />
      {benchActive && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-panel px-3 py-2 text-label">
        <span role="status">Firmware bench · headless SITL</span>
        <Button variant="danger" size="sm" onClick={async () => {
          const result = await getApi().viewport.stopBench()
          if (result.ok) setBenchActive(false)
          else setSitlError(result.error.message)
        }}>Stop bench</Button>
      </div>}
      <div className={cn('relative flex min-h-0 flex-1 flex-col overflow-auto @min-[800px]:grid @min-[800px]:grid-rows-[minmax(0,1fr)_auto] @min-[800px]:overflow-hidden',
        screen.panelHidden ? '@min-[800px]:grid-cols-1' : '@min-[800px]:grid-cols-[minmax(0,1fr)_min(40%,400px)]')}>
        <div className={cn('flex min-h-0 min-w-0 flex-col @min-[800px]:col-start-1 @min-[800px]:row-start-1',
          screen.panelHidden ? 'flex-1' : 'h-80 shrink-0 @min-[800px]:h-auto')}>
          {screen.panelHidden && alerts}
          <FlightView doc={display} geo={geo} projectId={project.id} projectName={project.name} worldId={worldId} movers={movers} frame={frame} idle={idle}
            running={running} mode={mode} device={device !== null} pressed={pressed} heldHeading={heldHeading}
            unrealOpen={showUnreal && !localUnrealError && (localUnrealOpen || openingLocalUnreal)} unrealPreview={unrealPreview} region={sticksRegion} onViewFocus={setViewFocused} onBlur={clearKeys}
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
        </div>
        <div className="sticky top-0 bottom-0 z-10 min-w-0 shrink-0 bg-panel @min-[800px]:static @min-[800px]:col-start-1 @min-[800px]:row-start-2">
          {running && !inputStatus.paused && device === null && !viewFocused &&
            <div role="status" data-testid="flight-keyboard-cue" className="flex items-center gap-2 border-t border-line px-3 py-1 text-label text-warn">
              <Keyboard size={16} aria-hidden />Keyboard is not controlling the drone
              <Button className="ml-auto" size="sm" onClick={() => sticksRegion.current?.focus()}>Resume control</Button>
            </div>}
          {/* Until the engine's first frame, the idle frame's battery reads 0 V. */}
          {running && frame !== idle && <FlightInstruments frame={frame} cutoff={conditions.cutoffValue === null ? null : { type: conditions.cutoffType, value: conditions.cutoffValue }} />}
          {running && <FlightRunStrip pause={{ paused: inputStatus.paused, blocker: inputStatus.blocker, device: device !== null,
            sticks: inputStatus.sticks, onToggle: () => runDeviceControls.current?.pause() }}
            command={mode === 'attitudeHold' ? undefined : { command, height: takeoffHeight, paused: inputStatus.paused !== null,
              onHeight: (height) => { liveTakeoffHeight.current = height; setTakeoffHeight(height) },
              onCommand: (next) => runDeviceControls.current?.command(next) }} />}
        </div>
        <FlightSidePanel hidden={screen.panelHidden} alerts={!screen.panelHidden && alerts} tab={panelTab} onTabChange={choosePanelTab}
          setup={{ conditions, onChange: setConditions, blockers, environment: payload.ok ? payload.payload : undefined, terrainId, locked: running,
            sensorSources: sources, sensorMountOf: (partId) =>
              // Match the pose relative to the airframe origin used in mass-input.ts.
              new Vector3().setFromMatrixPosition(worldMatrix(doc, geo, partId)).toArray() }}
          world={{ id: worldId, locked: benchActive || running || startingSitl, localAir, setLocalAir, gustSeed, setGustSeed, campusShelter, setCampusShelter,
            campusView: localUnrealAvailable ? campusView : undefined,
            setCampusView: (value) => { setLocalUnrealError(undefined); setCampusView(value) },
            campusLook, setCampusLook: (value) => { setLocalUnrealError(undefined); setCampusLook(value) },
            traffic, setTraffic: (value) => { setTraffic(value); setFrame(idle) },
            onChange: (value) => {
              const next = isTwinWorldId(value) ? value : undefined
              setLocalUnrealError(undefined)
              writePref(worldPref, next ?? null)
              setWorldId(next)
              setCampusView(firstCampusView(next))
              if (next === 'old-town') setTraffic('town')
              else if (!trafficLevels(next).includes(traffic)) setTraffic('off')
              setFrame(idle)
            } }}
          detailed={{ value: detailed, hasBoard: !!doc.boardFeed, locked: benchActive || running || startingSitl,
            onChange: (value) => { writeDetailedPhysics(value); setDetailed(value) } }}
          thrustFactor={saved !== null && gate.ok ? thrustFactorReadout(gate.thrustFit, saved) : undefined}
          bench={{ active: benchActive, onActive: onBenchActive, blocked: running || startingSitl || exportPending,
            getModel: () => externalActions().autopilotModel(),
            model: gate.ok && payload.ok ? { vehicleLoad: payload.payload, twinWorldId: worldId, sensorProfile: autopilotSensors } : undefined }}
          autopilot={{ sensors: autopilotSensors, exportDisabled: !gate.ok || running || exportPending, onExport: () => void externalActions().exportAutopilotModel(),
            onSensorChange: (key, checked) => setAutopilotSensorOverrides((previous) => ({ ...previous, [key]: checked })) }}
          recording={{ enabled: recordRuns, runBytes, totalBytes, graphs: { source: liveTelemetry.source, hasBoard: !!doc.boardFeed, needsNewFlight: running && !samplesEnabled },
            onChange: (enabled) => { writeRecordRuns(enabled); setRecordRuns(enabled) } }}
          debug={{ frame, mass: mass.mp, indicators, source: 'live', rateLoop: rateLoopLabel(runSensorMode), partNames }} />
      </div>
    </div>
  )
}
