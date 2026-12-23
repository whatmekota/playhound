import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dismissToast, toast, useToast } from '~/composables/useToast'

const { toasts } = useToast()

describe('toasts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    for (const t of [...toasts])
      dismissToast(t.id)
    vi.useRealTimers()
  })

  it('a repeated key keeps the card and its id, with the new text', () => {
    const a = toast('Volume 40%', { key: 'vol', detail: 'Muted', icon: 'i-x' })
    const card = toasts[0]
    const b = toast('Volume 50%', { key: 'vol' })
    expect(b).toBe(a)
    expect(toasts).toHaveLength(1)
    expect(toasts[0]).toBe(card)
    expect(toasts[0].message).toBe('Volume 50%')
    // What the second call did not give is gone, not left over from the first.
    expect(toasts[0].detail).toBeUndefined()
    expect(toasts[0].icon).toBeUndefined()
  })

  it('a repeated key starts the time over', () => {
    toast('one', { key: 'k', duration: 1000 })
    vi.advanceTimersByTime(800)
    toast('two', { key: 'k', duration: 1000 })
    vi.advanceTimersByTime(800)
    expect(toasts).toHaveLength(1)
    vi.advanceTimersByTime(300)
    expect(toasts).toHaveLength(0)
  })

  it('after the keyed card has gone, the key gets a new one', () => {
    const a = toast('one', { key: 'k' })
    dismissToast(a)
    const b = toast('two', { key: 'k' })
    expect(b).not.toBe(a)
    expect(toasts.map(t => t.message)).toEqual(['two'])
  })

  it('different keys and no key stack, four at most', () => {
    toast('a', { key: 'a' })
    toast('b', { key: 'b' })
    toast('c')
    toast('d')
    toast('e')
    expect(toasts.map(t => t.message)).toEqual(['b', 'c', 'd', 'e'])
  })
})
