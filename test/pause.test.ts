import { afterEach, describe, expect, it, vi } from 'vitest'
import { pause } from '~/lib/pause'

afterEach(() => vi.useRealTimers())

describe('pause', () => {
  it('waits the time it was given', async () => {
    vi.useFakeTimers()
    let done = false
    void pause(1500).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(1499)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toBe(true)
  })

  it('ends at once when the signal fires during the wait', async () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    let done = false
    void pause(60_000, abort.signal).then(() => { done = true })
    abort.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(true)
  })

  it('does not wait at all when the signal had already fired', async () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    abort.abort()
    let done = false
    void pause(60_000, abort.signal).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(true)
  })
})
