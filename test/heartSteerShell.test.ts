import { createPinia, setActivePinia } from 'pinia'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

// jsdom has no IndexedDB; the plugin store only touches it to install and read settings.
vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

// What was said, whether or not the toast is still up.
const said = vi.hoisted(() => [] as string[])
vi.mock('~/composables/useToast', async (orig) => {
  const real = await orig<typeof import('~/composables/useToast')>()
  const note = <F extends (m: string, o?: object) => number>(f: F) => (m: string, o?: object) => {
    said.push(m)
    return f(m, o)
  }
  return { ...real, toast: Object.assign(note(real.toast), { success: note(real.toast.success), warn: note(real.toast.warn), error: note(real.toast.error) }) }
})

describe('heart rate steering the knob in the app', () => {
  afterAll(() => vi.useRealTimers())

  it('waits for readings, steers with them, and lets go when you turn the knob', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
    localStorage.clear()
    // A resting rate set by hand, so arousal counts from the first beat; calm left on last time.
    localStorage.setItem('ph:heart.rest', JSON.stringify({ manual: true, bpm: 60 }))
    localStorage.setItem('ph:heart.steer', JSON.stringify({ mode: 'calm', calm: { low: 0.1, high: 1 } }))
    setActivePinia(createPinia())
    const { useSessionControlStore } = await import('~/stores/sessionControlStore')
    const { supplyHeartRate } = await import('~/composables/useHeartRate')
    const { useHeartSteer } = await import('~/composables/useHeartSteer')
    const ctl = useSessionControlStore()
    ctl.setIntensityScale(0.6)

    const { settings, steer } = useHeartSteer()
    expect(settings.value.mode).toBe('calm')
    await vi.advanceTimersByTimeAsync(3000)
    // Armed, but nothing to go by yet: the knob stays where you left it.
    expect(steer.status).toBe('waiting')
    expect(ctl.intensityScale).toBe(0.6)

    // Way above resting: full arousal, so calm heads for the floor.
    const src = supplyHeartRate('Test strap')
    for (let i = 0; i < 6; i++) {
      src.push(110)
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(steer.status).toBe('steering')
    expect(ctl.knobBy).toBe('heart')
    expect(ctl.intensityScale).toBeLessThan(0.6)
    expect(ctl.intensityScale).toBeGreaterThan(0.6 - 0.05 * 6 - 0.02)
    expect(said).toContain('Heart rate is steering intensity')

    // Your hand on the knob: steering lets go and says so.
    ctl.setIntensityScale(0.9)
    src.push(110)
    await vi.advanceTimersByTimeAsync(500)
    await nextTick()
    expect(settings.value.mode).toBe('off')
    expect(steer.status).toBe('off')
    expect(said).toContain('Heart-rate steering off')
    src.push(110)
    await vi.advanceTimersByTimeAsync(2000)
    expect(ctl.intensityScale).toBe(0.9)
    src.close()
    // The stores load from cold here, which takes a while when the whole suite runs.
  }, 20_000)
})
