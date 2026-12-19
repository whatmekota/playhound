import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { liveTrace, setTraceContext, startSessionHistory, traceRuleFired } from '../src/composables/useSessionHistory'
import { useTCode } from '../src/composables/useTCode'
import { TRACE_STEP_MS, TRACE_TAIL_MS } from '../src/lib/sessionTrace'
import { useDeviceStore } from '../src/stores/deviceStore'
import { useSessionControlStore } from '../src/stores/sessionControlStore'
import { useStatsStore } from '../src/stores/statsStore'

const saved = new Map<string, unknown>()
vi.mock('../src/lib/idb', async orig => ({
  ...(await orig<typeof import('../src/lib/idb')>()),
  traceDb: {
    get: async (start: number) => saved.get(String(start)),
    set: async (start: number, t: unknown) => void saved.set(String(start), t),
    del: async (start: number) => void saved.delete(String(start)),
    keys: async () => [...saved.keys()],
    clear: async () => saved.clear(),
  },
}))

describe('session history recorder', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 16, 21, 0, 0))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('samples a session while it runs, a little after, and writes it out', async () => {
    const stats = useStatsStore()
    const control = useSessionControlStore()
    const device = useDeviceStore()
    const { sendPosition } = useTCode()
    let fx: string[] = []
    setTraceContext(() => ({ act: ['Video'], fx }))
    startSessionHistory()

    stats.startSession('a.mp4', true)
    const start = stats.history.sessions[0].start

    // A stroke a second (up and down), sent every 50 ms, for a minute.
    async function stroke(ms: number) {
      for (let t = 0; t < ms; t += 50) {
        sendPosition('L0', 0.5 - 0.4 * Math.cos((Date.now() / 1000) * Math.PI * 2), 50)
        await vi.advanceTimersByTimeAsync(50)
      }
    }
    await stroke(60_000)
    const tr = liveTrace.value!
    expect(tr.start).toBe(start)
    // The first tick only reads back what was saved for it.
    expect(tr.t.length).toBeGreaterThanOrEqual(10)
    expect(tr.videos).toEqual(['a.mp4'])
    expect(tr.vid.every(v => v === 0)).toBe(true)
    expect(tr.knob.every(k => k === 100)).toBe(true)
    const pace = tr.spm.slice(2)
    expect(Math.min(...pace)).toBeGreaterThanOrEqual(48)
    expect(Math.max(...pace)).toBeLessThanOrEqual(72)
    // 0.8 travel each way, twice a second: about 160 units a second.
    expect(tr.speed.at(-1)).toBeGreaterThan(140)
    // Written out every six samples.
    expect(saved.has(String(start))).toBe(true)
    // What was going on, with each sample; and a rule that fired, on the next one.
    expect(tr.sets).toEqual([['Video']])
    expect(tr.act!.every(a => a === 0)).toBe(true)
    expect(tr.act).toHaveLength(tr.t.length)
    expect(tr.vibe!.every(v => v === null)).toBe(true)
    fx = ['Hypno']
    traceRuleFired('Cool down')
    await stroke(TRACE_STEP_MS)
    expect(tr.rules).toMatchObject([{ name: 'Cool down' }])
    expect(tr.sets![tr.fx!.at(-1)!]).toEqual(['Hypno'])

    // An edge holds the next sample back; the knob turned shows as it is.
    control.setIntensityScale(1.5)
    control.edge('key', { videoName: 'a.mp4', videoTime: 60 })
    control.tick(performance.now() + 2000)
    await stroke(TRACE_STEP_MS)
    expect(tr.hold.at(-1)).toBeGreaterThan(0)
    expect(tr.knob.at(-1)).toBe(150)

    // Paused: samples go on for the tail, then stop.
    stats.setPlaying(false)
    const before = tr.t.length
    await vi.advanceTimersByTimeAsync(TRACE_TAIL_MS + 4 * TRACE_STEP_MS)
    const after = tr.t.length
    expect(after - before).toBeGreaterThan(TRACE_TAIL_MS / TRACE_STEP_MS - 3)
    expect(after - before).toBeLessThanOrEqual(TRACE_TAIL_MS / TRACE_STEP_MS + 1)
    expect(tr.vid.at(-1)).toBe(-1)
    await vi.advanceTimersByTimeAsync(5 * TRACE_STEP_MS)
    expect(tr.t.length).toBe(after)
    // What was left unwritten went out when it stopped.
    expect((saved.get(String(start)) as { t: number[] }).t.length).toBe(after)

    // A device connecting and letting go.
    device.serialUp = true
    await nextTick()
    expect(stats.history.links?.at(-1)).toMatchObject({ kind: 'tcode', open: true })
    await vi.advanceTimersByTimeAsync(60_000)
    device.serialUp = false
    await nextTick()
    const link = stats.history.links!.at(-1)!
    expect(link.open).toBeUndefined()
    expect(link.to - link.from).toBe(60_000)
  })
})
