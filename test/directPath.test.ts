import type { PluginContext } from '~/plugins/types'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { capPathSpeed, directDrive, DirectPath, PATH_SCRIPT_WINDOW_MS, pathPointsOf } from '~/lib/directPath'
import { readManifest } from '~/plugins/manifest'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

describe('direct path (API 12)', () => {
  it('reads funscript actions: sorted, 0–100 to 0–1, the unusable dropped', () => {
    expect(pathPointsOf([{ at: 500, pos: 100 }, { at: 0, pos: 0 }, { at: -5, pos: 50 }, { at: 200, pos: Number.NaN }, { at: 250, pos: 150 }]))
      .toEqual([{ at: 0, pos: 0 }, { at: 250, pos: 1 }, { at: 500, pos: 1 }])
    expect(pathPointsOf([])).toBeNull()
    expect(pathPointsOf('nope')).toBeNull()
  })

  it('moves from where it is, then holds', () => {
    const p = new DirectPath(0.2)
    expect(p.at(1000)).toBe(0.2)
    expect(p.move(1, 1000, 1000)).toBe(2000)
    expect(p.at(1500)).toBeCloseTo(0.6)
    expect(p.at(5000)).toBe(1)
    expect(p.busy(1999)).toBe(true)
    expect(p.busy(2000)).toBe(false)
    // A new move mid-way starts from where it is at that moment.
    p.move(0, 1000, 1500)
    p.move(0.5, 0, 1500)
    expect(p.at(1500)).toBe(0.5)
  })

  it('plays points once, leading in from where it is', () => {
    const p = new DirectPath(0.5)
    const end = p.play(pathPointsOf([{ at: 100, pos: 0 }, { at: 300, pos: 100 }])!, false, 0)
    expect(end).toBe(300)
    expect(p.at(50)).toBeCloseTo(0.25)
    expect(p.at(200)).toBeCloseTo(0.5)
    expect(p.at(1000)).toBe(1)
  })

  it('loops every last-point time, each round leading in from the last point', () => {
    const p = new DirectPath(1)
    const end = p.play(pathPointsOf([{ at: 0, pos: 0 }, { at: 500, pos: 100 }, { at: 1000, pos: 0 }])!, true, 0)
    expect(end).toBeNull()
    expect(p.at(250)).toBeCloseTo(0.5)
    expect(p.at(1250)).toBeCloseTo(0.5)
    expect(p.at(10_500)).toBeCloseTo(1)
    expect(p.busy(1e9)).toBe(true)
    // Stopping holds where it was.
    p.stop(10_250)
    expect(p.at(20_000)).toBeCloseTo(0.5)
    // Too short to loop: plays once.
    expect(p.play([{ at: 5, pos: 1 }], true, 0)).toBe(5)
  })
})

describe('a path as a script (the Handy buffers it)', () => {
  it('a one-off: the lead-in from where the stroke is, then the points, all of it', () => {
    const p = new DirectPath(0.5)
    p.play([{ at: 200, pos: 1 }, { at: 400, pos: 0 }], false, 1000)
    const s = p.script(1100)!
    expect(s.start).toBe(1000)
    expect(s.points).toEqual([{ at: 0, pos: 0.5 }, { at: 200, pos: 1 }, { at: 400, pos: 0 }])
    expect(s.until).toBe(Number.POSITIVE_INFINITY)
    // The same object while nothing changes; none once it has ended, or while resting.
    expect(p.script(1200)).toBe(s)
    expect(p.script(1500)).toBeNull()
    expect(new DirectPath(0.2).script(0)).toBeNull()
  })

  it('a first point at 0 replaces the lead-in, as the live path jumps there', () => {
    const p = new DirectPath(0.5)
    p.play([{ at: 0, pos: 0 }, { at: 300, pos: 1 }], false, 0)
    expect(p.script(10)!.points).toEqual([{ at: 0, pos: 0 }, { at: 300, pos: 1 }])
  })

  it('a loop comes unrolled ahead, each round on the path clock, and agrees with the live path', () => {
    const p = new DirectPath(0.5)
    p.play([{ at: 0, pos: 0 }, { at: 150, pos: 1 }, { at: 300, pos: 0 }], true, 0)
    const s = p.script(0)!
    expect(s.points.slice(0, 5)).toEqual([{ at: 0, pos: 0 }, { at: 150, pos: 1 }, { at: 300, pos: 0 }, { at: 450, pos: 1 }, { at: 600, pos: 0 }])
    expect(s.until).toBeGreaterThanOrEqual(PATH_SCRIPT_WINDOW_MS)
    // Every point is where the live path says the stroke is at that time.
    for (const pt of s.points.slice(0, 40))
      expect(p.at(pt.at)).toBeCloseTo(pt.pos, 6)
    // Near the end of what was unrolled, it unrolls further.
    const later = p.script(s.until - 30_000)!
    expect(later).not.toBe(s)
    expect(later.until).toBeGreaterThan(s.until)
  })

  it('a new play, a move or a stop is a new script', () => {
    const p = new DirectPath(0.5)
    p.play([{ at: 1000, pos: 1 }], false, 0)
    const a = p.script(10)!
    p.move(0, 500, 20)
    const b = p.script(30)!
    expect(b.id).not.toBe(a.id)
    expect(b.start).toBe(20)
    p.stop(40)
    expect(p.script(50)).toBeNull()
  })

  it('holds points to the speed ceiling: too quick plays shallower, never faster', () => {
    // 0.002 of the range per ms: 200 ms reach 0.4 at most.
    const capped = capPathSpeed([{ at: 0, pos: 0.5 }, { at: 200, pos: 1 }, { at: 400, pos: 0 }, { at: 2000, pos: 1 }], 0.002)
    expect(capped.map(p => +p.pos.toFixed(6))).toEqual([0.5, 0.9, 0.5, 1])
    expect(capped.map(p => p.at)).toEqual([0, 200, 400, 2000])
    // Slow enough: untouched.
    expect(capPathSpeed([{ at: 0, pos: 0 }, { at: 1000, pos: 1 }], 0.002)).toEqual([{ at: 0, pos: 0 }, { at: 1000, pos: 1 }])
  })
})

describe('motion.direct', () => {
  let stop: (() => void) | null = null
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => {
    stop?.()
    stop = null
    vi.useRealTimers()
  })

  async function contextWith(permissions: string[]) {
    const { usePluginStore } = await import('~/stores/pluginStore')
    const c = usePluginStore().contextFor(readManifest({ id: 'demo', name: 'Demo', version: '1.0.0', api: 12, permissions }))
    stop = c.stop
    return c.ctx as PluginContext
  }

  it('drives the Manual source in direct mode, resolves moves, and hands back', async () => {
    const none = await contextWith([])
    expect(() => none.motion.direct()).toThrow(/"device"/)
    const { useMotionStore } = await import('~/stores/motionStore')
    const motion = useMotionStore()
    motion.center = 0.3
    const ctx = await contextWith(['device'])
    const d = ctx.motion.direct()!
    expect(motion.source).toBe('manual')
    expect(motion.manualMode).toBe('direct')
    expect(motion.center).toBe(0.5)
    expect(directDrive.feed).not.toBeNull()
    expect(directDrive.script).not.toBeNull()

    vi.useFakeTimers()
    const first = d.move(1, 200)
    const second = d.play([{ at: 0, pos: 0 }, { at: 100, pos: 100 }])
    expect(await first).toBe('replaced')
    vi.advanceTimersByTime(150)
    expect(await second).toBe('done')
    expect(() => d.play([])).toThrow(TypeError)

    d.release()
    expect(d.active).toBe(false)
    expect(directDrive.feed).toBeNull()
    expect(directDrive.script).toBeNull()
    expect(motion.center).toBe(0.3)
    expect(motion.enabled).toBe(false)
    expect(await d.move(0.5)).toBe('released')
  })

  it('lets go on panic, and when another source is picked', async () => {
    const ctx = await contextWith(['device'])
    const { useSafetyStore } = await import('~/stores/safetyStore')
    const { useMotionStore } = await import('~/stores/motionStore')
    const d = ctx.motion.direct()!
    const loop = d.play([{ at: 0, pos: 0 }, { at: 500, pos: 100 }, { at: 1000, pos: 0 }], { loop: true })
    useSafetyStore().panicked = true
    expect(await loop).toBe('released')
    expect(d.active).toBe(false)
    expect(ctx.motion.direct()).toBeNull()
    useSafetyStore().panicked = false

    const again = ctx.motion.direct()!
    useMotionStore().source = 'session'
    await nextTick()
    expect(again.active).toBe(false)
    expect(useMotionStore().source).toBe('session')
  })
})
