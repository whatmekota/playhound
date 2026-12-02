import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick } from 'vue'
import { useSmoothPlayhead } from '~/composables/useSmoothPlayhead'
import { cancelPaint, requestPaint, setVideoSolo, SOLO_PAINT_MS } from '~/lib/videoSolo'
import { usePlayerStore } from '~/stores/playerStore'

/** Frames run only when told to. */
function frames() {
  let seq = 0
  const queued = new Map<number, FrameRequestCallback>()
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    queued.set(++seq, cb)
    return seq
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => void queued.delete(id))
  return {
    paint() {
      const cbs = [...queued.values()]
      queued.clear()
      for (const cb of cbs)
        cb(performance.now())
    },
    get pending() {
      return queued.size
    },
  }
}

describe('the video on its own', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => {
    setVideoSolo(false)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('marks the page, so CSS animations outside the player pause', () => {
    setVideoSolo(true)
    expect(document.documentElement.classList.contains('ph-video-solo')).toBe(true)
    setVideoSolo(false)
    expect(document.documentElement.classList.contains('ph-video-solo')).toBe(false)
  })

  it('a main-window panel paints a few times a second instead of every frame', () => {
    vi.useFakeTimers()
    const f = frames()
    const cb = vi.fn()
    requestPaint(cb)
    expect(f.pending).toBe(1)
    setVideoSolo(true)
    const id = requestPaint(cb)
    expect(f.pending).toBe(1)
    vi.advanceTimersByTime(SOLO_PAINT_MS - 1)
    expect(cb).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(cb).toHaveBeenCalledTimes(1)
    cancelPaint(requestPaint(cb))
    vi.advanceTimersByTime(SOLO_PAINT_MS)
    expect(cb).toHaveBeenCalledTimes(1)
    expect(id).toBeLessThan(0)
  })

  it('bars behind the video draw on timeupdate alone, and the bar shown with it keeps every frame', async () => {
    const f = frames()
    const player = usePlayerStore()
    player.videoDuration = 100
    player.isPlaying = true
    const behind = vi.fn()
    const withVideo = vi.fn()
    const scope = effectScope()
    scope.run(() => {
      useSmoothPlayhead(behind)
      useSmoothPlayhead(withVideo, true)
    })
    await nextTick()
    f.paint()
    expect(behind).toHaveBeenCalled()
    expect(withVideo).toHaveBeenCalled()

    setVideoSolo(true)
    await nextTick()
    behind.mockClear()
    withVideo.mockClear()
    f.paint()
    f.paint()
    expect(behind).not.toHaveBeenCalled()
    expect(withVideo).toHaveBeenCalledTimes(2)
    player.currentTime = 12
    await nextTick()
    expect(behind).toHaveBeenLastCalledWith(12)

    setVideoSolo(false)
    await nextTick()
    behind.mockClear()
    f.paint()
    expect(behind).toHaveBeenCalledTimes(1)
    scope.stop()
  })
})
