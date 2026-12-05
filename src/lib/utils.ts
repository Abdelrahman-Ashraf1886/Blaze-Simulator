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

/** Compact, sortable local timestamp: `2026-11-20 21:04`. */
export function formatTimestamp(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
