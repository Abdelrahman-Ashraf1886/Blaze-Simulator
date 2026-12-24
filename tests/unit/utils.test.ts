import { describe, expect, it } from 'vitest'
import { cn, formatBytes, formatTimestamp } from '../../src/lib/utils'

describe('cn', () => {
  it('keeps a text colour alongside a type-scale class', () => {
    expect(cn('text-fg', 'text-label')).toBe('text-fg text-label')
  })

  it('keeps the last type-scale class', () => {
    expect(cn('text-label', 'text-body')).toBe('text-body')
  })
})

it('formats byte counts in binary units and distinguishes zero from missing data', () => {
  expect(formatBytes(null)).toBe('—')
  expect(formatBytes(undefined)).toBe('—')
  expect(formatBytes(0)).toBe('0 B')
  expect(formatBytes(1023)).toBe('1023 B')
  expect(formatBytes(1024)).toBe('1.0 KiB')
  expect(formatBytes(1536)).toBe('1.5 KiB')
  expect(formatBytes(1024 ** 2)).toBe('1.0 MiB')
  expect(formatBytes(1024 ** 3)).toBe('1.0 GiB')
})

it('adds local seconds only when requested', () => {
  const iso = new Date(2026, 10, 20, 21, 4, 5).toISOString()
  expect(formatTimestamp(iso)).toBe('2026-11-20 21:04')
  expect(formatTimestamp(iso, { seconds: true })).toBe('2026-11-20 21:04:05')
})
