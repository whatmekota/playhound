import { describe, expect, it } from 'vitest'
import { clampDesktop, clearOf, contentRatio, firstPlace, FLOATING_EDGE, FLOATING_OPACITY_MIN, FLOATING_PHONE_MAX_W, FLOATING_PHONE_MIN_W, floatingOpacity, floatingPlaces, normalisePlaces, phoneSize, resizeBy, setFloatingOpacity, specSize } from '~/lib/floatingPlace'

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

  it('first opens below the player\'s title strip in a top corner, clear of the edges', () => {
    const stage = { left: 60, top: 0, width: 1000, height: 700 }
    expect(firstPlace('tr', 288, 144, stage)).toEqual({ x: 60 + 1000 - 288 - 12, y: 52 })
    expect(firstPlace('tl', 288, 144, stage)).toEqual({ x: 72, y: 52 })
    expect(firstPlace('br', 288, 144, stage)).toEqual({ x: 60 + 1000 - 288 - 12, y: 700 - 144 - 12 })
    // A stage too short for that: the corner as it was.
    expect(firstPlace('tl', 288, 144, { ...stage, height: 180 })).toEqual({ x: 72, y: 12 })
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

  it('keeps a window\'s opacity where it can still be found, and solid when there is none', () => {
    expect(floatingOpacity(undefined)).toBe(1)
    expect(floatingOpacity('0.5')).toBe(1)
    expect(floatingOpacity(Number.NaN)).toBe(1)
    expect(floatingOpacity(0.7)).toBe(0.7)
    expect(floatingOpacity(0)).toBe(FLOATING_OPACITY_MIN)
    expect(floatingOpacity(-3)).toBe(FLOATING_OPACITY_MIN)
    expect(floatingOpacity(4)).toBe(1)
  })

  it('loads places saved before windows had an opacity, and tidies one that is out of range', () => {
    const old = { kerfus: { x: 900, y: 60, w: 288, h: 144, bare: true, corner: 'tl', pw: 168 } }
    expect(normalisePlaces(old)).toEqual(old)
    expect(normalisePlaces({ a: { x: 1, opacity: 0.05 }, b: { x: 2, opacity: 1 }, c: { x: 3, opacity: 'half' }, d: { x: 4, opacity: 0.55 } }))
      .toEqual({ a: { x: 1, opacity: FLOATING_OPACITY_MIN }, b: { x: 2 }, c: { x: 3 }, d: { x: 4, opacity: 0.55 } })
    expect(normalisePlaces(null)).toEqual({})
    expect(normalisePlaces([1, 2])).toEqual({})
    expect(normalisePlaces({ a: 5, b: null, c: { x: 1 } })).toEqual({ c: { x: 1 } })
  })

  it('sets a window\'s opacity without touching where it is', () => {
    const places = floatingPlaces()
    places.value = { kerfus: { x: 10, y: 20, w: 288, h: 144 } }
    setFloatingOpacity('kerfus', 0.6)
    expect(places.value.kerfus).toEqual({ x: 10, y: 20, w: 288, h: 144, opacity: 0.6 })
    setFloatingOpacity('kerfus', 0.1)
    expect(places.value.kerfus.opacity).toBe(FLOATING_OPACITY_MIN)
    // Solid again: nothing is written down.
    setFloatingOpacity('kerfus', 1)
    expect(places.value.kerfus).toEqual({ x: 10, y: 20, w: 288, h: 144 })
    // A window that was never opened can have one set too.
    setFloatingOpacity('plugin:x', 0.8)
    expect(places.value['plugin:x']).toEqual({ opacity: 0.8 })
  })
})
