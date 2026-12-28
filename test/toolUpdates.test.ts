import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const tool = (id: string, extra: object) => ({ id, label: id, what: `What ${id} does`, supported: true, installed: true, own: true, version: '1.0.0', latest: '1.0.0', url: `https://github.com/${id}`, checkedAt: Date.now(), update: false, installing: false, progress: null, error: null, ...extra })

let state: any
const asked: { url: string, method: string }[] = []

beforeEach(() => {
  vi.resetModules()
  setActivePinia(createPinia())
  asked.length = 0
  state = {
    checkedAt: Date.now(),
    checking: false,
    tools: [
      tool('singbox', { label: 'sing-box', version: '1.12.3', latest: '1.13.0', update: true }),
      tool('xray', { label: 'Xray-core', version: '25.10.15', latest: '25.10.15' }),
      tool('intiface', { label: 'Intiface Engine', installed: false, version: null, latest: '5.0.4' }),
      tool('ytdlp', { label: 'yt-dlp', version: '2026.1.1', latest: '2026.2.1', update: true }),
    ],
  }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    asked.push({ url: String(url), method: init.method ?? 'GET' })
    const m = /\/updates\/(\w+)\/install$/.exec(String(url))
    if (m) {
      const t = state.tools.find((x: any) => x.id === m[1])
      Object.assign(t, { installed: true, version: t.latest, update: false })
    }
    return new Response(JSON.stringify(state))
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('updates of the programs playhound keeps', () => {
  it('lists each with its version and the newest, updates one, and counts what the icon beside Settings shows', async () => {
    const u = await import('~/composables/useToolUpdates')
    const ToolUpdates = (await import('~/components/shell/ToolUpdates.vue')).default
    const w = mount(ToolUpdates, { global: { directives: { tip: {} } } })
    await flushPromises()
    expect(w.find('[data-testid="tool-singbox"]').text()).toContain('sing-box 1.12.3 → 1.13.0')
    expect(w.find('[data-testid="tool-singbox-line"]').text()).toBe('1.13.0 is out')
    expect(w.find('[data-testid="tool-xray-line"]').text()).toBe('Up to date')
    expect(w.find('[data-testid="tool-intiface-line"]').text()).toContain('Not installed')
    expect(w.find('[data-testid="tool-intiface-install"]').text()).toBe('Install')
    expect(w.find('[data-testid="tool-update-all"]').text()).toBe('Update all (2)')
    expect(u.useUpdateCount().value).toBe(2)

    await w.find('[data-testid="tool-singbox-install"]').trigger('click')
    await flushPromises()
    expect(asked.some(a => a.method === 'POST' && a.url.endsWith('/updates/singbox/install'))).toBe(true)
    expect(w.find('[data-testid="tool-singbox-line"]').text()).toBe('Up to date')
    expect(u.useUpdateCount().value).toBe(1)
    w.unmount()
  })
})
