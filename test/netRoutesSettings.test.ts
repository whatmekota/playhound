import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import NetRoutesSettings from '~/components/shell/NetRoutesSettings.vue'
import { netRoutes, netRoutesState, newProfileId } from '~/composables/useNetRoutes'

// Settings → Network, the ways out: what it shows of the proxy's state, and
// what it changes in the setting.

const STATE = {
  chain: true,
  direct: true,
  dns: 'fallback',
  routes: [
    { id: 'direct', label: 'Direct', protocol: 'direct', protocolLabel: 'Direct', address: null, enabled: true, available: true, why: null, test: { ok: true, testedAt: Date.now() - 120_000, latencyMs: 40, speedBps: 5_242_880, providers: {} }, bestFor: ['forum'], last: {} },
    { id: 'proxy1', label: 'Proxy 1', protocol: 'vless', protocolLabel: 'VLESS', address: null, enabled: true, available: true, why: null, test: { ok: true, testedAt: Date.now() - 60_000, latencyMs: 120, speedBps: 900_000, providers: {} }, bestFor: ['mega'], last: {} },
  ],
  providers: [
    { id: 'forum', label: 'EroScripts', route: 'direct', routeLabel: 'Direct', chosenAt: Date.now() - 30_000, next: null, latencyMs: 40, speedBps: 5_242_880 },
    { id: 'mega', label: 'MEGA', route: 'proxy1', routeLabel: 'Proxy 1 · VLESS', chosenAt: Date.now() - 30_000, next: null, latencyMs: 120, speedBps: 900_000 },
    { id: 'gofile', label: 'Gofile', route: null, routeLabel: null, chosenAt: null, next: 'direct' },
  ],
  singbox: { supported: true, needed: true, status: { installed: true, version: '1.12.0', running: true }, error: null },
  testing: false,
  lastTestAt: Date.now() - 60_000,
}

let posts: { path: string, body: any }[]

beforeEach(() => {
  // UiSegmented measures its options.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any
  posts = []
  netRoutes.value = { direct: true, dns: 'fallback', profiles: [{ id: 'proxy1', name: 'Proxy 1', enabled: true, kind: 'singbox', protocol: 'vless', outbound: { type: 'vless' } }] }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname
    if (init.method === 'POST')
      posts.push({ path, body: JSON.parse(String(init.body)) })
    if (path === '/routes/parse')
      return new Response(JSON.stringify({ profiles: [{ name: 'Office', kind: 'http', protocol: 'http', url: 'http://10.0.0.2:3128' }], errors: [] }))
    return new Response(JSON.stringify(STATE))
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  netRoutesState.value = null
})

describe('the ways-out settings', () => {
  it('shows each site\'s way, and each way\'s speed', async () => {
    const w = mount(NetRoutesSettings)
    await flushPromises()
    const providers = w.get('[data-testid="routes-providers"]').text()
    expect(providers).toContain('MEGA')
    expect(providers).toContain('Proxy 1 · VLESS')
    expect(providers).toContain('Direct first, not used yet')
    const table = w.get('[data-testid="routes-speed-table"]').text()
    expect(table).toContain('5.0 MB/s')
    expect(table).toContain('879 KB/s')
    expect(table).toContain('120 ms')
    expect(table).toContain('MEGA')
    w.unmount()
  })

  it('adds what was pasted as profiles, in the next free slot', async () => {
    const w = mount(NetRoutesSettings)
    await flushPromises()
    await w.get('[data-testid="routes-paste"]').setValue('http://10.0.0.2:3128')
    const add = w.findAll('button').find(b => b.text().includes('Add profiles'))!
    await add.trigger('click')
    await flushPromises()
    expect(posts.find(p => p.path === '/routes/parse')?.body).toEqual({ text: 'http://10.0.0.2:3128' })
    expect(netRoutes.value.profiles.map(p => [p.id, p.name, p.kind])).toEqual([['proxy1', 'Proxy 1', 'singbox'], ['proxy2', 'Office', 'http']])
    w.unmount()
  })

  it('switches a profile off, and Direct', async () => {
    const w = mount(NetRoutesSettings)
    await flushPromises()
    const row = w.get('[data-testid="route-proxy1"]')
    await row.findAll('button[role="switch"], [role="switch"]').at(-1)!.trigger('click')
    await nextTick()
    expect(netRoutes.value.profiles[0].enabled).toBe(false)
    await w.get('[data-testid="route-direct"]').get('[role="switch"]').trigger('click')
    expect(netRoutes.value.direct).toBe(false)
    w.unmount()
  })

  it('gives new profiles the free slot ids first', () => {
    expect(newProfileId([])).toBe('proxy1')
    expect(newProfileId(['proxy1', 'proxy3'])).toBe('proxy2')
    expect(newProfileId(['proxy1', 'proxy2', 'proxy3'])).toMatch(/^p-[a-z0-9]+$/)
  })
})
