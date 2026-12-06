import type { MotionControl, PluginContext } from '~/plugins/types'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { readManifest } from '~/plugins/manifest'
import { useDeviceStore } from '~/stores/deviceStore'
import { useMotionStore } from '~/stores/motionStore'
import { useSafetyStore } from '~/stores/safetyStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

const stops: (() => void)[] = []

async function plugin(pid = 'demo', permissions = ['device']): Promise<PluginContext> {
  const { usePluginStore } = await import('~/stores/pluginStore')
  const c = usePluginStore().contextFor(readManifest({ id: pid, name: `Plugin ${pid}`, version: '1.0.0', api: 13, permissions }))
  stops.push(c.stop)
  return c.ctx
}

function setup(channels = ['R0', 'R1', 'L1']) {
  const device = useDeviceStore()
  device.netUp = true
  for (const ch of channels)
    device.axisConfigs[ch].enabled = true
  return { device, motion: useMotionStore(), safety: useSafetyStore() }
}

const take = (ctx: PluginContext, opts?: unknown) => (ctx.motion.take as (o?: unknown) => MotionControl | null)(opts)!

describe('plugin axes', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => {
    stops.splice(0).forEach(s => s())
  })

  it('lists only the enabled channels, and none without a device', async () => {
    const { device } = setup()
    const ctx = await plugin()
    const c = take(ctx)
    expect(c.axes!.channels).toEqual(['R0', 'R1', 'L1'])
    expect(ctx.motion.readout().axes).toEqual(['R0', 'R1', 'L1'])
    device.netUp = false
    expect(c.axes!.channels).toEqual([])
    expect('axes' in ctx.motion.readout()).toBe(false)
  })

  it('leaves axes out of the readout when nothing is enabled', async () => {
    const { device } = setup([])
    device.axisConfigs.R0.enabled = false
    expect('axes' in (await plugin()).motion.readout()).toBe(false)
  })

  it('creates a held entry with a cleaned goal, owned by the plugin', async () => {
    const { motion } = setup()
    const a = take(await plugin()).axes!
    a.set('R0', { spm: 30, depth: 5, center: -2, shape: 'ease', phase: 1.25 })
    const h = motion.heldAxes.R0
    expect(h.owner).toBe('demo')
    expect(h.ownerName).toBe('Plugin demo')
    expect(h.run.goal).toMatchObject({ spm: 30, depth: 1, center: 0, shape: 'ease', phase: 0.25 })
    expect(h.run.mode).toBe('run')
  })

  it('ignores unknown channels and bad input without throwing or corrupting state', async () => {
    const { motion } = setup()
    const a = take(await plugin()).axes!
    expect(() => {
      a.set('X9', { spm: 10 })
      a.set('V0', { spm: 10 })
      a.set('R2', { spm: 10 }) // not enabled
      a.set(undefined as any, { spm: 10 })
      a.set(42 as any, {})
      a.set('R0', null as any)
      a.set('R0', 'x' as any)
      a.set('R0', { spm: Number.NaN, depth: -3, center: Infinity, shape: 'zig' as any, phase: Number.NaN })
      a.set('R1', { spm: 1e12, ratio: 99, depth: 1e9 })
      a.still('nope')
      a.still(undefined as any)
      a.release(7 as any)
    }).not.toThrow()
    expect(Object.keys(motion.heldAxes).sort()).toEqual(['R0', 'R1'])
    for (const h of Object.values(motion.heldAxes)) {
      for (const v of [h.run.goal.spm, h.run.goal.depth, h.run.goal.center, h.run.goal.phase, h.run.spm, h.run.depth, h.run.center])
        expect(Number.isFinite(v)).toBe(true)
      expect(h.run.goal.depth).toBeGreaterThanOrEqual(0)
      expect(h.run.goal.depth).toBeLessThanOrEqual(1)
    }
    expect(motion.heldAxes.R1.run.goal.ratio).toBeLessThanOrEqual(4)
  })

  it('still, stopAll and release are idempotent', async () => {
    const { motion } = setup()
    const a = take(await plugin()).axes!
    a.set('R0', { spm: 30, depth: 0.5 })
    a.set('R1', { spm: 30, depth: 0.5 })
    a.still('R0')
    a.still('R0')
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R1.run.mode).toBe('run')
    a.stopAll()
    a.stopAll()
    expect(motion.heldAxes.R1.run.mode).toBe('still')
    a.release('R0')
    a.release('R0')
    expect(motion.heldAxes.R0.releasing).toBe(true)
    expect(motion.heldAxes.R1.releasing).toBeUndefined()
    a.release()
    a.release()
    expect(motion.heldAxes.R1.releasing).toBe(true)
  })

  it('does nothing after release', async () => {
    const { motion } = setup()
    const c = take(await plugin())
    const a = c.axes!
    a.set('R0', { spm: 30, depth: 0.5 })
    a.release('R0')
    a.set('R0', { spm: 60 })
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    a.release()
    a.set('R1', { spm: 60 })
    expect(motion.heldAxes.R1).toBeUndefined()
    expect(a.channels).toEqual([])
    expect(() => a.stopAll()).not.toThrow()
  })

  it('refuses set while panicked, stills every held axis on its own, and resume restarts nothing', async () => {
    const { motion, safety } = setup()
    const other = await plugin('other')
    const a = take(await plugin()).axes!
    const b = take(other).axes!
    a.set('R0', { spm: 30, depth: 0.5 })
    b.set('R1', { spm: 30, depth: 0.5 })
    safety.panicked = true
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R1.run.mode).toBe('still')
    a.set('R0', { spm: 60 })
    a.set('L1', { spm: 60 })
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.L1).toBeUndefined()
    expect(() => {
      a.stopAll()
      a.release()
    }).not.toThrow()
    expect(take(await plugin('third'))).toBeNull()
    safety.panicked = false
    expect(motion.heldAxes.R1.run.mode).toBe('still')
  })

  it('a later set takes the channel, and the earlier plugin then does nothing there', async () => {
    const { motion } = setup()
    const a = take(await plugin('a')).axes!
    const b = take(await plugin('b')).axes!
    a.set('R0', { spm: 30, depth: 0.5 })
    b.set('R0', { spm: 60, depth: 0.2 })
    expect(motion.heldAxes.R0.owner).toBe('b')
    a.set('R0', { spm: 10 })
    a.still('R0')
    a.release('R0')
    expect(motion.heldAxes.R0.owner).toBe('b')
    expect(motion.heldAxes.R0.run.mode).toBe('run')
    expect(motion.heldAxes.R0.run.goal.spm).toBe(60)
    expect(motion.heldAxes.R0.releasing).toBeUndefined()
  })

  it('a plugin switched off releases its channels', async () => {
    const { motion } = setup()
    const ctx = await plugin('gone')
    const a = take(ctx).axes!
    a.set('R0', { spm: 30, depth: 0.5 })
    stops.splice(0).forEach(s => s())
    expect(motion.heldAxes.R0.run.mode).toBe('still')
    expect(motion.heldAxes.R0.releasing).toBe(true)
    a.set('R0', { spm: 30 })
    expect(motion.heldAxes.R0.run.mode).toBe('still')
  })

  it('shares held channels between a take() and a take({ stroke: false }) of one plugin', async () => {
    const { motion } = setup()
    const ctx = await plugin()
    const full = take(ctx)
    const only = take(ctx, { stroke: false })
    full.axes!.set('R0', { spm: 30, depth: 0.5 })
    only.axes!.still('R0')
    expect(motion.heldAxes.R0.run.mode).toBe('still')
  })

  it('releasing the stroke control keeps the axes; another source or a lost device ends them', async () => {
    const { motion, device } = setup()
    const ctx = await plugin()
    const c = take(ctx)
    c.axes!.set('R0', { spm: 30, depth: 0.5 })
    c.release()
    expect(c.active).toBe(false)
    c.axes!.set('R1', { spm: 30, depth: 0.5 })
    expect(motion.heldAxes.R1).toBeDefined()

    const d = take(ctx)
    d.axes!.set('R0', { spm: 30 })
    motion.source = 'script'
    await nextTick()
    expect(d.axes!.channels).toEqual([])
    expect(motion.heldAxes.R0.releasing).toBe(true)

    const e = take(await plugin('late'), { stroke: false })
    e.axes!.set('L1', { spm: 30 })
    device.netUp = false
    expect(e.active).toBe(false)
    expect(motion.heldAxes.L1.releasing).toBe(true)
  })

  it('take({ stroke: false }) leaves the generator, source and settings alone', async () => {
    const { motion } = setup()
    motion.source = 'script'
    motion.enabled = false
    motion.manualSpm = 33
    motion.manualDepth = 0.4
    motion.center = 0.6
    motion.shape = 'saw'
    const before = { source: motion.source, enabled: motion.enabled, spm: motion.manualSpm, depth: motion.manualDepth, center: motion.center, shape: motion.shape }
    const ctx = await plugin()
    const c = take(ctx, { stroke: false })
    expect(c.active).toBe(true)
    c.set({ spm: 99, depth: 1, center: 0, shape: 'sine' })
    c.hold()
    c.axes!.set('R0', { spm: 30, depth: 0.5 })
    const now = () => ({ source: motion.source, enabled: motion.enabled, spm: motion.manualSpm, depth: motion.manualDepth, center: motion.center, shape: motion.shape })
    expect(now()).toEqual(before)
    c.release()
    expect(now()).toEqual(before)
    expect(c.active).toBe(false)
  })

  it('take({ stroke: false }) does not release the stroke holder', async () => {
    const { motion } = setup()
    const holder = take(await plugin('holder'))
    expect(holder.active).toBe(true)
    const axesOnly = take(await plugin('axes'), { stroke: false })
    axesOnly.axes!.set('R0', { spm: 30 })
    axesOnly.release()
    expect(holder.active).toBe(true)
    expect(motion.source).toBe('manual')
    expect(motion.enabled).toBe(true)
  })

  it('plain take() behaves as before, with garbage options too', async () => {
    const { motion } = setup()
    motion.source = 'script'
    motion.enabled = false
    const ctx = await plugin()
    for (const opts of [undefined, null, 'x', 5, {}, { stroke: 'no' }]) {
      const c = take(ctx, opts)
      expect(motion.source).toBe('manual')
      expect(motion.enabled).toBe(true)
      c.release()
      expect(motion.source).toBe('script')
      expect(motion.enabled).toBe(false)
    }
  })

  it('a plugin that never touches axes leaves no held entries', async () => {
    const { motion } = setup()
    const c = take(await plugin())
    c.set({ spm: 20, depth: 0.5 })
    c.release()
    expect(motion.heldAxes).toEqual({})
  })
})
