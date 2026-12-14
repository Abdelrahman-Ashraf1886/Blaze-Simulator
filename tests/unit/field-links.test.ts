import { describe, expect, it } from 'vitest'
import { flightFieldPath, readWorkshopTarget, workshopTargetPath } from '../../src/features/flight/field-links'

describe('checklist field links', () => {
  it('puts the flight field in the URL', () => {
    expect(flightFieldPath('p1', 'wind-setting')).toBe('/flight/p1?field=wind-setting')
  })

  it('round-trips a workshop target', () => {
    expect(workshopTargetPath('p1', { kind: 'mount', id: 'motor-1' })).toBe('/workshop/p1?select=mount%3Amotor-1')
    expect(readWorkshopTarget('?select=mount%3Amotor-1')).toEqual({ kind: 'mount', id: 'motor-1' })
  })

  it('ignores an invalid workshop target', () => {
    expect(readWorkshopTarget('?select=nonsense')).toBeNull()
  })
})
