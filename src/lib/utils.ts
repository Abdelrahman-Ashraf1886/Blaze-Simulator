import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// Keep the type scale in the font-size group so it can coexist with text colours.
const merge = extendTailwindMerge({
  extend: { classGroups: { 'font-size': [{ text: ['caption', 'label', 'body', 'title', 'page'] }] } },
})

export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs))
}

const pad = (n: number) => String(n).padStart(2, '0')

export function formatBytes(n: number | null | undefined): string {
  if (n == null) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KiB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MiB`
  return `${(n / 1024 ** 3).toFixed(1)} GiB`
}

/** Compact, sortable local timestamp: `2026-11-20 21:04`. */
export function formatTimestamp(iso: string, { seconds = false }: { seconds?: boolean } = {}): string {
  const d = new Date(iso)
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  return seconds ? `${stamp}:${pad(d.getSeconds())}` : stamp
}
