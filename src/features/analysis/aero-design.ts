/**
 * The build as the drone aerodynamics analyser reads it: every part except the propellers with its kind,
 * shape, size and place, plus the rotor centres, propeller and take-off mass. Pure (no React, no IPC).
 * Metres and kilograms; body axes as everywhere in the app (X forward, Y left, Z up). Format: drone-aero-design v1.
 */
import type { AssemblyDocument, PartKind } from '../../../electron/ipc/contract'
import { isUnit, toSI } from '../../domain/units'
import type { FrameGeometry } from '../../three/frame-geometry'
import { areaInputs } from '../workshop/aero-input'
import type { AssetBounds } from '../workshop/assembly-ops'
import { linkedComponent, type ComponentIndex } from '../workshop/links'
import { FRAME_BODY_ID, frameBodyName, massState } from '../workshop/mass-input'

type Vec3 = [number, number, number]
export interface AeroPart {
  id: string
  name: string
  kind: PartKind | 'frame-plate' | 'frame-arm' | 'mast'
  shape: { type: 'box'; size: Vec3 } | { type: 'cylinder'; radius: number; height: number } | { type: 'hull'; points: Vec3[] }
  position: Vec3
  quaternion: [number, number, number, number]
}
export interface AeroDesign {
  format: 'drone-aero-design'
  version: 1
  name: string
  mass_kg: number
  speed_ms: number
  propeller: { diameter_in: number; pitch_in: number | null }
  rotors: Vec3[]
  parts: AeroPart[]
}

/** "Motor mount 3", "Motor mounts 2 and 5", "Motor mounts 1, 2 and 4". */
function listed(noun: string, numbers: number[]): string {
  if (numbers.length === 1) return `${noun} ${numbers[0]}`
  return `${noun}s ${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`
}

/** Throws with a plain message when the build lacks something the analyser needs. */
export function aeroDesign(name: string, doc: AssemblyDocument, geo: FrameGeometry, components: ComponentIndex, assets: AssetBounds = {}, speedMs = 12): AeroDesign {
  const { mp, motors } = massState(doc, geo, components, assets)
  if (mp.missingMass.length > 0) throw new Error(`These parts have no mass: ${mp.missingMass.map((m) => m.name).join(', ')}.`)
  // One rotor per motor mount, so every mount needs a motor with a propeller on it. A spare propeller
  // elsewhere on the build is not a rotor: it is left out of the parts and of the size check.
  const props = geo.motors.map((mount) => {
    const motor = doc.parts.find((p) => p.kind === 'motor' && p.parentId === null && p.mountId === mount.id)
    return { mount, prop: motor && doc.parts.find((p) => p.kind === 'propeller' && p.parentId === motor.id) }
  })
  const bare = props.filter((s) => !s.prop).map((s) => s.mount.number)
  if (bare.length === props.length) throw new Error('No motor mount has a motor with a propeller. Fit one to every mount.')
  if (bare.length > 0) throw new Error(`${listed('Motor mount', bare)} ${bare.length === 1 ? 'has' : 'have'} no motor with a propeller. The analyser needs one on every mount.`)
  const inches = (key: 'diameter' | 'pitch') => {
    const sized = props.map(({ prop }) => {
      const spec = prop!.overrides?.[key] ?? linkedComponent(prop!, components)?.specs[key]
      return { name: prop!.name, value: spec && typeof spec.value === 'number' && 'unit' in spec && typeof spec.unit === 'string' && isUnit(spec.unit) ? Math.round((toSI(spec.value, spec.unit) / 0.0254) * 1e4) / 1e4 : null }
    })
    const without = sized.filter((s) => s.value === null).map((s) => s.name)
    if (without.length === sized.length) return null
    const word = key === 'diameter' ? 'diameter' : 'pitch'
    if (without.length > 0) throw new Error(`${without.join(', ')} ${without.length === 1 ? 'has' : 'have'} no ${word}, but the other propellers do. Give every propeller the same ${word}.`)
    const values = [...new Set(sized.map((s) => s.value!))]
    if (values.length > 1) throw new Error(`The propellers have different ${key === 'diameter' ? 'diameters' : 'pitches'} (${values.join(', ')} in). The analyser reads one size.`)
    return values[0]!
  }
  const diameter = inches('diameter')
  if (diameter === null) throw new Error('The propellers need a diameter: link them to library propellers that state one, or enter it.')
  const byId = new Map(doc.parts.map((p) => [p.id, p]))
  // A custom tube with the GPS on it is the GPS mast, as the training drones label it. Other thin
  // tubes (antennas, legs, poles) stay custom, so the model does not treat them as a mast.
  const carriesGps = (id: string, shape: string) =>
    shape === 'cylinder' && byId.get(id)?.kind === 'custom' && doc.parts.some((c) => c.parentId === id && c.kind === 'gps')
  return {
    format: 'drone-aero-design', version: 1, name, mass_kg: mp.totalMassKg, speed_ms: speedMs,
    propeller: { diameter_in: diameter, pitch_in: inches('pitch') },
    rotors: motors.map((m) => [...m.position] as Vec3),
    parts: areaInputs(doc, geo, components, assets).filter((a) => !a.propeller).map((a): AeroPart => {
      const part = byId.get(a.id)
      const s = a.shape
      return {
        id: a.id, name: part?.name ?? frameBodyName(a.id),
        kind: part && carriesGps(part.id, s.type) ? 'mast' : part?.kind ?? (a.id.startsWith(`${FRAME_BODY_ID}:arm-`) ? 'frame-arm' : 'frame-plate'),
        shape: s.type === 'box' ? { type: 'box', size: s.halfExtents.map((h) => 2 * h) as Vec3 } : s.type === 'cylinder' ? { type: 'cylinder', radius: s.radius, height: 2 * s.halfHeight } : { type: 'hull', points: s.points },
        position: [...a.position] as Vec3, quaternion: [...a.quaternion] as [number, number, number, number],
      }
    }),
  }
}
