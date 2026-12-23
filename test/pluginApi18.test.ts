import type { PluginContext } from '~/plugins/types'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { PLUGIN_API, readManifest } from '~/plugins/manifest'
import { useAppearanceStore } from '~/stores/appearanceStore'
import { usePluginStore } from '~/stores/pluginStore'
import { useThemeStore } from '~/stores/themeStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

const stops: (() => void)[] = []
function plugin() {
  const c = usePluginStore().contextFor(readManifest({ id: 'demo', name: 'Demo', version: '1.0.0', api: 7 }))
  stops.push(c.stop)
  return c.ctx as PluginContext
}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})
afterEach(() => stops.splice(0).forEach(s => s()))

describe('plugin API 18', () => {
  it('tells a plugin which API the app speaks, whatever its manifest says', () => {
    expect(PLUGIN_API).toBe(18)
    expect(plugin().api).toBe(PLUGIN_API)
  })

  it('calls onThemeChange once for a new theme and once for a new accent colour', async () => {
    const ctx = plugin()
    const seen: string[] = []
    const off = ctx.ui.onThemeChange(t => seen.push(t))

    useThemeStore().current = 'light'
    await nextTick()
    expect(seen).toEqual(['light'])

    useAppearanceStore().set({ accent: '#22c55e' })
    expect(seen).toEqual(['light', 'light'])

    // Corners are not a colour: nothing to repaint for.
    useAppearanceStore().set({ radius: 'round' })
    expect(seen).toHaveLength(2)

    useAppearanceStore().set({ accent: null })
    expect(seen).toHaveLength(3)

    off()
    useAppearanceStore().set({ accent: '#f97316' })
    expect(seen).toHaveLength(3)
  })

  it('keeps each ui.style() call as a sheet of its own, and takes them all away on stop', () => {
    const ctx = plugin()
    ctx.ui.style('.demo-a { color: red }')
    ctx.ui.style('.demo-b { color: blue }')
    const sheets = () => [...document.head.querySelectorAll<HTMLStyleElement>('style[data-plugin="demo"]')]
    expect(sheets().map(s => s.textContent)).toEqual(['.demo-a { color: red }', '.demo-b { color: blue }'])
    stops.splice(0).forEach(s => s())
    expect(sheets()).toHaveLength(0)
  })
})
