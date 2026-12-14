import '@/three/setup'
import { Canvas, useFrame } from '@react-three/fiber'
import { GizmoHelper, GizmoViewport, Html, Line } from '@react-three/drei'
import { Suspense, useMemo, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { DoubleSide, Quaternion, Vector3, type Group, type Mesh } from 'three'
import type { AssemblyDocument, AssemblyPart, Spin } from '../../../electron/ipc/contract'
import type { FrameGeometry } from '@/three/frame-geometry'
import { SceneEnvironment } from '@/three/scene-environment'
import { FrameModel } from '../workshop/FrameModel'
import { PartsModel } from '../workshop/PartsModel'
import { mountFrames, shapeExtent, subtreeIds, worldMatrix, type AssetBounds } from '../workshop/assembly-ops'
import { useAssets } from '../workshop/asset-store'
import { EnvironmentMeshes } from '../workshop/environment/EnvironmentMeshes'
import { TWIN_WORLDS, type TwinWorldId } from '@/domain/twin-worlds'
import { TwinWorldScene } from './TwinWorldScene'
import { useComponentIndex } from '../workshop/component-index'
import { linkedComponent, type ComponentIndex } from '../workshop/links'
import { catalogModelFor } from '@/three/catalog'
import { CatalogModel } from '@/three/catalog/CatalogModel'
import { PropellerModel } from '@/three/part-models'
import { toSI, type Unit } from '@/domain/units'
import { FlightTimingProbe, flightTiming } from './flight-timing'
import { frameToPose, windArrow, type FlightFrame, type Vec3 } from './frame'
import { integrateRotorAngle, ROTOR_BLUR_THRESHOLD_RADPS, rotorIsBlurred } from './rotor-spin'
import { readPref, writePref } from '@/lib/prefs'
import { Button } from '@/components/ui/button'
import { CameraRig, FlightCameraControls } from './camera-controls'
import {
  CAMERA_FAR_M, CAMERA_NEAR_M, cameraMount, cameraPrefKey, cameraSettingsFromPref, cameraSettingValid, followSettings,
  hideCameraPart, initialDrag, isExterior, startingCameraSettings, type CameraDrag, type CameraMode,
  type CameraSettings, type ExteriorMode,
} from './camera-view'

const readCameraSettings = (mode: ExteriorMode, starting: CameraSettings) =>
  cameraSettingsFromPref(readPref<unknown>(cameraPrefKey(mode), null), starting)
const worldOverview = { distanceM: 26, heightM: 25, fovDeg: 55 }

function FlightParts({ frame, doc, geo, hiddenCameraId }: {
  frame: FlightFrame; doc: AssemblyDocument; geo: FrameGeometry; hiddenCameraId?: string
}) {
  const components = useComponentIndex()
  const assets = useAssets((s) => s.assets)
  const models = useMemo(() => flightRotorModels(doc, geo, components, assets), [doc, geo, components, assets])
  const stationary = useMemo(() => hiddenCameraId
    ? hideCameraPart(models.stationary, geo, hiddenCameraId) : models.stationary, [models.stationary, geo, hiddenCameraId])
  return <>
    <PartsModel doc={stationary} geo={geo} editable={false} />
    {models.rotors.map((rotor) => <SpinningPropeller key={rotor.prop.id} rotor={rotor} frame={frame} geo={geo} />)}
  </>
}

/** Prepare assembly-space pivots once per assembly change, never in useFrame. */
export function flightRotorModels(doc: AssemblyDocument, geo: FrameGeometry, components: ComponentIndex, assets: AssetBounds): { rotors: Rotor[]; stationary: AssemblyDocument } {
    const mounts = mountFrames(geo)
    const moving = new Set<string>()
    const rotors = geo.motors.flatMap((mount, motorIndex) => {
      // Same mount order and attachment rule as mass-input.ts::motorInputs,
      // which supplies the engine's vehicle definition. Never use part order.
      const motor = doc.parts.find((p) => p.kind === 'motor' && p.parentId === null && p.mountId === mount.id)
      if (!motor) return []
      return doc.parts.filter((p) => p.kind === 'propeller' && p.parentId === motor.id).map((prop) => {
        // Preserve attachments to the propeller without drawing any part twice.
        const descendants = subtreeIds(doc, prop.id)
        for (const id of descendants) moving.add(id)
        const position = new Vector3()
        const orientation = new Quaternion()
        worldMatrix(doc, geo, prop.id).decompose(position, orientation, new Vector3())
        const axis = new Vector3(0, 0, 1).applyQuaternion(mounts.get(mount.id)!.quaternion)
        const discOrientation = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), axis)
        const component = linkedComponent(prop, components)
        const statedBlades = component?.specs.blades?.value
        // Same unlinked display model as the workshop's PropellerModel (two blades).
        const blades = typeof statedBlades === 'number' ? statedBlades : 2
        const pitch = component?.specs.pitch as { value: number; unit: Unit } | undefined
        const extent = shapeExtent(prop.shape, assets)
        const radius = prop.shape.type === 'cylinder' ? prop.shape.radius : extent ? Math.hypot(extent[0], extent[1]) / 2 : null
        const localDoc: AssemblyDocument = {
          ...doc,
          parts: doc.parts.filter((p) => descendants.has(p.id)).map((p) => p.id === prop.id
            ? { ...p, parentId: null, mountId: null, position: [0, 0, 0], rotation: [0, 0, 0, 1] }
            : p),
        }
        const childrenDoc: AssemblyDocument = {
          ...localDoc,
          parts: localDoc.parts.filter((p) => p.id !== prop.id).map((p) => p.parentId === prop.id ? { ...p, parentId: null } : p),
        }
        return { prop, motorIndex, spin: mount.spin, position, orientation, axis, discOrientation, radius, blades,
          pitch: pitch && typeof pitch.value === 'number' ? toSI(pitch.value, pitch.unit) : undefined,
          carbon: typeof component?.specs.material?.value === 'string' && /CF|carbon/i.test(component.specs.material.value),
          localDoc: { ...localDoc, parts: localDoc.parts.filter((p) => p.id === prop.id) }, childrenDoc }
      })
    })
    return { rotors, stationary: { ...doc, parts: doc.parts.filter((p) => !moving.has(p.id)) } }
}

interface Rotor {
  prop: AssemblyPart
  motorIndex: number
  spin: Spin
  position: Vector3
  orientation: Quaternion
  axis: Vector3
  discOrientation: Quaternion
  radius: number | null
  blades: number
  pitch: number | undefined
  carbon: boolean
  localDoc: AssemblyDocument
  childrenDoc: AssemblyDocument
}

function SpinningPropeller({ rotor, frame, geo }: { rotor: Rotor; frame: FlightFrame; geo: FrameGeometry }) {
  const rotation = useRef<Group>(null)
  const blades = useRef<Group>(null)
  const disc = useRef<Mesh>(null)
  const angle = useRef(0)
  const previousTime = useRef(frame.timeS)
  useFrame((_, dtS) => {
    if (frame.timeS < previousTime.current) angle.current = 0
    previousTime.current = frame.timeS
    const omega = frame.motors[rotor.motorIndex]?.omegaRadps ?? 0
    angle.current = integrateRotorAngle(angle.current, omega, dtS, rotor.spin)
    rotation.current?.quaternion.setFromAxisAngle(rotor.axis, angle.current)
    const blurred = rotor.radius !== null && rotorIsBlurred(omega, dtS, rotor.blades)
    if (blades.current) blades.current.visible = !blurred
    if (disc.current) disc.current.visible = blurred
  })
  const { componentId, shape } = rotor.prop
  const catalog = shape.type === 'cylinder' ? catalogModelFor(componentId, shape) : null
  const fallback = shape.type === 'cylinder'
    ? <PropellerModel radius={shape.radius} height={shape.height} blades={rotor.blades} spin={rotor.spin} pitch={rotor.pitch} carbon={rotor.carbon} />
    : <PartsModel doc={rotor.localDoc} geo={geo} editable={false} />
  return <group position={rotor.position}>
    <group ref={rotation}>
      <group quaternion={rotor.orientation}>
        <group ref={blades}>
          {catalog ? <CatalogModel model={catalog} fallback={fallback} propellerSpin={rotor.spin} /> : fallback}
        </group>
        <PartsModel doc={rotor.childrenDoc} geo={geo} editable={false} />
      </group>
    </group>
    {rotor.radius !== null && <mesh ref={disc} quaternion={rotor.discOrientation} visible={false}>
      <circleGeometry args={[rotor.radius, 64]} />
      <meshStandardMaterial color="#8d96a0" side={DoubleSide} transparent opacity={0.25} depthWrite={false} />
    </mesh>}
  </group>
}

const arrowAxis = new Vector3(0, 1, 0)
const arrowOrigin = new Vector3()

function WindArrow({ frame, lengthM, labels }: { frame: FlightFrame; lengthM: number; labels: RefObject<HTMLDivElement | null> }) {
  const args = useMemo(() => [arrowAxis, arrowOrigin, lengthM, '#8cdbff'] as const, [lengthM])
  const wind = frame.environmentLoads && windArrow(frame.environmentLoads.windComWorldMps)
  if (!wind) return null
  const orientation = new Quaternion().setFromUnitVectors(arrowAxis, new Vector3(...wind.direction))
  return <group position={frame.comM} quaternion={orientation}>
    <arrowHelper args={args} />
    {/* A fixed parent: without one, Html moves from the canvas's parent to its event element, and can lose its content. */}
    <Html portal={labels as RefObject<HTMLElement>} position={[0, lengthM, 0]} pointerEvents="none">
      <span className="whitespace-nowrap rounded bg-chrome px-1.5 py-0.5 text-label text-fg num" data-testid="flight-wind-speed">
        Wind {wind.speedMps.toPrecision(3)} m/s
      </span>
    </Html>
  </group>
}

type ViewportProps = { frame: FlightFrame; running?: boolean; twinTrail?: Vec3[]; worldId?: TwinWorldId } & (
  | { doc: AssemblyDocument; geo: FrameGeometry; projectId?: string; replay?: never; liveOverlay?: LiveOverlay }
  | { doc?: never; geo?: never; projectId?: never; replay: { model: ReactNode; environment: ReactNode; follow: CameraSettings }; liveOverlay?: never }
)

type LiveOverlay = { title: ReactNode; status: ReactNode; help: ReactNode; sticks: ReactNode }
export const propellerBlurHint = `Propeller motion blur: translucent discs at ≥${ROTOR_BLUR_THRESHOLD_RADPS.toFixed(1)} rad/s (900 rpm), or sooner at the display’s blade-sampling limit.`

export function FlightViewport({ frame, doc, geo, projectId, running = false, replay, twinTrail, worldId, liveOverlay }: ViewportProps) {
  const pose = frameToPose(frame)
  const world = worldId ? TWIN_WORLDS[worldId] : undefined
  const frontLength = doc ? 0.4 * doc.frame.motorDiagonal : 0.22
  const frontPoints = useMemo<Vec3[]>(() => [[0, 0, 0.02], [frontLength, 0, 0.02]], [frontLength])
  const follow = useMemo(() => replay?.follow ?? followSettings(geo!), [geo, replay])
  const starting = startingCameraSettings(follow)
  const cameraOptions = useMemo(() => ({
    position: [-follow.distanceM, -follow.distanceM, follow.distanceM] as [number, number, number],
    up: [0, 0, 1] as [number, number, number],
    near: CAMERA_NEAR_M, far: CAMERA_FAR_M, fov: follow.fovDeg,
  }), [follow])
  const [mode, setMode] = useState<CameraMode>('Follow')
  const [overview, setOverview] = useState(false)
  const [partId, choosePart] = useState('')
  const [prefs, setPrefs] = useState<Record<ExteriorMode, CameraSettings>>(() => ({
    Chase: readCameraSettings('Chase', starting),
    Orbit: readCameraSettings('Orbit', starting),
    Fixed: readCameraSettings('Fixed', starting),
  }))
  const [drag, setDrag] = useState<Partial<Record<'Orbit' | 'Fixed', CameraDrag>>>({})
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const labels = useRef<HTMLDivElement>(null)
  const cameras = useMemo(() => doc?.parts.filter((part) => part.kind === 'camera') ?? [], [doc])
  const part = cameras.find((entry) => entry.id === partId)
  const mount = useMemo(() => part && doc && geo && cameraMount(doc, geo, part), [doc, geo, part])
  const showOverview = Boolean(world && overview)
  const activeMode = showOverview || (mode === 'FPV' && !mount) ? 'Follow' : mode
  const settings = isExterior(activeMode) ? prefs[activeMode] : starting
  const pointerMode = activeMode === 'Orbit' || activeMode === 'Fixed' ? activeMode : null

  function moveCamera(event: PointerEvent<HTMLDivElement>, mode: 'Orbit' | 'Fixed') {
    if (!pointer.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const { clientWidth, clientHeight } = event.currentTarget
    if (!clientWidth || !clientHeight) return
    // A full-width drag is a revolution. A full-height drag moves one camera radius.
    const azimuthRad = 2 * Math.PI * (pointer.current.x - event.clientX) / clientWidth
    const heightM = settings.distanceM * (event.clientY - pointer.current.y) / clientHeight
    pointer.current = { x: event.clientX, y: event.clientY }
    setDrag((previous) => {
      const current = previous[mode] ?? initialDrag
      return {
        ...previous,
        [mode]: {
          azimuthRad: (current.azimuthRad + azimuthRad) % (2 * Math.PI),
          heightM: Math.max(-CAMERA_FAR_M, Math.min(CAMERA_FAR_M, current.heightM + heightM)),
        },
      }
    })
  }

  return (
    <div className="flex h-full flex-col">
      {projectId && <FlightCameraControls mode={activeMode} setMode={(next) => { setOverview(false); setMode(next) }} parts={cameras} part={part} choosePart={(id) => {
        choosePart(id)
        if (mode === 'FPV' && !cameras.some((entry) => entry.id === id && cameraSettingValid('fovDeg', entry.cameraFovDeg))) setMode('Follow')
      }} projectId={projectId} mount={mount} settings={settings} starting={starting} update={(entry, key, value) => {
        const next = { ...prefs[entry], [key]: value }
        writePref(cameraPrefKey(entry), next)
        setPrefs({ ...prefs, [entry]: next })
      }} />}
      <div className="pointer-events-none relative min-h-[240px] flex-1" aria-label="Z-up flight view" data-testid="flight-viewport" data-camera={activeMode}>
        <div ref={labels} className="absolute inset-0 overflow-hidden" />
        <Canvas camera={cameraOptions} dpr={[1, 2]} fallback={<p className="p-4 text-warn">WebGL is unavailable. Flight diagnostics remain available.</p>}>
          {!replay && flightTiming && <FlightTimingProbe timing={flightTiming} frame={frame} />}
          <color attach="background" args={[world?.skyColor ?? '#101215']} />
          {world && <fog attach="fog" args={[world.skyColor, 32, 170]} />}
          {world ? <>
            <ambientLight intensity={0.8} />
            <directionalLight position={[3, -2, 5]} intensity={2} />
          </> : <>
            <SceneEnvironment />
            <hemisphereLight args={['#dfe6ee', '#3a4048', 1.2]} />
            <directionalLight position={[3, -2, 5]} intensity={2} />
            <directionalLight position={[-4, 3, 2]} intensity={1.2} />
          </>}
          <CameraRig frame={frame} mode={activeMode} running={running} follow={showOverview ? worldOverview : follow} exterior={settings}
            drag={pointerMode ? drag[pointerMode] ?? initialDrag : initialDrag} mount={mount} />
          {replay ? replay.environment : worldId ? <TwinWorldScene worldId={worldId} /> : <EnvironmentMeshes environment={doc?.environment} />}
          {twinTrail && twinTrail.length > 1 && <Line points={twinTrail} color="#65c9ff" lineWidth={1.5} />}
          <group position={pose.position} quaternion={pose.quaternion}>
            {!world && activeMode !== 'FPV' && <Line points={frontPoints} color="#e0605a" lineWidth={2} />}
            {/* Reused workshop models are display-only here; no editor gizmos or picking. */}
            <group raycast={() => null}>
              <Suspense fallback={null}>
                {replay?.model}
                {doc && geo && <>
                  <FrameModel geo={geo} params={doc.frame} />
                  <FlightParts frame={frame} doc={doc} geo={geo} hiddenCameraId={activeMode === 'FPV' ? part?.id : undefined} />
                </>}
              </Suspense>
            </group>
          </group>
          <mesh position={pose.comWorld} renderOrder={10}>
            <sphereGeometry args={[0.012, 16, 12]} />
            <meshBasicMaterial color="#d9a03f" depthTest={false} />
          </mesh>
          {showOverview && <mesh position={pose.position} renderOrder={20}>
            <ringGeometry args={[0.52, 0.62, 40]} />
            <meshBasicMaterial color="#54ecff" side={DoubleSide} depthTest={false} />
          </mesh>}
          {doc && <WindArrow frame={frame} lengthM={doc.frame.motorDiagonal} labels={labels} />}
          <GizmoHelper alignment="bottom-right" margin={[48, 48]}>
            <GizmoViewport disabled axisColors={['#e0605a', '#6fc27a', '#5aa7e0']} labelColor="#101215" />
          </GizmoHelper>
        </Canvas>
        {pointerMode && <div className="pointer-events-auto absolute inset-0 cursor-grab touch-none active:cursor-grabbing"
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return
            event.currentTarget.setPointerCapture(event.pointerId)
            pointer.current = { x: event.clientX, y: event.clientY }
          }}
          onPointerMove={(event) => moveCamera(event, pointerMode)}
          onLostPointerCapture={() => { pointer.current = null }} />}
        <div className="absolute inset-x-3 top-3 flex items-start justify-between gap-2">
          <div className={liveOverlay ? 'min-w-0 rounded-sm bg-chrome/90 px-1.5 py-0.5' : 'min-w-0'}>
            {liveOverlay?.title}
            <p className="text-label text-warn">{replay ? 'Recorded flight' : twinTrail ? 'Digital twin' : 'Live engine'} · {showOverview ? 'Overview' : activeMode} camera · Amber sphere: CoM</p>
            {liveOverlay?.status}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {world && <Button className="pointer-events-auto" size="sm" aria-pressed={showOverview}
              onClick={() => setOverview((current) => !current)}>World overview</Button>}
            {liveOverlay?.help}
          </div>
        </div>
        {liveOverlay?.sticks}
        {!replay && !liveOverlay && <p className="absolute bottom-3 left-3 max-w-[70%] text-label text-fg-muted">{propellerBlurHint}</p>}
      </div>
    </div>
  )
}
