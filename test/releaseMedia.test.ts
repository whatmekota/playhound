import { afterEach, describe, expect, it, vi } from 'vitest'
import { freeDecoder, hiddenDecoderState, hiddenVideo } from '~/lib/releaseMedia'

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

  it('keeps at most two hidden decoders alive, the ones being freed included', async () => {
    vi.useFakeTimers()
    const stub = (v: HTMLVideoElement) => Object.assign(v, { pause: vi.fn(), load: vi.fn() })
    const a = stub(await hiddenVideo())
    const b = stub(await hiddenVideo())
    let c: HTMLVideoElement | null = null
    void hiddenVideo().then(v => (c = stub(v)))
    await vi.advanceTimersByTimeAsync(0)
    expect(c).toBeNull()
    expect(hiddenDecoderState()).toEqual({ live: 2, waiting: 1 })

    freeDecoder(a)
    await vi.advanceTimersByTimeAsync(100)
    expect(c).toBeNull() // a is still being let go
    await vi.advanceTimersByTimeAsync(200)
    expect(c).not.toBeNull()
    expect(hiddenDecoderState()).toEqual({ live: 2, waiting: 0 })

    freeDecoder(b)
    freeDecoder(c!)
    await vi.advanceTimersByTimeAsync(1000)
    expect(hiddenDecoderState()).toEqual({ live: 0, waiting: 0 })
  })

  it('hands a slot on after a while when one is never freed', async () => {
    vi.useFakeTimers()
    const leaked = [await hiddenVideo(), await hiddenVideo()]
    let next: HTMLVideoElement | null = null
    void hiddenVideo().then(v => (next = v))
    await vi.advanceTimersByTimeAsync(14_000)
    expect(next).toBeNull()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(next).not.toBeNull()
    for (const v of [...leaked, next!]) {
      Object.assign(v, { pause: vi.fn(), load: vi.fn() })
      freeDecoder(v)
    }
    await vi.advanceTimersByTimeAsync(1000)
    expect(hiddenDecoderState()).toEqual({ live: 0, waiting: 0 })
  })
})
