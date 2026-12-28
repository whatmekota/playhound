import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Intiface without Intiface: a client whose connect fails while `refusing`
// is above zero, and that can be dropped as Intiface Central quitting would.
const fake = vi.hoisted(() => ({ refusing: 0, clients: [] as any[], scans: 0 }))

vi.mock('buttplug', async (importOriginal) => {
  const real = await importOriginal<typeof import('buttplug')>()
  class FakeClient {
    listeners = new Map<string, ((...a: unknown[]) => void)[]>()
    devices = new Map()
    constructor() {
      fake.clients.push(this)
    }

    addListener(ev: string, fn: (...a: unknown[]) => void) {
      this.listeners.set(ev, [...(this.listeners.get(ev) ?? []), fn])
    }

    emit(ev: string, ...a: unknown[]) {
      for (const fn of this.listeners.get(ev) ?? [])
        fn(...a)
    }

    async connect() {
      if (fake.refusing > 0) {
        fake.refusing--
        throw new Error('Could not connect')
      }
    }

    async disconnect() {}
    async startScanning() {
      fake.scans++
    }

    async stopScanning() {}
  }
  return { ...real, ButtplugClient: FakeClient, ButtplugBrowserWebsocketClientConnector: class {} }
})

const toasts = vi.hoisted(() => [] as string[])
vi.mock('~/composables/useToast', () => {
  const t = Object.assign((m: string) => toasts.push(m), {
    success: (m: string) => toasts.push(`ok:${m}`),
    warn: (m: string) => toasts.push(`warn:${m}`),
    error: (m: string) => toasts.push(`error:${m}`),
  })
  return { toast: t }
})

let bp: ReturnType<typeof import('~/composables/useButtplug')['useButtplug']>

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
  vi.resetModules()
  setActivePinia(createPinia())
  localStorage.clear()
  fake.refusing = 0
  fake.clients = []
  fake.scans = 0
  toasts.length = 0
  bp = (await import('~/composables/useButtplug')).useButtplug()
})
afterEach(async () => {
  await bp.disconnect()
  vi.useRealTimers()
})

describe('intiface at startup', () => {
  it('connects to the address used last when it answers', async () => {
    await bp.autoConnect('ws://localhost:12345')
    expect(bp.connected.value).toBe(true)
    expect(bp.reconnecting.value).toBe(false)
    expect(toasts).toEqual(['ok:Connected to Intiface'])
  })

  it('keeps trying quietly until Intiface Central is started', async () => {
    fake.refusing = 3
    await bp.autoConnect('ws://localhost:12345')
    expect(bp.connected.value).toBe(false)
    expect(bp.reconnecting.value).toBe(true)
    expect(bp.reconnectReason.value).toBe('startup')
    // Not "Lost Intiface": it was never there this time.
    expect(toasts).toEqual([])
    await vi.advanceTimersByTimeAsync(1250)
    await vi.advanceTimersByTimeAsync(2500)
    expect(bp.attempt.value).toBe(3)
    await vi.advanceTimersByTimeAsync(5000)
    expect(bp.connected.value).toBe(true)
    expect(bp.reconnecting.value).toBe(false)
    expect(toasts).toEqual(['ok:Connected to Intiface'])
    // No toys yet: it looks for them.
    expect(fake.scans).toBe(1)
  })

  it('retry now does not wait for the next attempt', async () => {
    fake.refusing = 1
    await bp.autoConnect('ws://localhost:12345')
    expect(bp.reconnecting.value).toBe(true)
    await bp.retryNow()
    expect(bp.connected.value).toBe(true)
    expect(bp.reconnecting.value).toBe(false)
  })

  it('stops for good when the user disconnects', async () => {
    fake.refusing = 100
    await bp.autoConnect('ws://localhost:12345')
    await bp.disconnect()
    const made = fake.clients.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fake.clients.length).toBe(made)
    expect(bp.reconnecting.value).toBe(false)
  })

  it('a drop once it is up is a lost link, said so, and retried', async () => {
    await bp.autoConnect('ws://localhost:12345')
    fake.refusing = 1
    fake.clients.at(-1).emit('disconnect')
    expect(bp.connected.value).toBe(false)
    expect(bp.reconnectReason.value).toBe('lost')
    expect(toasts.at(-1)).toBe('warn:Lost Intiface')
    await vi.advanceTimersByTimeAsync(1250)
    await vi.advanceTimersByTimeAsync(2500)
    expect(bp.connected.value).toBe(true)
    expect(toasts.at(-1)).toBe('ok:Back on Intiface')
  })
})
