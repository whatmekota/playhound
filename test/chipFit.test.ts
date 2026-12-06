import { describe, expect, it } from 'vitest'
import { chipWidth, fitChips } from '~/lib/chipFit'

describe('tag chips on a narrow card', () => {
  it('shows every chip that fits whole', () => {
    expect(fitChips([50, 40], 160)).toBe(2)
    expect(fitChips([], 160)).toBe(0)
  })

  it('leaves room for "+N" when some don\'t fit', () => {
    // 50 + 4 + 40 = 94 fits, but then "+1" needs 4 + 20 more: 118 > 110.
    expect(fitChips([50, 40, 60], 110)).toBe(1)
    expect(fitChips([50, 40, 60], 120)).toBe(2)
  })

  it('always shows the first, cut short if it must be', () => {
    expect(fitChips([200, 40], 150)).toBe(1)
    expect(fitChips([200], 150)).toBe(1)
  })

  it('measures a chip by its text', () => {
    expect(chipWidth('animation')).toBeGreaterThan(chipWidth('vr'))
    expect(chipWidth('vr')).toBeGreaterThanOrEqual(14 + 2)
  })
})
