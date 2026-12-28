import type { TraceGap } from '@/domain/measured-log'
import type { ComparisonPoint } from '@/domain/trace-compare'
import { axisTicks, displayUnit } from './measured-format'

const width = 720, height = 220, top = 14, bottom = 44
const charWidth = 8

export function MeasuredGraph({ series, excluded, unit, label, simulated }: {
  series: readonly ComparisonPoint[][]; excluded: readonly TraceGap[]; unit: string; label: string; simulated: boolean
}) {
  let from = Infinity, to = -Infinity, low = Infinity, high = -Infinity
  for (const { fromS, toS } of excluded) {
    from = Math.min(from, fromS, toS)
    to = Math.max(to, fromS, toS)
  }
  for (const segment of series) for (const point of segment) {
    from = Math.min(from, point.timeS)
    to = Math.max(to, point.timeS)
    low = Math.min(low, point.measured, point.simulated)
    high = Math.max(high, point.measured, point.simulated)
  }
  if (!Number.isFinite(low)) return null
  const extent = { from, to, low, high }
  if (from === to) { from -= 0.5; to += 0.5 }
  if (low === high) { low -= 0.5; high += 0.5 }
  const xt = axisTicks(from, to, 7), yt = axisTicks(low, high)
  const xPadding = Math.max(0, ...xt.map(({ label }) => label.length)) * charWidth / 2 + 6
  const left = Math.max(xPadding, Math.max(0, ...yt.map(({ label }) => label.length)) * charWidth + 14)
  const right = xPadding
  const suffix = displayUnit(unit)
  const x = (time: number) => left + (time - from) / (to - from) * (width - left - right)
  const y = (value: number) => height - bottom - (value - low) / (high - low) * (height - top - bottom)
  const spoken = (value: number) => Number(value.toPrecision(4))
  const traces = simulated ? ['measured', 'simulated'] as const : ['measured'] as const

  return (
    <figure className="min-w-0 rounded-sm border border-line bg-panel p-2">
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-label">
        <span><span aria-hidden="true" className="mr-1 text-accent">━</span>{label}{suffix && ` (${suffix})`}</span>
        {simulated && <span><span aria-hidden="true" className="mr-1 text-fg">┄</span>Simulated run</span>}
        {!!excluded.length && <span className="text-warn">{simulated ? 'Shaded areas are excluded' : 'Shaded areas mark gaps'}</span>}
      </figcaption>
      <svg role="img" aria-label={`${label} over flight log time${simulated ? ', against the simulated run' : ''}. ` +
        `Time from ${spoken(extent.from)} to ${spoken(extent.to)} seconds. Values from ${spoken(extent.low)} to ${spoken(extent.high)}${suffix && ` ${suffix}`}. ` +
        `${series.length} trace segments, ${excluded.length} marked stretches.`}
        viewBox={`0 0 ${width} ${height}`} className="block w-full font-mono" style={{ fontSize: 12 }}>
        {excluded.map((gap, index) => <rect key={index} x={x(Math.min(gap.fromS, gap.toS))} y={top}
          width={Math.max(2, Math.abs(x(gap.toS) - x(gap.fromS)))} height={height - top - bottom}
          className="fill-warn/20" data-testid="excluded-stretch" />)}
        {yt.map(({ value, label }) => <g key={value}>
          <line x1={left} x2={width - right} y1={y(value)} y2={y(value)} className="stroke-line" />
          <text x={left - 7} y={y(value)} dominantBaseline="middle" textAnchor="end" className="fill-fg-muted">{label}</text>
        </g>)}
        {xt.map(({ value: time, label }) => <text key={time} x={x(time)} y={height - bottom + 16} textAnchor="middle" className="fill-fg-muted">{label}</text>)}
        <text x={(left + width - right) / 2} y={height - 10} textAnchor="middle" className="fill-fg-muted">Flight log time (s)</text>
        {traces.map((trace) => series.map((segment, index) => {
          const stroke = trace === 'measured' ? 'text-accent' : 'text-fg'
          return segment.length === 1
            ? <circle key={`${trace}-${index}`} cx={x(segment[0]!.timeS)} cy={y(segment[0]![trace])} r={2.5} fill="currentColor" className={stroke} />
            : <polyline key={`${trace}-${index}`} points={segment.map((point) => `${x(point.timeS)},${y(point[trace])}`).join(' ')}
                fill="none" stroke="currentColor" strokeWidth={1.5} strokeDasharray={trace === 'simulated' ? '5 4' : undefined} className={stroke} />
        }))}
      </svg>
    </figure>
  )
}
