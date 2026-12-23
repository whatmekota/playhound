import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushOnLeave, laterWrite } from '~/lib/laterWrite'

describe('laterWrite', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('writes once, after the last change has rested', () => {
    const write = vi.fn()
    const w = laterWrite(write, 200)
    w.touch()
    vi.advanceTimersByTime(150)
    w.touch()
    vi.advanceTimersByTime(150)
    expect(write).not.toHaveBeenCalled()
    expect(w.pending()).toBe(true)
    vi.advanceTimersByTime(50)
    expect(write).toHaveBeenCalledTimes(1)
    expect(w.pending()).toBe(false)
  })

  it('flush writes at once, and only when a write is waiting', () => {
    const write = vi.fn()
    const w = laterWrite(write, 200)
    w.flush()
    expect(write).not.toHaveBeenCalled()
    w.touch()
    w.flush()
    expect(write).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(500)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('cancel drops the waiting write', () => {
    const write = vi.fn()
    const w = laterWrite(write, 200)
    w.touch()
    w.cancel()
    vi.advanceTimersByTime(500)
    w.flush()
    expect(write).not.toHaveBeenCalled()
  })

  it('flushes when the page goes away, and not after the undo', () => {
    const write = vi.fn()
    const w = laterWrite(write, 200)
    const stop = flushOnLeave(w)
    w.touch()
    window.dispatchEvent(new Event('pagehide'))
    expect(write).toHaveBeenCalledTimes(1)
    // Nothing waiting: leaving writes nothing (a restored backup stays as restored).
    window.dispatchEvent(new Event('pagehide'))
    expect(write).toHaveBeenCalledTimes(1)
    stop()
    w.touch()
    window.dispatchEvent(new Event('pagehide'))
    expect(write).toHaveBeenCalledTimes(1)
    w.cancel()
  })
})
