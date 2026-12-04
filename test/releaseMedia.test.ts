import { afterEach, describe, expect, it, vi } from 'vitest'
import { freeDecoder } from '~/lib/releaseMedia'

vi.mock('~/lib/android/detect', () => ({ isAndroidApp: true }))

function fakeVideo(seeking = false) {
  const el = document.createElement('video')
  Object.defineProperty(el, 'seeking', { value: seeking, configurable: true })
  el.pause = vi.fn()
  el.load = vi.fn()
  el.setAttribute('src', 'blob:x')
  return el
}

afterEach(() => vi.useRealTimers())

describe('freeDecoder in the Android app', () => {
  it('pauses at once, frees after a moment, and waits for a seek under way', async () => {
    vi.useFakeTimers()
    const a = fakeVideo(true)
    const b = fakeVideo()
    const order: string[] = []
    freeDecoder(a, () => order.push('a'))
    freeDecoder(b, () => order.push('b'))
    expect(a.pause).toHaveBeenCalled()
    expect(a.getAttribute('src')).toBe('blob:x')

    await vi.advanceTimersByTimeAsync(500)
    expect(order).toEqual([])
    a.dispatchEvent(new Event('seeked'))
    await vi.advanceTimersByTimeAsync(250)
    expect(order).toEqual(['a'])
    expect(a.hasAttribute('src')).toBe(false)
    expect(a.load).toHaveBeenCalled()

    // One at a time: b gets its own settle after a is gone.
    expect(b.hasAttribute('src')).toBe(true)
    await vi.advanceTimersByTimeAsync(250)
    expect(order).toEqual(['a', 'b'])
  })
})
