import type { PluginContext } from '~/plugins/types'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import PluginFloatings from '~/components/plugins/PluginFloatings.vue'
import { floatingPluginOf, INSPECTOR_GROUPS, isFloatingId, pluginFloatingId } from '~/lib/views'
import { floatingDef } from '~/plugins/api15'
import { readManifest } from '~/plugins/manifest'
// Imported here, not inside a test: the first, slow import must not count against a test's timeout.
import { usePluginStore } from '~/stores/pluginStore'
import { useUiStore } from '~/stores/uiStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

const stops: (() => void)[] = []
const wrappers: { unmount: () => void }[] = []

function plugin(id = 'vrm', permissions: string[] = []): { ctx: PluginContext, stop: () => void } {
  const c = usePluginStore().contextFor(readManifest({ id, name: 'VRM viewer', version: '1.0.0', api: 15, permissions }))
  stops.push(c.stop)
  return c
}

function shell() {
  const w = mount(PluginFloatings, { attachTo: document.body, global: { directives: { tip: {} } } })
  wrappers.push(w)
  return w
}

/** A window definition that counts its mounts and cleanups. */
function counted() {
  const seen = { mounts: 0, cleanups: 0, el: null as HTMLElement | null }
  return {
    seen,
    def: {
      title: 'Avatar',
      size: { w: 320, h: 400 },
      mount(el: HTMLElement) {
        seen.mounts++
        seen.el = el
        el.textContent = 'hello from the plugin'
        return () => void seen.cleanups++
      },
    },
  }
}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})
afterEach(() => {
  for (const w of wrappers.splice(0))
    w.unmount()
  for (const s of stops.splice(0))
    s()
})

describe('floating window ids', () => {
  it('lists Kerfus next to the emulator', () => {
    const device = INSPECTOR_GROUPS.find(g => g.id === 'device')!.items.map(i => i.id)
    expect(device.indexOf('kerfus')).toBe(device.indexOf('emulator') + 1)
  })

  it('tells playhound\'s windows and plugins\' from anything else', () => {
    expect(isFloatingId('emulator')).toBe(true)
    expect(isFloatingId('kerfus')).toBe(true)
    expect(isFloatingId(pluginFloatingId('playmate'))).toBe(true)
    expect(floatingPluginOf('plugin:playmate')).toBe('playmate')
    for (const no of ['device', 'plugin:', 'plugin:Not An Id', 'nope', 42, null])
      expect(isFloatingId(no)).toBe(false)
  })

  it('brings back open windows after a reload, and nothing else', () => {
    localStorage.setItem('ph:ui.shell', JSON.stringify({ floating: ['emulator', 'kerfus', 'plugin:vrm', 'plugin:Bad Id', 'device', 'kerfus'] }))
    setActivePinia(createPinia())
    const ui = useUiStore()
    expect(ui.floating).toEqual(['emulator', 'kerfus', 'plugin:vrm'])
    ui.closeFloating('kerfus')
    ui.openFloating('emulator')
    expect(ui.floating).toEqual(['emulator', 'plugin:vrm'])
    // A plugin's window isn't in the registry, but activating its id still toggles it.
    ui.activate('plugin:vrm')
    expect(ui.isFloatingOpen('plugin:vrm')).toBe(false)
  })
})

describe('plugin API 15: ui.floating', () => {
  it('registers one window per plugin, with no permission, and doesn\'t open it', () => {
    const { ctx } = plugin()
    const store = usePluginStore()
    const a = counted()
    ctx.ui.floating(a.def)
    expect(store.floatings.map(p => p.manifest.id)).toEqual(['vrm'])
    expect(store.floatings[0].floating?.title).toBe('Avatar')
    expect(ctx.ui.floatingOpen()).toBe(false)
    // Again: it replaces the first.
    ctx.ui.floating({ ...a.def, title: 'Avatar 2' })
    expect(store.floatings).toHaveLength(1)
    expect(store.floatings[0].floating?.title).toBe('Avatar 2')
    expect(() => ctx.ui.floating({} as any)).toThrow(/mount/)
  })

  it('mounts when it opens and cleans up when it closes', async () => {
    const { ctx } = plugin()
    const ui = useUiStore()
    const a = counted()
    const changes: boolean[] = []
    ctx.ui.onFloatingChange(open => changes.push(open))
    // Opening before there is a window does nothing.
    ctx.ui.openFloating()
    expect(ui.isFloatingOpen('plugin:vrm')).toBe(false)
    ctx.ui.floating(a.def)
    const w = shell()

    ctx.ui.openFloating()
    await nextTick()
    expect(ctx.ui.floatingOpen()).toBe(true)
    expect(a.seen.mounts).toBe(1)
    expect(a.seen.el?.closest('[data-floating]')).not.toBeNull()
    expect(w.find('[role=dialog]').attributes('aria-label')).toBe('Avatar')
    expect(document.body.textContent).toContain('hello from the plugin')

    ctx.ui.closeFloating()
    await nextTick()
    expect(a.seen.cleanups).toBe(1)
    expect(ctx.ui.floatingOpen()).toBe(false)

    // The user opens it from its button (the shell's toggle), and closes it again.
    ui.toggleFloating('plugin:vrm')
    await nextTick()
    expect(a.seen.mounts).toBe(2)
    ui.toggleFloating('plugin:vrm')
    await nextTick()
    expect(a.seen.cleanups).toBe(2)
    expect(changes).toEqual([true, false, true, false])
  })

  it('goes away when the plugin is switched off', async () => {
    const { ctx, stop } = plugin()
    const store = usePluginStore()
    const ui = useUiStore()
    const a = counted()
    ctx.ui.floating(a.def)
    shell()
    ctx.ui.openFloating()
    await nextTick()
    expect(a.seen.mounts).toBe(1)

    stop()
    await nextTick()
    expect(a.seen.cleanups).toBe(1)
    expect(store.floatings).toHaveLength(0)
    expect(ui.isFloatingOpen('plugin:vrm')).toBe(false)
  })

  it('closes when the plugin takes its window away', async () => {
    const { ctx } = plugin()
    const ui = useUiStore()
    const a = counted()
    const remove = ctx.ui.floating(a.def)
    shell()
    ctx.ui.openFloating()
    await nextTick()
    remove()
    await nextTick()
    expect(a.seen.cleanups).toBe(1)
    expect(ui.isFloatingOpen('plugin:vrm')).toBe(false)
    expect(usePluginStore().floatings).toHaveLength(0)
  })

  it('forgets, at startup, the window of a plugin that is off or gone', async () => {
    // Nothing goes online: the store's daily update check finds no network.
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline in tests')
    })
    localStorage.setItem('ph:ui.shell', JSON.stringify({ floating: ['plugin:gone', 'kerfus'] }))
    setActivePinia(createPinia())
    await usePluginStore().start()
    expect(useUiStore().floating).toEqual(['kerfus'])
    vi.unstubAllGlobals()
  })

  it('open before its plugin registers it (left open at the last reload), shows once it does', async () => {
    const { ctx } = plugin()
    const a = counted()
    useUiStore().openFloating('plugin:vrm')
    shell()
    await nextTick()
    expect(a.seen.mounts).toBe(0)
    ctx.ui.floating(a.def)
    await nextTick()
    expect(a.seen.mounts).toBe(1)
    expect(ctx.ui.floatingOpen()).toBe(true)
  })
})

describe('plugin API 15: what is kept of a floating window', () => {
  const mount = () => {}

  it('keeps the title, icon, size and aspect, cleaned', () => {
    expect(floatingDef({ mount, title: '  Avatar ', icon: '<svg/>', size: { w: 320.4, h: 9999 }, aspect: 9 / 16 }))
      .toEqual({ mount, title: 'Avatar', icon: '<svg/>', size: { w: 320, h: 1600 }, aspect: 9 / 16 })
  })

  it('drops what makes no sense rather than throwing', () => {
    expect(floatingDef({ mount, title: '   ', size: { w: Number.NaN, h: 100 }, aspect: -1 })).toEqual({ mount })
    expect(floatingDef({ mount, aspect: 50 }).aspect).toBe(5)
  })
})
