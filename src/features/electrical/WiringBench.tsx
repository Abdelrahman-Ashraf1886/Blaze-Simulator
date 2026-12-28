import '@/three/setup'
import { Html, Line, OrbitControls } from '@react-three/drei'
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber'
import { Component, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { CatmullRomCurve3, Color, Matrix4, Plane, TubeGeometry, Vector3, type InstancedMesh } from 'three'
import type { AssemblyDocument, PinEnd } from '../../../electron/ipc/contract'
import type { Pin } from '../../domain/pins'
import { join } from '../../domain/pins'
import { Button } from '@/components/ui/button'
import { registerTestHook, testHooksEnabled } from '@/lib/test-hooks'
import { LibraryModel } from '@/three/boards/LibraryModel'
import type { FrameGeometry } from '@/three/frame-geometry'
import { SceneEnvironment } from '@/three/scene-environment'
import type { ComponentIndex } from '../workshop/links'
import { PartBody } from '../workshop/PartsModel'
import { drawnWires, wirePath, type BenchLayout, type DrawnWire, type PlacedPart } from './bench-layout'

export type BenchSelection = { kind: 'wire' | 'pin-wire' | 'part'; id: string } | null

const ACCENT = '#62d2e0'
const TABLE = new Plane(new Vector3(0, 0, 1), 0)
const roleText: Record<Pin['role'], string> = {
  ground: 'Ground', 'supply-out': 'Gives power', 'supply-in': 'Takes power', 'supply-both': 'Gives or takes power', output: 'Output', input: 'Input',
  both: 'Input or output', phase: 'Motor phase', none: 'Not connected inside', unknown: 'Direction not verified',
}
export const CONTACT_CAUTION = "Check the maker's manual before wiring"
export const voltsText = (pin: Pin) => pin.role === 'ground' ? '0 V'
  : pin.voltageLabel ?? (pin.volts ? `${pin.volts[0] === pin.volts[1] ? '' : `${Number(pin.volts[0].toFixed(1))} to `}${Number(pin.volts[1].toFixed(1))} V` : 'Voltage not verified')

class SceneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed
      ? <p role="status" className="p-6 text-warn">The 3D view could not be shown. Use the 2D diagram, or join contacts from the list.</p>
      : this.props.children
  }
}

/** The project's electronics on a table: every contact can be clicked, and cables show their real wires. */
export function WiringBench({ doc, geo, components, layout, selection, start, onSelect, onPin, onMove, onCancel }: {
  doc: AssemblyDocument
  geo: FrameGeometry
  components: ComponentIndex
  layout: BenchLayout
  selection: BenchSelection
  /** The first contact of the wire being drawn. */
  start: PinEnd | null
  onSelect: (selection: BenchSelection) => void
  onPin: (end: PinEnd) => void
  onMove: (partId: string, x: number, y: number) => void
  onCancel: () => void
}) {
  const [hover, setHover] = useState<PinEnd | null>(null)
  const [cursor, setCursor] = useState<[number, number, number] | null>(null)
  const byId = useMemo(() => new Map(doc.parts.map((part) => [part.id, part])), [doc.parts])
  const [fit, setFit] = useState(0)
  const [drag, setDrag] = useState<{ id: string; grab: [number, number]; by: [number, number] } | null>(null)
  const wires = useMemo(() => drawnWires(doc, layout), [doc, layout])
  const fits = useMemo(() => {
    if (!start) return null
    const ok = new Set<string>()
    for (const part of layout.parts) {
      for (const pin of part.pins) {
        const result = join(layout.index, start, { partId: part.bench.id, pin: pin.id }, doc.wires)
        if (result.type === 'cable' || (result.type === 'pin' && !result.problem)) ok.add(`${part.bench.id}\n${pin.id}`)
      }
    }
    return ok
  }, [start, layout, doc.wires])
  const placed = (end: PinEnd | null) => end ? layout.parts.find((p) => p.bench.id === end.partId)?.pins.find((p) => p.id === end.pin) : undefined
  const from = placed(start)
  const target = placed(hover)
  const shown = hover ?? start
  const info = shown && layout.index.pin(shown)
  const live = from && (target && hover ? wirePath(from, target, 0.045) : cursor ? [from.at, [from.at[0], from.at[1], from.at[2] + 0.02] as [number, number, number], cursor] : null)

  return (
    <div className="relative h-full min-h-0" data-testid="wiring-bench" data-parts={layout.parts.length} data-joining={start !== null}>
      <SceneBoundary>
        <Canvas frameloop="demand" dpr={[1, 2]} gl={{ antialias: true }} camera={{ fov: 35, near: 0.002, far: 20, position: [-0.35, -0.55, 0.65] }}
          onPointerMissed={() => (start ? onCancel() : onSelect(null))}
          fallback={<p className="p-6 text-label text-fg-muted">The 3D view needs WebGL. Update the graphics driver, or use the 2D diagram.</p>}>
          <color attach="background" args={['#15171a']} />
          <SceneEnvironment />
          <hemisphereLight args={['#dfe6ee', '#1a1d21', 0.6]} />
          <directionalLight position={[0.6, -0.8, 1.6]} intensity={1.5} />
          <BenchCamera layout={layout} focus={selection?.kind === 'part' ? selection.id : null} still={drag !== null} fit={fit} />
          <mesh position={[0, 0, -0.0005]} onPointerMove={start || drag ? (e) => {
            const p = e.ray.intersectPlane(TABLE, new Vector3())
            if (!p) return
            if (drag) setDrag({ ...drag, by: [p.x - drag.grab[0], p.y - drag.grab[1]] })
            else setCursor([p.x, p.y, 0.004])
          } : undefined}>
            <planeGeometry args={[3, 3]} />
            <meshStandardMaterial color="#1d2024" roughness={0.95} />
          </mesh>
          {layout.parts.map((p) => {
            const by = drag?.id === p.bench.id ? drag.by : null
            return (
              <group key={p.bench.id} position={by ? [by[0], by[1], 0] : [0, 0, 0]}>
                <group position={p.position} rotation-z={p.yaw} name={`bench:${p.bench.name}`}
                  onPointerDown={(e: ThreeEvent<PointerEvent>) => {
                    if (e.button !== 0 || start) return
                    const at = e.ray.intersectPlane(TABLE, new Vector3())
                    if (!at) return
                    e.stopPropagation()
                    ;(e.target as Element).setPointerCapture(e.pointerId)
                    setDrag({ id: p.bench.id, grab: [at.x, at.y], by: [0, 0] })
                  }}
                  onPointerMove={(e: ThreeEvent<PointerEvent>) => {
                    if (drag?.id !== p.bench.id) return
                    const at = e.ray.intersectPlane(TABLE, new Vector3())
                    if (at) setDrag({ ...drag, by: [at.x - drag.grab[0], at.y - drag.grab[1]] })
                  }}
                  onPointerUp={(e: ThreeEvent<PointerEvent>) => {
                    if (drag?.id !== p.bench.id) return
                    e.stopPropagation()
                    const [dx, dy] = drag.by
                    setDrag(null)
                    if (Math.hypot(dx, dy) < 0.003) onSelect({ kind: 'part', id: p.bench.id })
                    else onMove(p.bench.id, (p.position[0] + dx) * 1000, (p.position[1] + dy) * 1000)
                  }}
                  onPointerCancel={() => setDrag(null)}
                  // While a wire is being drawn, a contact partly behind its board still takes the click it was hovered for.
                  onClick={(e: ThreeEvent<MouseEvent>) => { if (!start) e.stopPropagation() }}>
                  <Suspense fallback={null}>
                    {p.bench.board ? <LibraryModel id={p.model ?? p.bench.board.id} fallback={<BoardEnvelope board={p.bench.board} />} />
                      : p.part && <PartBody part={p.part} geo={geo} components={components} connectors={p.connectors} byId={byId} model={p.model} />}
                  </Suspense>
                </group>
                <Pins placed={p} fits={fits} start={start} hover={hover} onHover={setHover} onPin={onPin} />
              </group>
            )
          })}
          {!drag && wires.map((w) => <WireTube key={w.key} wire={w} selected={selection?.kind !== 'part' && selection?.id === w.wireId}
            onSelect={start ? undefined : () => onSelect({ kind: w.single ? 'pin-wire' : 'wire', id: w.wireId })} />)}
          {live && <Line points={live} color={ACCENT} lineWidth={2} />}
          {info && placed(shown) && <Html position={placed(shown)!.at} style={{ pointerEvents: 'none' }} zIndexRange={[5, 0]}>
            <span className="ml-2 whitespace-nowrap rounded-sm bg-chrome px-1.5 py-0.5 text-label text-fg">{info.label}</span>
          </Html>}
          {testHooksEnabled() && <BenchProbe layout={layout} />}
        </Canvas>
      </SceneBoundary>
      <Button size="sm" className="absolute bottom-2 right-3" onClick={() => setFit((n) => n + 1)}>Show everything</Button>
      <p className="pointer-events-none absolute bottom-2 left-3 right-40 text-label text-fg-muted" role="status" data-testid="bench-readout">
        {info && shown ? <><span className="text-fg">{layout.index.label(shown)}</span> · {roleText[info.role]} · <span className="num">{voltsText(info)}</span>{info.functions.length > 0 && ` · ${info.functions.slice(0, 3).join(', ')}`}{info.notVerified.length > 0 && <span className="block text-warn">{CONTACT_CAUTION}</span>}</>
          : 'Click a contact, then another, to join them. Drag a part to move it.'}
        {start && ' · Esc cancels'}
      </p>
    </div>
  )
}

function BoardEnvelope({ board }: { board: NonNullable<PlacedPart['bench']['board']> }) {
  return <mesh>
    <boxGeometry args={board.size.mm.map((v) => v * 0.001) as [number, number, number]} />
    <meshStandardMaterial color="#43534c" />
  </mesh>
}

const COLORS = { idle: new Color('#c9a75a'), fit: new Color(ACCENT), dim: new Color('#4a4e54'), hot: new Color('#ffffff') }

function Pins({ placed, fits, start, hover, onHover, onPin }: {
  placed: PlacedPart
  fits: ReadonlySet<string> | null
  start: PinEnd | null
  hover: PinEnd | null
  onHover: (end: PinEnd | null) => void
  onPin: (end: PinEnd) => void
}) {
  const ref = useRef<InstancedMesh>(null)
  const invalidate = useThree((s) => s.invalidate)
  const { pins, bench: { id: partId } } = placed
  useLayoutEffect(() => {
    const mesh = ref.current
    if (!mesh) return
    pins.forEach((p, i) => mesh.setMatrixAt(i, new Matrix4().makeScale(p.radius, p.radius, p.radius).setPosition(...p.at)))
    mesh.instanceMatrix.needsUpdate = true
    mesh.computeBoundingSphere()
    invalidate()
  }, [pins, invalidate])
  useLayoutEffect(() => {
    const mesh = ref.current
    if (!mesh) return
    const is = (end: PinEnd | null, pin: string) => end?.partId === partId && end.pin === pin
    pins.forEach((p, i) => mesh.setColorAt(i, is(hover, p.id) || is(start, p.id) ? COLORS.hot : fits ? (fits.has(`${partId}\n${p.id}`) ? COLORS.fit : COLORS.dim) : COLORS.idle))
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    invalidate()
  }, [pins, partId, fits, start, hover, invalidate])
  const end = (e: { instanceId?: number }): PinEnd | null => {
    const pin = e.instanceId === undefined ? undefined : pins[e.instanceId]
    return pin ? { partId, pin: pin.id } : null
  }
  if (pins.length === 0) return null
  return (
    <instancedMesh key={pins.length} ref={ref} args={[undefined, undefined, pins.length]}
      onPointerMove={(e) => { e.stopPropagation(); const at = end(e); if (at && (hover?.pin !== at.pin || hover.partId !== at.partId)) onHover(at) }}
      onPointerOut={() => onHover(null)}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => { e.stopPropagation(); const at = end(e); if (at) onPin(at) }}>
      <sphereGeometry args={[1, 12, 8]} />
      <meshStandardMaterial roughness={0.35} metalness={0.4} />
    </instancedMesh>
  )
}

function WireTube({ wire, selected, onSelect }: { wire: DrawnWire; selected: boolean; onSelect?: () => void }) {
  const geometry = useMemo(() => new TubeGeometry(new CatmullRomCurve3(wire.points.map((p) => new Vector3(...p)), false, 'centripetal'), 40, wire.radius, 8), [wire])
  useEffect(() => () => geometry.dispose(), [geometry])
  return (
    <mesh geometry={geometry} onClick={onSelect && ((e) => { e.stopPropagation(); onSelect() })}>
      <meshStandardMaterial color={wire.color} roughness={0.55} emissive={selected ? ACCENT : '#000000'} emissiveIntensity={selected ? 0.7 : 0} />
    </mesh>
  )
}

/** Frames the whole bench first, and a part when it is selected. The user's own view stays otherwise. */
function BenchCamera({ layout, focus, still, fit }: { layout: BenchLayout; focus: string | null; still: boolean; fit: number }) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null)
  const get = useThree((s) => s.get)
  const latest = useRef(layout)
  useLayoutEffect(() => { latest.current = layout }, [layout])
  const frame = useCallback((center: [number, number, number], radius: number) => {
    const { camera, size, invalidate } = get()
    const distance = radius / Math.sin((35 * Math.PI) / 360) / Math.min(1, size.width / size.height)
    camera.position.set(center[0] - distance * 0.25, center[1] - distance * 0.55, center[2] + distance * 0.8)
    controls.current?.target.set(...center)
    controls.current?.update()
    invalidate()
  }, [get])
  useLayoutEffect(() => {
    const one = focus ? latest.current.parts.find((p) => p.bench.id === focus) : undefined
    if (one) frame(one.position, Math.max(0.03, one.extent * 1.5))
  }, [focus, frame])
  const empty = layout.parts.length === 0
  useLayoutEffect(() => {
    const parts = latest.current.parts
    if (empty) return
    const xs = parts.flatMap((p) => [p.position[0] - p.extent, p.position[0] + p.extent])
    const ys = parts.flatMap((p) => [p.position[1] - p.extent, p.position[1] + p.extent])
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    frame([(x0 + x1) / 2, (y0 + y1) / 2, 0], Math.max(0.06, Math.hypot(x1 - x0, y1 - y0) / 2) * 0.7)
  }, [empty, fit, frame])
  return <OrbitControls ref={controls} enabled={!still} enableDamping={false} minDistance={0.02} maxDistance={3} maxPolarAngle={Math.PI / 2 - 0.02} zoomToCursor />
}

function BenchProbe({ layout }: { layout: BenchLayout }) {
  const get = useThree((s) => s.get)
  useEffect(() => registerTestHook('benchModel', (name: string) => !!get().scene.getObjectByName(`library:${name}`)), [get])
  useEffect(() => registerTestHook('benchPin', (part: string, pin: string) => {
    const placed = layout.parts.find((p) => p.bench.name === part)
    // Without a contact: the part itself, where it is drawn.
    const at = pin ? placed?.pins.find((p) => p.id === pin) : placed && { at: get().scene.getObjectByName(`bench:${part}`)?.getWorldPosition(new Vector3()).toArray() ?? placed.position }
    if (!at) return null
    const { camera, gl } = get()
    const v = new Vector3(...at.at).project(camera)
    const r = gl.domElement.getBoundingClientRect()
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height }
  }), [get, layout])
  return null
}
