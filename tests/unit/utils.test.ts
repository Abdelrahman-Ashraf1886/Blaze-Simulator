import { describe, expect, it } from 'vitest'
import { cn } from '../../src/lib/utils'

describe('cn', () => {
  it('keeps a text colour alongside a type-scale class', () => {
    expect(cn('text-fg', 'text-label')).toBe('text-fg text-label')
  })

  it('keeps the last type-scale class', () => {
    expect(cn('text-label', 'text-body')).toBe('text-body')
  })
})
