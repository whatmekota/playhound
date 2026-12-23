import { describe, expect, it } from 'vitest'
import { isTopOverlay, overlayDepth, popOverlay, pushOverlay } from '~/lib/overlayStack'

describe('overlay stack', () => {
  it('starts empty, and nothing is on top of an empty stack', () => {
    expect(overlayDepth()).toBe(0)
    expect(isTopOverlay(Symbol('stray'))).toBe(false)
    expect(isTopOverlay(null)).toBe(false)
  })

  it('the last one pushed is the top one', () => {
    const a = pushOverlay('modal')
    const b = pushOverlay('popover')
    expect(overlayDepth()).toBe(2)
    expect(isTopOverlay(b)).toBe(true)
    expect(isTopOverlay(a)).toBe(false)
    popOverlay(b)
    expect(isTopOverlay(a)).toBe(true)
    popOverlay(a)
    expect(overlayDepth()).toBe(0)
  })

  it('a layer under the top can close first, and closing twice is harmless', () => {
    const a = pushOverlay()
    const b = pushOverlay()
    popOverlay(a)
    popOverlay(a)
    expect(overlayDepth()).toBe(1)
    expect(isTopOverlay(b)).toBe(true)
    popOverlay(b)
    popOverlay(undefined)
    expect(overlayDepth()).toBe(0)
  })
})
