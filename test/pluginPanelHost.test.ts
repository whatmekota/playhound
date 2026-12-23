import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PluginPanelHost from '~/components/plugins/PluginPanelHost.vue'
import { usePluginStore } from '~/stores/pluginStore'
import { useUiStore } from '~/stores/uiStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

const mounted: { unmount: () => void }[] = []
beforeEach(() => {
  document.body.innerHTML = ''
  setActivePinia(createPinia())
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount())
  vi.restoreAllMocks()
})

function host(mountPanel: (el: HTMLElement) => void | (() => void)) {
  const w = mount(PluginPanelHost, { props: { panel: { title: 'Demo', mount: mountPanel }, pluginId: 'demo' }, attachTo: document.body })
  mounted.push(w)
  return w
}
const button = (w: ReturnType<typeof host>, text: string) => w.findAll('button').find(b => b.text() === text)!

describe('a plugin panel that fails to open', () => {
  it('says why, clears what was half built, and opens on Try again', async () => {
    let tries = 0
    const cleanup = vi.fn()
    const w = host((el) => {
      el.append(document.createElement('p'))
      if (++tries === 1)
        throw new Error('no session yet')
      return cleanup
    })
    await w.vm.$nextTick()
    expect(w.text()).toContain('no session yet')
    const box = w.find('.plugin-panel').element as HTMLElement
    expect(box.children.length).toBe(0)
    expect(box.style.display).toBe('none')

    await button(w, 'Try again').trigger('click')
    expect(tries).toBe(2)
    expect(w.text()).not.toContain('no session yet')
    expect(box.children.length).toBe(1)
    expect(box.style.display).toBe('')

    w.unmount()
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it('leads to the plugin\'s card in Settings', async () => {
    const w = host(() => {
      throw new Error('boom')
    })
    await w.vm.$nextTick()
    await button(w, 'Plugins in Settings').trigger('click')
    const ui = useUiStore()
    expect(ui.settingsOpen).toBe(true)
    expect(ui.settingsSection).toBe('plugins')
    expect(usePluginStore().focusSettings).toBe('demo')
  })
})
