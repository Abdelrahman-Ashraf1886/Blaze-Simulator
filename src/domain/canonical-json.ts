export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
}

export function byCanonicalContent<T>(items: readonly T[]): T[] {
  return items.map((item) => [canonical(item), item] as const)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, item]) => item)
}
