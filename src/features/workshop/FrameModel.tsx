import { Edges } from '@react-three/drei'
import type { ThreeEvent } from '@react-three/fiber'
import { useMemo } from 'react'
import { BufferGeometry, CylinderGeometry, ExtrudeGeometry, Path, Quaternion, ShapeGeometry, Vector3, Shape } from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { materials } from '@/three/materials'
import { armShape, clampRoot, clampScrews, padHoles, plateShape, sandwichPlateShape, spacers } from '@/three/frame-shapes'
import type { FrameParams } from '../../../electron/ipc/contract'
import { cn } from '@/lib/utils'
import type { FrameGeometry, MotorMountPoint } from '@/three/frame-geometry'
import { ScreenLabel } from './screen-labels'
import { useWorkshopView } from './view-store'

// sRGB hex; three.js materials do not read CSS variables.
const C = {
  frame: '#2f343b',
  frameEdge: '#5a626d',
  pad: '#454c55',
  arc: '#9aa3ad',
  selected: '#62d2e0', // accent: selection
}

/** Draws the parametric frame and its motor mounts from precomputed geometry. Labels: `MountLabels`. */
export function FrameModel({ geo, params }: { geo: FrameGeometry; params: FrameParams }) {
  const selected = useWorkshopView((s) => s.selectedMount)
  const detail = useWorkshopView((s) => s.detail)
  const t = params.armThickness
  const tp = params.plateThickness ?? 0
  const m = materials()
  // Extruded carbon outlines with a small bevel, all within z ∈ [0, t]. The arms are a
  // hair thinner than the plate so the faces where they overlap never z-fight.
  const plate = useMemo(() => extrude(plateShape(params.plateSize), t, 0), [params.plateSize, t])
  const arm = useMemo(() => {
    const outline = armShape(params.motorDiagonal / 2, params.armWidth, params.plateSize)
    return { geometry: extrude(outline.shape, t - 0.0002, 0.0001), outline }
  }, [params.motorDiagonal, params.armWidth, params.plateSize, t])
  if (!detail) {
    return (
      <group key="simple">
        {(tp ? [t + tp / 2, -tp / 2] : [t / 2]).map((z) => (
          <mesh key={z} position={[0, 0, z]}>
            <boxGeometry args={[params.plateSize, params.plateSize, tp || t]} />
            <meshStandardMaterial color={C.frame} roughness={0.7} metalness={0.15} />
            <Edges color={C.frameEdge} />
          </mesh>
        ))}
        {geo.arms.map((a, i) => (
          <mesh key={i} position={a.center} rotation-z={a.angle}>
            <boxGeometry args={[a.length, params.armWidth, t]} />
            <meshStandardMaterial color={C.frame} roughness={0.7} metalness={0.15} />
            <Edges color={C.frameEdge} />
          </mesh>
        ))}
        {geo.motors.map((mm) => (
          <MotorMount key={mm.id} mount={mm} armWidth={params.armWidth} selected={selected === mm.id} detail={false} clamped={tp > 0} />
        ))}
      </group>
    )
  }
  if (tp) {
    return (
      <group key="detail-sandwich">
        <SandwichFrame geo={geo} params={params} tp={tp} />
        {geo.motors.map((mm) => (
          <MotorMount key={mm.id} mount={mm} armWidth={params.armWidth} selected={selected === mm.id} detail clamped />
        ))}
      </group>
    )
  }
  const screw = Math.max(Math.min(params.armWidth * 0.09, 0.0018), 0.0009)
  return (
    <group key="detail">
      <mesh geometry={plate} material={m.carbon} />
      {geo.arms.map((a, i) => (
        <group key={i} rotation-z={a.angle}>
          <mesh geometry={arm.geometry} material={m.carbon} />
          {/* Two socket-head screws clamp each arm under the plate. */}
          {[-1, 1].map((side) => (
            <SocketScrew key={side} x={arm.outline.root + params.plateSize * 0.12} y={side * arm.outline.rootWidth * 0.26} z={t} r={screw} />
          ))}
        </group>
      ))}
      {geo.motors.map((mm) => (
        <MotorMount key={mm.id} mount={mm} armWidth={params.armWidth} selected={selected === mm.id} detail clamped={false} />
      ))}
    </group>
  )
}

/** Extrudes an outline to `depth` with a 0.2 mm bevel, starting at `z0`. */
function extrude(shape: Shape, depth: number, z0: number) {
  const bevel = Math.min(0.0002, depth * 0.1)
  const g = new ExtrudeGeometry(shape, {
    depth: Math.max(depth - 2 * bevel, depth * 0.5),
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
    curveSegments: 24,
  })
  g.translate(0, 0, z0 + bevel)
  return g
}

/** Two carbon plates clamping whole arms between them, with countersunk heads, spacers and the motor bolts under the pads. */
function SandwichFrame({ geo, params, tp }: { geo: FrameGeometry; params: FrameParams; tp: number }) {
  const m = materials()
  const { plateSize, armWidth, motorDiagonal, armThickness: t } = params
  const plates = useMemo(() => [extrude(sandwichPlateShape(plateSize), tp, -tp), extrude(sandwichPlateShape(plateSize), tp, t)], [plateSize, tp, t])
  // Angles as a string so the hardware is rebuilt only when an arm really moves.
  const key = geo.arms.map((a) => a.angle).join(',')
  const angles = useMemo(() => (key ? key.split(',').map(Number) : []), [key])
  const hardware = useMemo(() => sandwichHardware(angles, plateSize, armWidth, motorDiagonal / 2, t, tp), [angles, plateSize, armWidth, motorDiagonal, t, tp])
  return (
    <>
      {plates.map((g, i) => (
        <mesh key={i} geometry={g} material={m.carbon} />
      ))}
      {angles.map((angle, i) => (
        <SandwichArm key={i} angle={angle} arms={angles.length} params={params} />
      ))}
      {hardware.steel && <mesh geometry={hardware.steel} material={m.steel} />}
      {hardware.chip && <mesh geometry={hardware.chip} material={m.chip} />}
      {hardware.aluminium && <mesh geometry={hardware.aluminium} material={m.aluminium} />}
    </>
  )
}

/** One arm, z in [0, t], with the pad holes turned for its angle. */
function SandwichArm({ angle, arms, params }: { angle: number; arms: number; params: FrameParams }) {
  const { plateSize, armWidth, motorDiagonal, armThickness: t } = params
  const geometry = useMemo(() => {
    const outline = armShape(motorDiagonal / 2, armWidth, plateSize, { root: clampRoot(plateSize, armWidth, arms), angle })
    return extrude(outline.shape, t, 0)
  }, [motorDiagonal, armWidth, plateSize, arms, angle, t])
  return <mesh geometry={geometry} rotation-z={angle} material={materials().carbon} />
}

/** A cylinder along z (three.js builds them along y) from `z - h / 2` to `z + h / 2`. */
function post(rTop: number, rBottom: number, h: number, x: number, y: number, z: number, sides: number) {
  const g = new CylinderGeometry(rTop, rBottom, h, sides)
  g.rotateX(Math.PI / 2)
  g.translate(x, y, z)
  return g
}

function merged(list: BufferGeometry[]) {
  const g = list.length ? mergeGeometries(list) : null
  for (const x of list) x.dispose()
  return g
}

/**
 * All static hardware of a sandwich frame, one geometry per material: steel screw heads
 * (flush with both outer plate faces, 0.1 mm proud) and motor bolt heads under the pads,
 * their dark hex sockets, and the aluminium spacers.
 */
function sandwichHardware(angles: number[], plateSize: number, armWidth: number, motorRadius: number, t: number, tp: number) {
  const steel: BufferGeometry[] = []
  const chip: BufferGeometry[] = []
  const aluminium: BufferGeometry[] = []
  const r = Math.min(0.0028, plateSize * 0.03)
  const head = (x: number, y: number) => {
    for (const [face, dir] of [[t + tp, 1], [-tp, -1]] as const) {
      steel.push(post(r, r, 0.00012, x, y, face + dir * 0.00004, 16))
      chip.push(post(r * 0.45, r * 0.45, 0.00006, x, y, face + dir * 0.00012, 6))
    }
  }
  const root = clampRoot(plateSize, armWidth, angles.length)
  for (const a of angles) {
    const c = Math.cos(a)
    const s = Math.sin(a)
    for (const d of clampScrews(plateSize, root)) head(c * d, s * d)
    // Four bolts hold each motor, up through the arm from below: the outer four of the six holes,
    // since heads in all six would overlap. A pad with four holes uses them all.
    for (const h of padHoles(armWidth, a).slice(-4)) {
      const x = motorRadius + h.x
      steel.push(post(h.r * 1.5, h.r * 1.75, 0.0016, c * x - s * h.y, s * x + c * h.y, -0.0008, 14))
    }
  }
  for (const [x, y] of spacers(angles, plateSize, armWidth)) {
    aluminium.push(post(0.00275, 0.00275, t, x, y, t / 2, 6))
    head(x, y)
  }
  return { steel: merged(steel), chip: merged(chip), aluminium: merged(aluminium) }
}

/** A socket-head cap screw on a surface at height z: aluminium head with a dark hex socket. */
function SocketScrew({ x, y, z, r }: { x: number; y: number; z: number; r: number }) {
  const m = materials()
  return (
    <group position={[x, y, z]}>
      <mesh rotation-x={Math.PI / 2} position-z={r * 0.35} material={m.aluminium}>
        <cylinderGeometry args={[r, r, r * 0.7, 16]} />
      </mesh>
      <mesh rotation-x={Math.PI / 2} position-z={r * 0.72} material={m.chip}>
        <cylinderGeometry args={[r * 0.45, r * 0.45, r * 0.05, 6]} />
      </mesh>
    </group>
  )
}

/** Matches materials().anodizedBlack. */
const ANODIZED_BLACK = '#1d2024'

function MotorMount({ mount, armWidth, selected, detail, clamped }: { mount: MotorMountPoint; armWidth: number; selected: boolean; detail: boolean; clamped: boolean }) {
  const select = (e: ThreeEvent<MouseEvent>) => {
    if (useWorkshopView.getState().measuring) return // the measure tool takes the click
    e.stopPropagation()
    useWorkshopView.getState().selectMount(mount.id)
  }
  // Tilt: rotation about the outward arm axis, applied to everything mounted here.
  const tilt = useMemo(
    () => new Quaternion().setFromAxisAngle(new Vector3(...mount.armDirection), mount.tilt),
    [mount.armDirection, mount.tilt],
  )
  const padRadius = armWidth * 0.9
  // The holes are in the arm's axes; the mount group is in body axes, so the pad is turned by the arm's angle.
  const pad = useMemo(() => {
    const shape = new Shape()
    shape.absarc(0, 0, padRadius, 0, Math.PI * 2, false)
    for (const h of padHoles(armWidth, clamped ? mount.angle : null)) {
      const hole = new Path()
      hole.absarc(h.x, h.y, h.r, 0, Math.PI * 2, false)
      shape.holes.push(hole)
    }
    return new ShapeGeometry(shape, 24)
  }, [armWidth, padRadius, clamped, mount.angle])
  const color = selected ? C.selected : C.arc
  // One material whose props change: swapping an attached primitive for a
  // new material on a live mesh leaves the renderer with a detached one.
  const padMaterial = (
    <meshStandardMaterial
      color={selected ? C.selected : detail ? ANODIZED_BLACK : C.pad}
      metalness={detail && !selected ? 0.6 : 0}
      roughness={detail && !selected ? 0.4 : 0.6}
    />
  )
  return (
    <group position={mount.position} quaternion={tilt}>
      {/* The mount pad: the motor's footprint, 0.1 mm proud so the motor rests on it. Anodized in detail mode, with the bolt holes cut out. */}
      {detail ? (
        <mesh geometry={pad} position-z={0.0001} rotation-z={mount.angle}>
          {padMaterial}
        </mesh>
      ) : (
        <mesh rotation-x={Math.PI / 2} position-z={0.00005}>
          <cylinderGeometry args={[padRadius, padRadius, 0.0001, 32]} />
          {padMaterial}
        </mesh>
      )}
      {/* The holes must not swallow clicks: an invisible full circle takes them. */}
      <mesh position-z={0.0002} onClick={select}>
        <circleGeometry args={[padRadius, 32]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <SpinArrow radius={armWidth * 1.7} spin={mount.spin} color={color} />
    </group>
  )
}

/**
 * A 270° arc with an arrowhead showing rotation as seen from above. With Z up,
 * increasing angle in the XY plane is counter-clockwise from above.
 */
function SpinArrow({ radius, spin, color }: { radius: number; spin: 'cw' | 'ccw'; color: string }) {
  const positions = useMemo(() => {
    const sweep = (Math.PI * 3) / 2
    const steps = 40
    const dir = spin === 'ccw' ? 1 : -1
    const pts: number[] = []
    const at = (a: number): [number, number] => [radius * Math.cos(a), radius * Math.sin(a)]
    for (let i = 0; i <= steps; i++) {
      const [x, y] = at(dir * (sweep * i) / steps)
      pts.push(x, y, 0.001)
    }
    // Arrowhead at the end of the sweep, pointing along the direction of rotation.
    const end = dir * sweep
    const [ex, ey] = at(end)
    const tx = -Math.sin(end) * dir
    const ty = Math.cos(end) * dir
    const head = radius * 0.45
    for (const side of [1, -1]) {
      // back along the tangent, splayed towards/away from the centre
      const bx = ex - tx * head + Math.cos(end) * head * 0.55 * side
      const by = ey - ty * head + Math.sin(end) * head * 0.55 * side
      pts.push(ex, ey, 0.001, bx, by, 0.001)
    }
    return new Float32Array(pts)
  }, [radius, spin])
  const arcCount = 41
  return (
    <group>
      <line>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[positions.slice(0, arcCount * 3), 3]} />
        </bufferGeometry>
        <lineBasicMaterial color={color} />
      </line>
      <lineSegments>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[positions.slice(arcCount * 3), 3]} />
        </bufferGeometry>
        <lineBasicMaterial color={color} />
      </lineSegments>
    </group>
  )
}

/** Clickable motor labels (DOM overlay); a constant size on screen. */
export function MountLabels({ geo, armWidth }: { geo: FrameGeometry; armWidth: number }) {
  const selected = useWorkshopView((s) => s.selectedMount)
  return (
    <>
      {geo.motors.map((m) => (
        <ScreenLabel key={m.id} id={m.id} position={[m.position[0], m.position[1], m.position[2] + armWidth * 1.4]}>
          <button
            type="button"
            data-testid={`mount-${m.id}`}
            data-spin={m.spin}
            aria-pressed={selected === m.id}
            onClick={() => useWorkshopView.getState().selectMount(m.id)}
            title={`Motor ${m.number} · ${m.name} · ${m.spin.toUpperCase()}${m.tilt ? ` · tilt ${deg(m.tilt)}°` : ''}`}
            className={cn(
              'num cursor-pointer select-none whitespace-nowrap rounded-[3px] border px-1.5 py-px text-caption leading-4',
              selected === m.id
                ? 'border-accent bg-accent text-accent-fg'
                : 'border-line-strong bg-chrome/90 text-fg hover:border-fg-subtle',
            )}
          >
            {m.number} · {m.spin.toUpperCase()}
          </button>
        </ScreenLabel>
      ))}
    </>
  )
}

const deg = (rad: number) => Math.round(((rad * 180) / Math.PI) * 10) / 10
