import { describe, expect, it } from 'vitest'
import { DEFAULT_BEHAVIOUR, normaliseBehaviour, seekLabel } from '~/lib/playerBehaviour'

describe('player behaviour settings', () => {
  it('defaults to what the player did before they could be changed', () => {
    // VideoPlayer's IDLE_MS, SEEK_STEP and SKIP, and elapsed / duration on the desktop clock.
    expect(DEFAULT_BEHAVIOUR).toEqual({ hideAfterMs: 2600, seekStep: 5, seekStepFar: 30, doubleTap: 10, clock: 'duration' })
    expect(normaliseBehaviour(null)).toEqual(DEFAULT_BEHAVIOUR)
    expect(normaliseBehaviour(undefined)).toEqual(DEFAULT_BEHAVIOUR)
  })

  it('keeps what is allowed', () => {
    expect(normaliseBehaviour({ hideAfterMs: 0, seekStep: 10, seekStepFar: 60, doubleTap: 30, clock: 'remaining' }))
      .toEqual({ hideAfterMs: 0, seekStep: 10, seekStepFar: 60, doubleTap: 30, clock: 'remaining' })
  })

  it('puts the default in place of anything else, field by field', () => {
    expect(normaliseBehaviour({ hideAfterMs: -1, seekStep: '5', seekStepFar: 7, doubleTap: null, clock: 'left', extra: 1 }))
      .toEqual(DEFAULT_BEHAVIOUR)
    expect(normaliseBehaviour({ seekStep: 3 })).toEqual({ ...DEFAULT_BEHAVIOUR, seekStep: 3 })
    expect(normaliseBehaviour('nonsense')).toEqual(DEFAULT_BEHAVIOUR)
    expect(normaliseBehaviour([1, 2])).toEqual(DEFAULT_BEHAVIOUR)
  })

  it('writes a seek one way', () => {
    expect(seekLabel(5)).toBe('+5s')
    expect(seekLabel(-30)).toBe('−30s')
  })
})
