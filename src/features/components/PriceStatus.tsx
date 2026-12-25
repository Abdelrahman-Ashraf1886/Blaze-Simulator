import { RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { formatUsd } from '@/domain/build-cost'
import { readAutoPrices, writeAutoPrices } from '@/lib/prefs'
import { cn, formatTimestamp } from '@/lib/utils'
import { usePrices } from '@/stores/prices'

const NAMES_SHOWN = 8

/** When the shop prices were last read, what changed, and a button to read them again. */
export function PriceStatus({ className }: { className?: string }) {
  const { checking, last, error, refresh } = usePrices()
  const [auto, setAuto] = useState(readAutoPrices)
  const changes = last?.changes ?? []
  const failed = last?.failed ?? []
  return (
    <div data-testid="price-status" className={cn('text-label text-fg-muted', className)}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span role="status">
          {checking
            ? 'Reading prices from the shops…'
            : last?.checkedAt
              ? `Prices read ${formatTimestamp(last.checkedAt)}. ${changes.length === 0 ? 'None changed' : `${changes.length} changed`}.`
              : 'Prices have not been read on this computer yet.'}
        </span>
        <Button size="sm" variant="ghost" disabled={checking} onClick={() => void refresh(true)} data-testid="refresh-prices">
          <RefreshCw className={checking ? 'animate-spin' : undefined} /> Refresh prices
        </Button>
        <Checkbox checked={auto} onChange={(e) => { writeAutoPrices(e.target.checked); setAuto(e.target.checked) }}>
          Refresh when the app starts
        </Checkbox>
      </div>
      {error && <p role="alert" className="mt-1 text-warn">{error}</p>}
      {!checking && changes.length > 0 && (
        <ul className="mt-1" data-testid="price-changes">
          {changes.slice(0, NAMES_SHOWN).map((c) => (
            <li key={c.id}>{c.name} <span className="num">{formatUsd(c.from)} → {formatUsd(c.to)}</span></li>
          ))}
          {changes.length > NAMES_SHOWN && <li>and {changes.length - NAMES_SHOWN} more</li>}
        </ul>
      )}
      {!checking && !error && last?.checkedAt && failed.length + last.notLive > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer">{failed.length + last.notLive} parts keep an older price, shown with its own date</summary>
          <ul className="mt-1" data-testid="price-failures">
            {failed.map((f) => <li key={f.id}>{f.name}: {f.reason}</li>)}
            {last.notLive > 0 && <li>{last.notLive} parts have no shop page the app can read</li>}
          </ul>
        </details>
      )}
    </div>
  )
}
