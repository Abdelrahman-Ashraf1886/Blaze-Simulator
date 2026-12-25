import { useMemo } from 'react'
import type { AssemblyDocument } from '../../../electron/ipc/contract'
import { Section } from '@/components/section'
import { HelpTip } from '@/components/ui/help-tip'
import { buildCost, formatUsd } from '@/domain/build-cost'
import { useComponentIndex } from './component-index'
import { linkedComponent } from './links'

/** The "Budget" section of the workshop's left panel. */
export function CostPanel({ doc }: { doc: AssemblyDocument }) {
  const components = useComponentIndex()
  const cost = useMemo(
    () => buildCost(doc.parts.map((p) => ({ name: p.name, component: linkedComponent(p, components) }))),
    [doc.parts, components],
  )
  return (
    <Section title="Budget" collapsible defaultOpen={false} persistKey="workshop.budget"
      summary={<span className={cost.unpriced.length > 0 ? 'text-warn' : 'text-fg'}>
        <span className="num" data-testid="budget-total">{formatUsd(cost.totalUsd)}</span>{cost.unpriced.length > 0 && ' known'}
      </span>}
      actions={<HelpTip topic="Budget">
        Adds the library price of each linked part, one piece each, without shipping or import tax. Open a part in Components to see the shop page and the date it was read.
      </HelpTip>}>
      <div data-testid="budget-panel" className="text-label">
        <ul>
          {cost.lines.map((l) => (
            <li key={l.name} className="flex justify-between gap-3 border-b border-line/60 py-1">
              <span className="min-w-0 truncate" title={l.name}>{l.count > 1 && <span className="num">{l.count} × </span>}{l.name}</span>
              <span className="num">{formatUsd(l.count * l.eachUsd)}</span>
            </li>
          ))}
        </ul>
        {cost.unpriced.length > 0 && <p className="mt-2 text-warn" data-testid="budget-missing">
          No price for {cost.unpriced.length > 6 ? `${cost.unpriced.slice(0, 6).join(', ')} and ${cost.unpriced.length - 6} more` : cost.unpriced.join(', ')}.
        </p>}
      </div>
    </Section>
  )
}
