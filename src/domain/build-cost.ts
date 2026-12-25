/** What the linked components of a build cost, from the prices the library cites. */
import type { Component } from '../../electron/ipc/component-fields'
import { toSI, type Unit } from './units'

/** The component's price for one piece in US dollars, or null when no price is known. */
export function priceUsd(component: Pick<Component, 'specs'> | null): number | null {
  const spec = component?.specs.price
  return spec && typeof spec.value === 'number' && 'unit' in spec ? toSI(spec.value, spec.unit as Unit) : null
}

export interface CostLine { name: string; count: number; eachUsd: number }
export interface BuildCost { totalUsd: number; lines: CostLine[]; unpriced: string[] }

/** Repeated components are grouped. Parts without a price are named, never counted as free. */
export function buildCost(parts: readonly { name: string; component: Component | null }[]): BuildCost {
  const lines = new Map<string, CostLine>()
  const unpriced: string[] = []
  for (const { name, component } of parts) {
    const each = priceUsd(component)
    if (!component || each === null) {
      unpriced.push(name)
      continue
    }
    const line = lines.get(component.id) ?? { name: component.name, count: 0, eachUsd: each }
    line.count++
    lines.set(component.id, line)
  }
  const sorted = [...lines.values()].sort((a, b) => b.count * b.eachUsd - a.count * a.eachUsd)
  return { totalUsd: sorted.reduce((sum, l) => sum + l.count * l.eachUsd, 0), lines: sorted, unpriced }
}

export const formatUsd = (usd: number | null) =>
  usd === null ? '–' : usd.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
