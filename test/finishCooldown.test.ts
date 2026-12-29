import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('cool down after I came', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
    vi.useFakeTimers()
    setActivePinia(createPinia())
  })
  afterEach(() => vi.useRealTimers())

  it('switches the ready-made rule, and brings it back if it was deleted', async () => {
    const { coolAfterFinish, useRules } = await import('~/composables/useRules')
    const { config } = useRules()
    expect(coolAfterFinish.value).toBe(false)
    coolAfterFinish.value = true
    expect(config.value.rules.filter(r => r.enabled).map(r => r.id)).toEqual(['tpl-finish-cool'])
    coolAfterFinish.value = false
    expect(config.value.rules.some(r => r.enabled)).toBe(false)
    config.value = { ...config.value, enabled: false, rules: [] }
    coolAfterFinish.value = true
    expect(coolAfterFinish.value).toBe(true)
    expect(config.value.rules).toHaveLength(1)
  })

  it('eases down on a finish, and back up when the finish is undone', async () => {
    const { coolAfterFinish, useRules } = await import('~/composables/useRules')
    const { useStatsStore } = await import('~/stores/statsStore')
    const { useSessionControlStore } = await import('~/stores/sessionControlStore')
    useRules()
    coolAfterFinish.value = true
    const ctl = useSessionControlStore()
    ctl.setIntensityScale(0.8, 'ui' as any)
    await vi.advanceTimersByTimeAsync(2000)
    const event = useStatsStore().recordFinish('v.mp4', 10, {})
    await vi.advanceTimersByTimeAsync(8000)
    const low = ctl.intensityScale
    expect(low).toBeLessThan(0.7)
    useStatsStore().removeFinish('v.mp4', event.ts)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(ctl.intensityScale).toBeCloseTo(0.8, 2)
  })
})
