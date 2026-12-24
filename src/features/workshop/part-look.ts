import type { PartKind } from '../../../electron/ipc/contract'

export type BoxModel = 'battery' | 'esc' | 'flight-controller' | 'power-module' | 'gps' | 'radio' | 'camera' | 'landing-gear' | 'module'

/** Which detailed model a box-shaped part is drawn with, or null for the plain box. */
export function boxModelOf(kind: PartKind, category?: string, role?: string): BoxModel | null {
  if (kind === 'battery' || kind === 'esc' || kind === 'flight-controller') return kind
  // The linked component before the kind: presets place the radio as a sensor and the power module as a payload.
  if (category === 'power-module') return 'power-module'
  if (role === 'gps' || kind === 'gps') return 'gps'
  if (role === 'telemetry-radio') return 'radio'
  if (category === 'camera') return 'camera'
  if (kind === 'camera' || kind === 'landing-gear') return kind
  return kind === 'sensor' || kind === 'payload' ? 'module' : null
}
