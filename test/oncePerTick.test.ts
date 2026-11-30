import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref, watch } from 'vue'
import { oncePerTick } from '~/lib/oncePerTick'

describe('oncePerTick', () => {
  it('runs once however often it is called in one tick', async () => {
    const run = vi.fn()
    const once = oncePerTick(run)
    once()
    once()
    once()
    expect(run).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('runs again for a call in a later tick', async () => {
    const run = vi.fn()
    const once = oncePerTick(run)
    once()
    await Promise.resolve()
    once()
    await Promise.resolve()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('turns the watchers of several refs set together into one run', async () => {
    const run = vi.fn()
    const once = oncePerTick(run)
    const a = ref(0)
    const b = ref(0)
    watch(a, once)
    watch(b, once)
    a.value = 1
    b.value = 1
    await nextTick()
    await Promise.resolve()
    expect(run).toHaveBeenCalledTimes(1)
  })
})
