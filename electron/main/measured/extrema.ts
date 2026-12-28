/** Keep extrema in acquisition order. Small budgets prioritize the peak error. */
export function extremaBuckets<T>(points: T[], limit: number, values: ((point: T) => number)[], error?: (point: T) => number): T[] {
  if (points.length <= limit) return points
  const width = values.length * 2 + Number(Boolean(error))
  const buckets = Math.max(1, Math.floor(limit / width))
  const kept: T[] = []
  for (let bucket = 0; bucket < buckets; bucket++) {
    const start = Math.floor(bucket * points.length / buckets)
    const stop = Math.floor((bucket + 1) * points.length / buckets)
    const lows = values.map(() => start)
    const highs = values.map(() => start)
    let peak = start
    for (let i = start + 1; i < stop; i++) {
      const point = points[i]!
      for (const [column, value] of values.entries()) {
        const next = value(point)
        if (next < value(points[lows[column]!]!)) lows[column] = i
        if (next > value(points[highs[column]!]!)) highs[column] = i
      }
      if (error && error(point) > error(points[peak]!)) peak = i
    }
    const indexes = new Set(error ? [peak] : [])
    for (const [column, value] of values.entries()) {
      const lo = lows[column]!, hi = highs[column]!
      const highFirst = Math.abs(value(points[hi]!)) >= Math.abs(value(points[lo]!))
      indexes.add(highFirst ? hi : lo)
      indexes.add(highFirst ? lo : hi)
    }
    // Include bucket edges when duplicate extrema leave room.
    indexes.add(start)
    indexes.add(stop - 1)
    const budget = Math.floor((bucket + 1) * limit / buckets) - Math.floor(bucket * limit / buckets)
    for (const index of [...indexes].slice(0, budget).sort((a, b) => a - b)) kept.push(points[index]!)
  }
  return kept
}
