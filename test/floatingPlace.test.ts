import { describe, expect, it } from 'vitest'
import { clampDesktop, clearOf, contentRatio, FLOATING_EDGE, FLOATING_PHONE_MAX_W, FLOATING_PHONE_MIN_W, phoneSize, resizeBy, specSize } from '~/lib/floatingPlace'

describe('floating window places', () => {
  const free = { size: { w: 280, h: 200 } }
  const wide = { size: { w: 288, h: 999 }, aspect: 2 }

  it('opens at the asked size, the aspect deciding the height', () => {
    expect(specSize(free)).toEqual({ w: 280, h: 200 })
    expect(specSize(wide)).toEqual({ w: 288, h: 144 })
    // Nonsense falls back rather than collapsing the window.
    expect(specSize({ size: { w: Number.NaN, h: -5 } })).toEqual({ w: 280, h: 200 })
    expect(contentRatio(wide)).toBe(0.5)
    expect(contentRatio(free)).toBeCloseTo(200 / 280)
  })

  it('stays on the screen, the title bar counted', () => {
    // Dragged past the bottom right of a 1280×800 window.
    expect(clampDesktop({ x: 1200, y: 790, w: 280, h: 200 }, free, 1280, 800, 36))
      .toEqual({ x: 1280 - 280 - FLOATING_EDGE, y: 800 - 200 - 36 - FLOATING_EDGE, w: 280, h: 200 })
    // Bigger than the screen: shrunk to fit, the aspect kept.
    const big = clampDesktop({ x: 0, y: 0, w: 2000, h: 1000 }, wide, 800, 400, 36)
    expect(big.h).toBe(400 - FLOATING_EDGE * 2 - 36)
    expect(big.w).toBe(big.h * 2)
    // Never under the minimum.
    expect(clampDesktop({ x: 20, y: 20, w: 10, h: 10 }, free, 1280, 800, 36)).toMatchObject({ w: 160, h: 90 })
  })

  it('resizes from the corner, keeping the aspect by the bigger pull', () => {
    expect(resizeBy({ w: 280, h: 200 }, 40, -20, free)).toEqual({ w: 320, h: 180 })
    expect(resizeBy({ w: 288, h: 144 }, 10, 50, wide)).toEqual({ w: 388, h: 194 })
    expect(resizeBy({ w: 288, h: 144 }, 60, 5, wide)).toEqual({ w: 348, h: 174 })
    expect(resizeBy({ w: 288, h: 144 }, -500, 0, wide).w).toBe(160)
  })

  it('opens below a window already in its spot, or beside it when there is no room', () => {
    const kerfus = { x: 900, y: 60, w: 288, h: 144 }
    expect(clearOf({ x: 900, y: 60, w: 280, h: 236 }, [kerfus], 800)).toEqual({ x: 900, y: 60 + 144 + 12 })
    expect(clearOf({ x: 900, y: 60, w: 280, h: 700 }, [kerfus], 800)).toEqual({ x: 900 - 280 - 12, y: 60 })
    expect(clearOf({ x: 100, y: 60, w: 280, h: 200 }, [kerfus], 800)).toEqual({ x: 100, y: 60 })
  })

  it('fits a phone\'s stage, keeping the content\'s shape under the bar', () => {
    const stage = { left: 0, top: 40, width: 390, height: 600 }
    expect(phoneSize(200, stage, 0.5, 44)).toEqual({ w: 200, h: 100 + 44 })
    expect(phoneSize(200, stage, 0.5, 0)).toEqual({ w: 200, h: 100 })
    expect(phoneSize(10, stage, 0.5, 44).w).toBe(FLOATING_PHONE_MIN_W)
    expect(phoneSize(5000, stage, 0.5, 44).w).toBe(390 - 16)
    expect(phoneSize(5000, { ...stage, width: 2000 }, 0.5, 44).w).toBe(FLOATING_PHONE_MAX_W)
    // A tall window on a short stage: the height decides.
    expect(phoneSize(400, { left: 0, top: 0, width: 800, height: 300 }, 1, 44)).toEqual({ w: 300 - 16 - 44, h: 300 - 16 })
  })
})
