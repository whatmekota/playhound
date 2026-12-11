import type { PluginContext } from '~/plugins/types'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { heartReading } from '~/composables/useHeartRate'
import { axisOutput, axisPosition, useTCode } from '~/composables/useTCode'
import { readManifest } from '~/plugins/manifest'
import { useDeviceStore } from '~/stores/deviceStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

describe('plugin api 6', () => {
  let stop: (() => void) | null = null
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => {
    stop?.()
    stop = null
  })

  async function contextWith(permissions: string[]) {
    const { usePluginStore } = await import('~/stores/pluginStore')
    const store = usePluginStore()
    const c = store.contextFor(readManifest({ id: 'demo', name: 'Demo', version: '1.0.0', api: 6, permissions }))
    stop = c.stop
    return { ctx: c.ctx as PluginContext, info: () => store.plugins.find(p => p.manifest.id === 'demo')! }
  }

  it('shows a status until cleared or switched off', async () => {
    const { ctx, info } = await contextWith([])
    ctx.ui.status({ text: 'Connected', tone: 'ok', detail: 'Stash at 192.168.1.5' })
    expect(info().note).toEqual({ text: 'Connected', tone: 'ok', detail: 'Stash at 192.168.1.5' })
    ctx.ui.status({ text: 'Odd', tone: 'purple' as any })
    expect(info().note?.tone).toBe('neutral')
    ctx.ui.status(null)
    expect(info().note).toBeNull()
    ctx.ui.status({ text: 'Syncing', tone: 'busy' })
    stop!()
    expect(info().note).toBeNull()
  })

  it('reads every axis, with player or device: as meant, and (7) as the device gets it', async () => {
    // An inverted axis: the motion says 0.25, the device is told 0.75.
    axisPosition.R2 = 0.25
    axisOutput.R2 = 0.75
    const none = (await contextWith([])).ctx
    expect(() => none.motion.axes()).toThrow(/"player" or the "device"/)
    expect(() => none.motion.onAxis(() => {})).toThrow(/"player" or the "device"/)
    const ctx = (await contextWith(['player'])).ctx
    expect(ctx.motion.axes().R2).toBe(0.25)
    expect(ctx.motion.output().R2).toBe(0.75)
    const seen: [string, number, number][] = []
    const off = ctx.motion.onAxis((axis, pos, inMs) => seen.push([axis, pos, inMs]))
    useTCode().sendPosition('L0', 0.3, 50)
    off()
    useTCode().sendPosition('L0', 0.6, 50)
    expect(seen).toEqual([['L0', 0.3, 50]])
    expect(ctx.motion.axes().L0).toBe(0.6)
  })

  it('reads the user\'s rest position on every axis switched on (API 14)', async () => {
    const none = (await contextWith([])).ctx
    expect(() => none.motion.rest()).toThrow(/"player" or the "device"/)
    const device = useDeviceStore()
    device.axisConfigs.L0.defaultPos = 0.1
    device.axisConfigs.R0.enabled = true
    device.axisConfigs.R0.defaultPos = 0.7
    const { ctx } = await contextWith(['device'])
    expect(ctx.motion.rest()).toEqual({ L0: 0.1, R0: 0.7 })
    // A copy: changing it changes nothing.
    ctx.motion.rest().L0 = 0.9
    expect(device.axisConfigs.L0.defaultPos).toBe(0.1)
  })

  it('supplies heart rate, and stops when switched off', async () => {
    const none = (await contextWith([])).ctx
    expect(() => none.heart.reading()).toThrow(/"heart"/)
    const { ctx } = await contextWith(['heart'])
    const seen: number[] = []
    ctx.heart.onReading(r => seen.push(r.bpm))
    const src = ctx.heart.provide('Watch')
    expect(src.push(10)).toBe(false)
    for (let i = 0; i < 5; i++)
      expect(src.push(72)).toBe(true)
    expect(ctx.heart.reading()?.source).toBe('Watch')
    expect(seen.length).toBeGreaterThan(0)
    stop!()
    stop = null
    expect(heartReading()).toBeNull()
    expect(src.push(72)).toBe(false)
  })
})
