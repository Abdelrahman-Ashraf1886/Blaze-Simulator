import type { ModeRating } from '@/domain/vibration'

const LABELS: Record<ModeRating, string> = { good: 'good', average: 'average', poor: 'poor', unknown: 'not rated' }

export function RatingChip({ rating }: { rating: ModeRating }) {
  return <span className={`rep-chip rep-${rating}`} data-rating={rating}>{LABELS[rating]}</span>
}
