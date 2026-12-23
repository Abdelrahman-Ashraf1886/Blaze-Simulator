/** Reciprocal passive resistance matrix for up to eight separate ESC taps.
 * Each entry is the combined positive and return drop at i per amp at j.
 * A singular matrix (duplicate port or dependent taps) is unsupported. */
export function validPorts(z: number[][], n: number): boolean {
  if (n < 2 || n > 8 || z.length !== n || z.some(row => row.length !== n)) return false
  const l = z.map(row => row.slice())
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let v = z[i]![j]!
      if (!Number.isFinite(v) || v < 0 || v !== z[j]![i] || v > Math.min(z[i]![i]!, z[j]![j]!)) return false
      for (let k = 0; k < j; k++) v -= l[i]![k]! * l[j]![k]!
      if (i === j && !(v > 1e-10 * z[i]![i]!)) return false
      l[i]![j] = i === j ? Math.sqrt(v) : v / l[j]![j]!
    }
  }
  return true
}
