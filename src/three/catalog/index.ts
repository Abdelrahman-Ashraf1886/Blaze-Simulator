/**
 * Detailed models of specific library parts, bundled with the app. Each is built at the
 * part's stated size from a `.sculta` source in this folder (its header gives the sources
 * and what is estimated; export and check with `npm run models`; see README.md for the rules).
 *
 * Like the procedural models (part-models.tsx) these are decoration: sizes, bounds, mass
 * and checks always use the part's envelope. The presets use mn3110's calculated rotor
 * inertia (`mn3110.physics.json`) as a labelled estimate. Pixhawk 6C and M10/M9N GPS
 * are looks-only models whose calculated values are excluded from the simulation.
 */
import type { PartShape, Spin } from '../../../electron/ipc/contract'
import m10gps from './m10gps.glb?url&inline'
import mn3110 from './mn3110.glb?url&inline'
import p13x44 from './p13x44.glb?url&inline'
import p15x5 from './p15x5.glb?url&inline'
import tekko45a from './tekko45a.glb?url&inline'
import tekko4in1 from './tekko4in1.glb?url&inline'
import tattu5200 from './tattu5200.glb?url&inline'
import gensace3600 from './gensace3600.glb?url&inline'
import pm02 from './pm02.glb?url&inline'
import pm06 from './pm06.glb?url&inline'
import sikv3 from './sikv3.glb?url&inline'
import pixhawk6c from './pixhawk6c.glb?url&inline'

export interface CatalogModelInfo {
  /** Also the scene object's name, as `catalog:<name>`. */
  name: string
  /** A data: URL, so it loads from file:// in the packaged app. Metres, +Y up, centred. */
  url: string
  /** The envelope the model was built for. */
  shape: Extract<PartShape, { type: 'cylinder' | 'box' }>
  /** The model's calculated values are excluded from the simulation. */
  looksOnly?: true
}

const MN3110: CatalogModelInfo = { name: 'mn3110', url: mn3110, shape: { type: 'cylinder', radius: 0.01885, height: 0.0285 } }
/** T-Motor carbon props: the stated diameter's disc at the app's 8 mm propeller thickness (links.ts PROP_DISC). */
const P13X44: CatalogModelInfo = { name: 'p13x44', url: p13x44, shape: { type: 'cylinder', radius: 0.1651, height: 0.008 } }
const P15X5: CatalogModelInfo = { name: 'p15x5', url: p15x5, shape: { type: 'cylinder', radius: 0.1905, height: 0.008 } }
const TEKKO4IN1: CatalogModelInfo = { name: 'tekko4in1', url: tekko4in1, shape: { type: 'box', size: [0.048, 0.037, 0.006] } }
const TEKKO45A: CatalogModelInfo = { name: 'tekko45a', url: tekko45a, shape: { type: 'box', size: [0.0173, 0.0343, 0.0045] } }
const TATTU5200: CatalogModelInfo = { name: 'tattu5200', url: tattu5200, shape: { type: 'box', size: [0.133, 0.045, 0.0335] } }
const GENSACE3600: CatalogModelInfo = { name: 'gensace3600', url: gensace3600, shape: { type: 'box', size: [0.13586, 0.04412, 0.02405] } }
const PM02: CatalogModelInfo = { name: 'pm02', url: pm02, shape: { type: 'box', size: [0.025, 0.025, 0.01] }, looksOnly: true }
const PM06: CatalogModelInfo = { name: 'pm06', url: pm06, shape: { type: 'box', size: [0.035, 0.035, 0.01] }, looksOnly: true }
const SIKV3: CatalogModelInfo = { name: 'sikv3', url: sikv3, shape: { type: 'box', size: [0.028, 0.053, 0.0107] }, looksOnly: true }
const PIXHAWK6C: CatalogModelInfo = { name: 'pixhawk6c', url: pixhawk6c, shape: { type: 'box', size: [0.0848, 0.044, 0.0124] }, looksOnly: true }
const M10GPS: CatalogModelInfo = { name: 'm10gps', url: m10gps, shape: { type: 'box', size: [0.05103, 0.05103, 0.01849] }, looksOnly: true }

/** Built-in component id (database/seed/components.v1.json) → its model. */
export const CATALOG_MODELS: Readonly<Record<string, CatalogModelInfo>> = {
  'ed8bd3e2-a6fa-555f-acae-018e66ef83fd': MN3110, // KV470
  '848ce891-d434-50bd-93b7-ee012c0129f8': MN3110, // KV700
  '6a181aa7-121d-543a-ac2d-6d6864946c88': MN3110, // KV780
  '0b593a6b-7366-57ee-88a6-f71140d38214': P13X44, // P13*4.4 CF
  '5a8f99af-4271-5877-b66e-3170dbccfe98': P15X5, // P15*5 CF
  'b80c76e1-16e2-5694-84f6-7231953becc4': TEKKO4IN1, // Tekko32 F4 4in1 50A
  'e739b0af-1cdb-5887-9f28-b23d0f538d87': TEKKO45A, // Tekko32 F4 45A
  '3a9a633d-bb04-5d1e-9665-d15aeaa89d6b': TATTU5200, // Tattu G-Tech 5200mAh 4S
  'f9dce680-adf3-5e24-a58f-891aa138ae8a': GENSACE3600, // Gens ace Adventure G-Tech 3600mAh 4S
  'dca7630f-6f8a-5600-aa25-7ea420e099fb': PM02, // Holybro PM02 V3, looks-only
  'd3e0ee7d-a4ae-5d7c-99e7-16e7c283a504': PM06, // Holybro PM06 V2, looks-only
  '9198d12b-32af-5f85-ba16-f4255f550b96': SIKV3, // SiK Telemetry Radio V3, looks-only

  'cfaa5fdd-37eb-56ed-a221-ef1f57b05567': PIXHAWK6C,
  'c72a4592-2579-5dad-bad2-dbec6c354f4f': M10GPS, // M10 GPS
  '415b7b98-693a-5d84-8332-e02c0b850d10': M10GPS, // M9N GPS
}

const TOLERANCE_M = 1e-5

/** Catalog propellers are drawn counter-clockwise in part coordinates. */
export function catalogScaleX(propellerSpin?: Spin): number {
  return propellerSpin === 'cw' ? -1 : 1
}

/** The linked component's model, or null when there is none or the part has another size (e.g. an override). */
export function catalogModelFor(componentId: string | null | undefined, shape: PartShape): CatalogModelInfo | null {
  const model = componentId && Object.hasOwn(CATALOG_MODELS, componentId) ? CATALOG_MODELS[componentId]! : null
  return model && sameSize(model.shape, shape) ? model : null
}

const near = (a: number, b: number) => Math.abs(a - b) <= TOLERANCE_M

function sameSize(a: CatalogModelInfo['shape'], b: PartShape): boolean {
  if (a.type === 'cylinder') return b.type === 'cylinder' && near(a.radius * 2, b.radius * 2) && near(a.height, b.height)
  return b.type === 'box' && a.size.every((v, i) => near(v, b.size[i]!))
}
