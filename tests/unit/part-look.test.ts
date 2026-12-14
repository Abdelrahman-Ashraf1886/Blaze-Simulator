import { describe, expect, it } from 'vitest'
import { boxModelOf } from '../../src/features/workshop/part-look'

describe('detailed model of a box part', () => {
  it('a linked radio or power module wins over the kind it was placed as', () => {
    expect(boxModelOf('sensor', 'peripheral', 'telemetry-radio')).toBe('radio')
    expect(boxModelOf('payload', 'power-module')).toBe('power-module')
    expect(boxModelOf('sensor', 'peripheral', 'gps')).toBe('gps')
  })

  it('an unlinked part follows its kind', () => {
    expect(boxModelOf('sensor')).toBe('module')
    expect(boxModelOf('payload')).toBe('module')
    expect(boxModelOf('gps')).toBe('gps')
    expect(boxModelOf('custom')).toBeNull()
  })
})
