import type { PluginContext } from '~/plugins/types'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { directDrive, DirectPath, pathPointsOf } from '~/lib/directPath'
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
