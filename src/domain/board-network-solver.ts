/** Grounded conductance Laplacian with current injections in amperes. */
export class Unsupported extends Error {}
export function requireCase(condition: boolean, reason: string): asserts condition {
  if (!condition) throw new Unsupported(reason)
}

type Edge = { a: number; b: number; ohm: number }

function dot(a: Float64Array, b: Float64Array) {
  let s = 0
  for (let i = 1; i < a.length; i++) s += a[i]! * b[i]!
  return s
}

/**
 * Node 0 is the ideal feed. Solve positive voltage drops away from it, on
 * both feed and return. The Jacobi-preconditioned conjugate gradient solve
 * uses O(nodes + edges) memory. Never publish a partial iterate.
 */
export function solveDrops(edges: Edge[], currents: Float64Array, rail: string) {
  const size = currents.length
  const parent = Int32Array.from({ length: size }, (_, i) => i)
  function root(i: number) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!
      i = parent[i]!
    }
    return i
  }
  const diag = new Float64Array(size)
  const from = new Int32Array(edges.length), to = new Int32Array(edges.length), g = new Float64Array(edges.length)
  for (const [i, e] of edges.entries()) {
    from[i] = e.a
    to[i] = e.b
    g[i] = 1 / e.ohm
    diag[e.a]! += g[i]!
    diag[e.b]! += g[i]!
    parent[root(e.a)] = root(e.b)
  }
  const source = root(0)
  for (let i = 1; i < size; ++i) {
    requireCase(root(i) === source && Number.isFinite(diag[i]) && diag[i]! > 0,
      `Disconnected copper on ${rail}. Check pad contacts, vias, islands and sheet pitch.`)
  }
  const v = new Float64Array(size), r = currents.slice(), z = new Float64Array(size)
  const product = new Float64Array(size)
  const multiply = (x: Float64Array) => {
    product.fill(0)
    for (let i = 0; i < g.length; ++i) {
      const a = from[i]!, b = to[i]!
      const current = g[i]! * (x[a]! - x[b]!)
      product[a]! += current
      product[b]! -= current
    }
  }
  const precondition = () => {
    for (let i = 1; i < size; ++i) z[i] = r[i]! / diag[i]!
    return dot(r, z)
  }
  const norm = dot(currents, currents)
  let energy = precondition()
  const p = z.slice()
  const limit = Math.min(2000, Math.floor(36_000_000 / Math.max(1, edges.length)))
  for (let iter = 0; iter < limit; ++iter) {
    multiply(p)
    const alpha = energy / dot(p, product)
    requireCase(Number.isFinite(alpha) && alpha > 0, 'Ill-conditioned copper network.')
    for (let i = 1; i < size; ++i) {
      v[i]! += alpha * p[i]!
      r[i]! -= alpha * product[i]!
    }
    if (dot(r, r) <= 1e-22 * norm) {
      // Check Kirchhoff's law from the actual solution, independent of the recurrence.
      multiply(v)
      let residual = 0
      for (let i = 1; i < size; ++i) residual += (product[i]! - currents[i]!) ** 2
      requireCase(residual <= 1e-18 * norm, 'Network current balance is out of tolerance.')
      return v
    }
    const next = precondition()
    const beta = next / energy
    for (let i = 1; i < size; ++i) p[i] = z[i]! + beta * p[i]!
    energy = next
  }
  throw new Unsupported('Copper network did not converge within the iteration budget.')
}
