import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { KEYS } from '~/lib/persist'

/** Pairing over a Bluetooth link that fails now and then. */
const h = vi.hoisted(() => ({ fails: [] as Error[], opened: 0, picked: 0, unpair: async (): Promise<boolean> => true }))
vi.mock('~/lib/handyBle', async original => ({
  ...await original<object>(),
  bluetoothSupported: true,
  pickHandy: async () => {
    h.picked++
    return { id: 'new', name: 'OHD_hw4_A' }
  },
  openHandyBle: async () => {
    h.opened++
    const e = h.fails.shift()
    if (e)
      throw e
    return { close: () => {} }
  },
}))
vi.mock('~/lib/handyLan', async original => ({ ...await original<object>(), unpairHandyLan: () => h.unpair() }))

describe('pairing over a shaky Bluetooth link', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem(KEYS.handyLan.key, JSON.stringify({ path: '/handy/x', host: '192.168.1.20', port: 8845, deviceId: 'a', name: 'Handy 2', before: null }))
    Object.assign(h, { fails: [], opened: 0, picked: 0, unpair: async () => true })
    vi.resetModules()
    setActivePinia(createPinia())
  })

  it('tries again by itself, asks which Handy only once, and is no longer paired after', async () => {
    const { useHandy } = await import('~/composables/useHandy')
    const { HandyLinkLost: Lost } = await import('~/lib/handyRpc')
    const handy = useHandy()
    h.fails = [new DOMException('x', 'NetworkError'), new Lost('gone')]
    expect(await handy.unpairLan()).toBe(true)
    expect([h.picked, h.opened]).toEqual([1, 3])
    expect(handy.lanPairing.value).toBeNull()
    expect(handy.error.value).toBeNull()
  })

  it('gives up after three, and at once on an answer that will not change', async () => {
    const { useHandy } = await import('~/composables/useHandy')
    const { HandyLinkError: LinkError } = await import('~/lib/handyRpc')
    const handy = useHandy()
    h.fails = Array.from({ length: 5 }, () => new DOMException('x', 'NetworkError'))
    expect(await handy.unpairLan()).toBe(false)
    expect(h.opened).toBe(3)
    expect(handy.error.value).toContain('Could not reach the Handy')
    expect(handy.pairing.value).toBe(false)
    expect(handy.lanPairing.value).not.toBeNull()

    Object.assign(h, { fails: [], opened: 0, unpair: () => Promise.reject(new LinkError('No')) })
    expect(await handy.unpairLan()).toBe(false)
    expect(h.opened).toBe(1)
  })
})
