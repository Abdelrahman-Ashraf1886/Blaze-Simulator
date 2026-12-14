import { beforeEach, describe, expect, it } from 'vitest'
import { useTuningDrafts } from '../../src/features/tuning/draft-store'

describe('tuning drafts', () => {
  beforeEach(() => useTuningDrafts.setState({ drafts: {} }))

  it('keeps one draft per project', () => {
    const { set } = useTuningDrafts.getState()
    const first = { MC_ROLL_P: '3' }
    const second = { MC_ROLL_P: '4' }
    set('a', first)
    set('b', second)

    expect(useTuningDrafts.getState().drafts).toEqual({ a: first, b: second })
  })

  it('clears a draft once it is saved', () => {
    const { set, clearIfSame } = useTuningDrafts.getState()
    const draft = { MC_ROLL_P: '3' }
    set('a', draft)
    clearIfSame('a', draft)

    expect(useTuningDrafts.getState().drafts).toEqual({})
  })

  it('keeps an edit made while a save was running', () => {
    const { set, clearIfSame } = useTuningDrafts.getState()
    const sent = { MC_ROLL_P: '3' }
    const edited = { ...sent }
    set('a', sent)
    set('a', edited)
    clearIfSame('a', sent)

    expect(useTuningDrafts.getState().drafts.a).toBe(edited)
  })
})
