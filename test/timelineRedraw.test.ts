import { describe, expect, it } from 'vitest'
import { playheadPixel, shouldRedraw } from '~/components/player/timelineRedraw'

const frame = (px: number, w = 1200, h = 44, dpr = 1) => ({ px, w, h, dpr })

describe('the timeline skips frames that would paint the same picture', () => {
  it('puts the playhead on a device pixel, inside the bar', () => {
    expect(playheadPixel(600, 1200, 1200, 1)).toBe(600)
    expect(playheadPixel(600.4, 1200, 1200, 1)).toBe(600)
    expect(playheadPixel(600.4, 1200, 1200, 2)).toBe(1201)
    expect(playheadPixel(-5, 1200, 1200, 1)).toBe(0)
    expect(playheadPixel(5000, 1200, 1200, 1.5)).toBe(1800)
    expect(playheadPixel(10, 0, 1200, 1)).toBe(0)
    expect(playheadPixel(10, Number.NaN, 1200, 1)).toBe(0)
  })

  it('paints the first time, and when a redraw was asked for (nothing recorded)', () => {
    expect(shouldRedraw(null, frame(0), false)).toBe(true)
  })

  it('skips a clock frame on the same pixel and paints on the next one', () => {
    // 20 minutes on 1200 px: a pixel a second, so 16 ms on is the same pixel.
    const a = frame(playheadPixel(100, 1200, 1200, 1))
    const b = frame(playheadPixel(100.016, 1200, 1200, 1))
    const c = frame(playheadPixel(101, 1200, 1200, 1))
    expect(shouldRedraw(a, b, false)).toBe(false)
    expect(shouldRedraw(a, c, false)).toBe(true)
  })

  it('paints a seek back while paused', () => {
    expect(shouldRedraw(frame(500), frame(120), false)).toBe(true)
  })

  it('never skips while the pointer is on the bar or dragging it', () => {
    expect(shouldRedraw(frame(500), frame(500), true)).toBe(true)
  })

  it('paints after a resize or a change of screen scale', () => {
    expect(shouldRedraw(frame(500), frame(500, 1300), false)).toBe(true)
    expect(shouldRedraw(frame(500), frame(500, 1200, 64), false)).toBe(true)
    expect(shouldRedraw(frame(500), frame(500, 1200, 44, 2), false)).toBe(true)
  })
})
