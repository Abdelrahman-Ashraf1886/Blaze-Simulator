/**
 * Detailed models of specific library parts, bundled with the app. Each is built at the
 * part's stated size from a `.sculta` source in this folder (its header gives the sources
 * and what is estimated; export and check with `npm run models`; see README.md for the rules).
 *
 * Like the procedural models (part-models.tsx) these are decoration: sizes, bounds, mass
 * and checks always use the part's envelope. The presets use mn3110's calculated rotor
 * inertia (`mn3110.physics.json`) as a labelled estimate.
 */
import type { PartShape } from '../../../electron/ipc/contract'
import mn3110 from './mn3110.glb?url&inline'

export interface CatalogModelInfo {
  /** Also the scene object's name, as `catalog:<name>`. */
  name: string
  /** A data: URL, so it loads from file:// in the packaged app. Metres, +Y up, centred. */
  url: string
  /** The envelope the model was built for. */
  shape: Extract<PartShape, { type: 'cylinder' }>
}

const MN3110: CatalogModelInfo = { name: 'mn3110', url: mn3110, shape: { type: 'cylinder', radius: 0.01885, height: 0.0285 } }

/** Built-in component id (database/seed/components.v1.json) → its model. */
export const CATALOG_MODELS: Readonly<Record<string, CatalogModelInfo>> = {
  'ed8bd3e2-a6fa-555f-acae-018e66ef83fd': MN3110, // KV470
  '848ce891-d434-50bd-93b7-ee012c0129f8': MN3110, // KV700
  '6a181aa7-121d-543a-ac2d-6d6864946c88': MN3110, // KV780
}

const TOLERANCE_M = 1e-5

/** The linked component's model, or null when there is none or the part has another size (e.g. an override). */
export function catalogModelFor(componentId: string | null | undefined, shape: PartShape): CatalogModelInfo | null {
  const model = componentId && Object.hasOwn(CATALOG_MODELS, componentId) ? CATALOG_MODELS[componentId]! : null
  if (!model || shape.type !== 'cylinder') return null
  const fits = Math.abs(shape.radius * 2 - model.shape.radius * 2) <= TOLERANCE_M && Math.abs(shape.height - model.shape.height) <= TOLERANCE_M
  return fits ? model : null
}
