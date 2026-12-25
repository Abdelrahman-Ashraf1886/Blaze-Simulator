import type { BoardDesign } from '../../electron/ipc/board'
import { validPorts } from './board-matrix'
import type { AssemblyDocument, BoardFeed } from '../../electron/ipc/contract'
import { calculateBoardPower, type BoardPowerCase, type BoardPowerResult } from './board-power'
import { steadyState, type MotorElectrical, type PropulsionDefinition, type ThrottleMap } from './propulsion'

type StudyResult = BoardPowerResult & { portsOhm?: number[][]; portsError?: string }

/** Half-load and one-at-a-time perturbations give every column of the
 * transfer resistance. All solves stay inside the requested DC envelope.
 * This includes shared trunks on either rail and the same mesh checks. */
export function studyWithPorts(board: BoardDesign, load: BoardPowerCase): StudyResult {
  const dc = calculateBoardPower(board, load)
  const n = load.loads.length
  if (!dc.ok || dc.converter || n < 2 || n > 8) return dc
  const fail = (portsError: string): StudyResult => ({ ...dc, portsError })
  const drop = (r: typeof dc.loads[number]) => r.positiveDropV + r.returnDropV
  const z = dc.loads.map(() => new Array<number>(n).fill(0))
  for (const [j, t] of dc.loads.entries()) {
    const loads = load.loads.map((l, k) => k === j ? { ...l, currentA: l.currentA / 2 } : l)
    const lower = calculateBoardPower(board, { ...load, loads })
    if (!lower.ok) return fail(lower.problem)
    dc.loads.forEach((r, i) => { z[i]![j] = 2 * (drop(r) - drop(lower.loads[i]!)) / t.currentA })
  }
  // Suppress only round-off. Refuse appreciable non-reciprocal coupling.
  for (let i = 1; i < n; i++) {
    for (let j = 0; j < i; j++) {
      const a = z[i]![j]!, b = z[j]![i]!
      const limit = Math.min(z[i]![i]!, z[j]![j]!)
      const mean = (a + b) / 2
      if (Math.abs(a - b) > 1e-6 * limit || mean < -1e-6 * limit || mean > limit * 1.000001) {
        return fail('Tap coupling is unresolved. Check the pad choices, load balance and mesh.')
      }
      z[i]![j] = z[j]![i] = Math.min(limit, Math.max(0, mean))
    }
  }
  if (!validPorts(z, n)) return fail('Choose distinct output pairs with independent copper paths.')
  if (dc.loads.some((r, i) => Math.abs(z[i]!.reduce((s, x, j) => s + x * dc.loads[j]!.currentA, 0) / drop(r) - 1) > 1e-6)) {
    return fail('The reduced network failed its direct voltage check.')
  }
  return { ...dc, portsOhm: z }
}

/** Resolve saved mount IDs to propulsion order. Refuse stale or incomplete
 * mappings after changing frame size or removing a motor. */
export function feedModel(feed: BoardFeed, doc: AssemblyDocument, definition: PropulsionDefinition):
  Pick<PropulsionDefinition, 'boardResistanceOhm' | 'boardPortsOhm'> | null {
  if ('resistanceOhm' in feed) {
    return Number.isFinite(feed.resistanceOhm) && feed.resistanceOhm > 0 ? { boardResistanceOhm: feed.resistanceOhm } : null
  }
  const n = definition.motors.length
  if (feed.outputs.length !== n || !validPorts(feed.portsOhm, n)) return null
  const order = definition.motors.map(({ partId }) => {
    const mount = doc.parts.find(p => p.id === partId && p.kind === 'motor')?.mountId
    return feed.outputs.findIndex(o => o.mountId === mount)
  })
  if (order.includes(-1) || new Set(order).size !== n) return null
  return { boardPortsOhm: order.map(i => order.map(j => feed.portsOhm[i]![j]!)) }
}

/** Coordinate solve for equal-throttle steady thrust. Eliminate each port's
 * own series resistance analytically, retaining the other port currents. */
export function steadyPorts(
  models: { electrical: MotorElectrical; kQ: number; map: ThrottleMap }[],
  battery: PropulsionDefinition['battery'], ports: number[][], throttle: number,
) {
  const r = battery.internalResistanceOhm
  const currents = models.map(() => 0)
  for (let step = 0; step < 256; step++) {
    let change = 0
    const states = models.map((m, i) => {
      const v = ports[i]!.reduce((u, z, j) => i === j ? u : u - (r + z) * currents[j]!, battery.openCircuitVoltageV)
      const state = steadyState(m.electrical, m.kQ, Math.max(0, v), throttle, r + ports[i]![i]!, m.map)
      change = Math.max(change, Math.abs(state.supplyCurrent - currents[i]!))
      currents[i] = state.supplyCurrent
      return state
    })
    if (change < 1e-11 && (throttle === 0 || states.every(s => s.motorVoltage > 0))) return states
  }
  return null
}
