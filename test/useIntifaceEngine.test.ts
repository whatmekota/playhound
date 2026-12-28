import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

// Intiface without Intiface: a client that connects wherever it's pointed,
// so the test sees where that was.
const fake = vi.hoisted(() => ({ urls: [] as string[], scans: 0 }))

vi.mock('buttplug', async (importOriginal) => {
  const real = await importOriginal<typeof import('buttplug')>()
  class FakeClient {
    devices = new Map()
    addListener() {}
    async connect(connector: { url: string }) {
      fake.urls.push(connector.url)
    }

    async disconnect() {}
    async startScanning() {
      fake.scans++
    }

    async stopScanning() {}
  }
  class FakeConnector {
    constructor(readonly url: string) {}
  }
  return { ...real, ButtplugClient: FakeClient, ButtplugBrowserWebsocketClientConnector: FakeConnector }
})

vi.mock('~/composables/useToast', () => {
  const t = Object.assign(() => {}, { success: () => {}, warn: () => {}, error: () => {} })
  return { toast: t }
})

const STATUS = { supported: true, installed: true, installing: false, progress: null, version: '5.0.4', running: false, port: null, url: null, portTaken: false, allInterfaces: false, lan: [], error: null }

/** The local backend's /intiface, answering from `answers` by path; records what was asked. */
function backend(answers: Record<string, (body: any) => [number, object]>) {
  const asked: { path: string, body: any }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    asked.push({ path, body })
    const [status, out] = (answers[path] ?? (() => [404, { error: 'no' }]))(body)
    return new Response(JSON.stringify(out), { status })
  }))
  return asked
}

beforeEach(() => {
  vi.resetModules()
  setActivePinia(createPinia())
  localStorage.clear()
  fake.urls = []
  fake.scans = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the built-in Intiface Engine', () => {
  it('leaves whoever used an Intiface of their own before with it', async () => {
    const asked = backend({ '/intiface': () => [200, STATUS] })
    localStorage.setItem('ph:buttplug.url', 'ws://192.168.1.5:12345')
    const { useButtplug } = await import('~/composables/useButtplug')
    await useButtplug().connect('ws://192.168.1.5:12345')
    expect(fake.urls).toEqual(['ws://192.168.1.5:12345'])
    expect(asked.some(a => a.path === '/intiface/start')).toBe(false)
  })

  it('stops an engine that comes up after Stop', async () => {
    let up = () => {}
    const asked = backend({
      '/intiface': () => [200, STATUS],
      '/intiface/start': () => [200, { ...STATUS, running: true, port: 12345, url: 'ws://127.0.0.1:12345' }],
      '/intiface/stop': () => [200, STATUS],
    })
    const inner = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/intiface/start'))
        await new Promise<void>(resolve => (up = resolve))
      return inner(url, init)
    })
    const engine = await import('~/composables/useIntifaceEngine')
    const starting = engine.engineAddress()
    await vi.waitFor(() => expect(engine.engineStarting.value).toBe(true))
    await engine.stopEngine()
    up()
    await expect(starting).rejects.toThrow('Stopped')
    expect(asked.at(-1)!.path).toBe('/intiface/stop')
  })

  it('connects through the engine, started (downloaded first if missing) with what it should look for', async () => {
    const asked = backend({
      '/intiface': () => [200, { ...STATUS, installed: false, version: null }],
      '/intiface/start': () => [200, { ...STATUS, running: true, port: 12346, url: 'ws://127.0.0.1:12346', portTaken: true }],
    })
    localStorage.setItem('ph:buttplug.url', 'ws://192.168.1.5:12345')
    localStorage.setItem('ph:buttplug.engine', JSON.stringify({ mode: 'engine' }))
    const { useButtplug } = await import('~/composables/useButtplug')
    const bp = useButtplug()
    await bp.connect('ws://192.168.1.5:12345')

    expect(fake.urls).toEqual(['ws://127.0.0.1:12346'])
    expect(bp.connected.value).toBe(true)
    expect(bp.engineLink.value).toBe('ws://127.0.0.1:12346')
    // The address typed for Intiface Central stays as it was.
    expect(bp.serverUrl.value).toBe('ws://192.168.1.5:12345')
    expect(localStorage.getItem('ph:buttplug.url')).toBe('ws://192.168.1.5:12345')
    const start = asked.find(a => a.path === '/intiface/start')!
    expect(start.body).toEqual({ bluetooth: true, serial: true, dongle: true, lovenseConnect: false, gamepad: false, allInterfaces: false, install: true })
    await bp.disconnect()
  })

  it('goes to the address typed when Intiface Central is chosen, without asking the backend', async () => {
    const asked = backend({})
    localStorage.setItem('ph:buttplug.engine', JSON.stringify({ mode: 'central' }))
    const { useButtplug } = await import('~/composables/useButtplug')
    const bp = useButtplug()
    await bp.connect('ws://localhost:12345')
    expect(fake.urls).toEqual(['ws://localhost:12345'])
    expect(bp.engineLink.value).toBeNull()
    expect(asked).toEqual([])
    await bp.disconnect()
  })

  it('goes to the address typed where there is no backend to run the engine', async () => {
    const { useButtplug } = await import('~/composables/useButtplug')
    const bp = useButtplug()
    await bp.connect('ws://localhost:12345')
    expect(fake.urls).toEqual(['ws://localhost:12345'])
    await bp.disconnect()
  })

  it('says why when the engine would not start, and connects nowhere', async () => {
    backend({
      '/intiface': () => [200, STATUS],
      '/intiface/start': () => [502, { ...STATUS, error: 'Intiface Engine did not start: no Bluetooth', code: 'engine-start' }],
    })
    const { useButtplug } = await import('~/composables/useButtplug')
    const bp = useButtplug()
    await bp.connect('ws://localhost:12345')
    expect(fake.urls).toEqual([])
    expect(bp.connected.value).toBe(false)
    expect(bp.error.value).toBe('Intiface Engine did not start: no Bluetooth')
  })

  it('stops the engine on Disconnect, so other apps can have the toys', async () => {
    const asked = backend({
      '/intiface': () => [200, STATUS],
      '/intiface/start': () => [200, { ...STATUS, running: true, port: 12345, url: 'ws://127.0.0.1:12345' }],
      '/intiface/stop': () => [200, STATUS],
    })
    const { useDeviceConnect } = await import('~/composables/useDeviceConnect')
    const conn = useDeviceConnect()
    await conn.connectIntiface()
    expect(fake.scans).toBe(1)
    await conn.disconnectIntiface()
    expect(asked.map(a => a.path)).toContain('/intiface/stop')
  })
})

describe('the Intiface panel\'s engine section', () => {
  async function section() {
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any
    const { default: IntifaceEngineSection } = await import('~/components/device/IntifaceEngineSection.vue')
    const w = mount(IntifaceEngineSection, { attachTo: document.body, global: { directives: { tip: {} } } })
    await vi.waitFor(async () => {
      await nextTick()
      const { engineStatus } = await import('~/composables/useIntifaceEngine')
      expect(engineStatus.value).not.toBeUndefined()
    })
    await new Promise(r => setTimeout(r, 0))
    await nextTick()
    return w
  }

  it('shows nothing where the engine can\'t run', async () => {
    const w = await section()
    expect(w.find('[data-testid="intiface-engine"]').exists()).toBe(false)
    w.unmount()
  })

  it('offers Built in or Intiface Central, says the engine is fetched on first connect, and lists what it looks for', async () => {
    backend({ '/intiface': () => [200, { ...STATUS, installed: false, version: null }] })
    const w = await section()
    expect(w.find('[data-testid="intiface-mode"]').text()).toContain('Built in')
    expect(w.find('[data-testid="intiface-mode"]').text()).toContain('Intiface Central')
    expect(w.find('[data-testid="intiface-engine-line"]').text()).toContain('downloaded when you first connect')
    expect(w.find('[data-testid="intiface-engine-settings"]').text()).toContain('Bluetooth · USB · Lovense dongle')

    const { engineSettings, usesEngine } = await import('~/composables/useIntifaceEngine')
    expect(usesEngine.value).toBe(true)
    engineSettings.value = { ...engineSettings.value, mode: 'central' }
    await nextTick()
    expect(w.find('[data-testid="intiface-engine-line"]').exists()).toBe(false)
    w.unmount()
  })

  it('shows the download\'s progress', async () => {
    backend({ '/intiface': () => [200, { ...STATUS, installed: false, installing: true, progress: { received: 3 * 1048576, total: 7 * 1048576 } }] })
    const w = await section()
    expect(w.find('[data-testid="intiface-engine-line"]').text()).toBe('Downloading Intiface Engine · 3.0 of 7.0 MB')
    expect(w.find('[data-testid="intiface-download"]').exists()).toBe(true)
    w.unmount()
  })
})
