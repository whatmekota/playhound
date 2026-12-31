import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectPath } from '~/lib/directPath'
import { decodeRequest, Writer } from '~/lib/handyProto'
import { KEYS } from '~/lib/persist'

/** useHandy on the local network, against a pretend Handy behind the desktop app's bridge. */
const h = vi.hoisted(() => ({
  up: (_: boolean) => {},
  message: (_: Uint8Array) => {},
  asked: [] as number[],
  open: (async () => ({})) as () => Promise<{ error?: string, moved?: boolean }>,
  closed: 0,
  refuse: false,
  back: false,
  picked: 0,
}))
vi.mock('~/lib/handyBle', async original => ({
  ...await original<object>(),
  bluetoothSupported: true,
  pickHandy: async () => {
    h.picked++
    throw new DOMException('cancelled', 'NotFoundError')
  },
}))
vi.mock('~/lib/browserApi', async original => ({
  ...await original<object>(),
  desktop: {
    handyLan: {
      addresses: async () => ['192.168.1.20'],
      open: () => h.open(),
      close: () => h.closed++,
      onUp(f: any) {
        h.up = f
        return () => {}
      },
      onMessage(f: any) {
        h.message = f
        return () => {}
      },
      send(bytes: Uint8Array) {
        const r = decodeRequest(bytes)!
        h.asked.push(r.field)
        if (r.field === 2011 && h.refuse) {
          queueMicrotask(() => h.message(new Writer().int(1, 3).message(4, new Writer().int(1, r.id).message(2, new Writer().int(1, 1000).text(2, 'no'))).bytes()))
          return
        }
        if (r.field === 2012)
          h.back = true
        const body = r.field === 2011
          ? new Writer().int(1, h.back ? 0 : 3).text(4, '/handy/x')
          : r.field === 712
            ? new Writer().int(1, 5000)
            : r.field === 718
              ? new Writer().int(1, 3).text(3, '4.4.0')
              : r.field === 860 ? new Writer().message(1, new Writer().int(3, 4000)) : new Writer()
        const answer = new Writer().int(1, 3).message(4, new Writer().int(1, r.id).message(r.field, body)).bytes()
        queueMicrotask(() => h.message(answer))
      },
    },
  },
}))

async function settle() {
  for (let i = 0; i < 10; i++)
    await new Promise(r => setTimeout(r, 0))
}

describe('the Handy over the local network', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem(KEYS.handyLink.key, 'lan')
    localStorage.setItem(KEYS.handyProtocol.key, 'hssp')
    localStorage.setItem(KEYS.handyLan.key, JSON.stringify({ path: '/handy/x', host: '192.168.1.20', port: 8845, deviceId: 'a', name: 'Handy 2', before: null }))
    Object.assign(h, { asked: [], closed: 0, refuse: false, back: false, picked: 0, open: async () => ({}) })
    vi.resetModules()
    setActivePinia(createPinia())
  })
  afterEach(() => vi.useRealTimers())

  it('connects when the Handy dials in, streams a script, and picks up again after a drop', async () => {
    const { useHandy } = await import('~/composables/useHandy')
    const handy = useHandy()
    // Whole script needs Handy's server: streamed instead.
    expect(handy.mode.value).toBe('hsp')
    const connecting = handy.connect()
    await settle()
    expect(handy.state.value).toBe('connecting')
    h.up(true)
    await connecting
    expect(handy.connected.value).toBe(true)
    expect(handy.info.value).toEqual({ model: 'Handy 2', firmware: '4.4.0' })

    const play = async () => {
      h.asked.length = 0
      const t0 = performance.now()
      const path = new DirectPath(0.5)
      path.play([{ at: 0, pos: 0 }, { at: 150, pos: 1 }, { at: 300, pos: 0 }], true, t0)
      for (let f = 0; f < 6; f++) {
        handy.followPath(path.script(t0 + f * 16), t0 + f * 16)
        await settle()
      }
      return h.asked
    }
    // Into HSP, a session, points, play.
    expect((await play()).slice(0, 4)).toEqual([701, 860, 861, 863])

    h.up(false)
    expect(handy.state.value).toBe('connecting')
    expect(handy.error.value).toContain('left the network')
    h.asked.length = 0
    h.up(true)
    await settle()
    expect(handy.connected.value).toBe(true)
    expect(handy.error.value).toBeNull()
    // Its session is set up anew by itself, then it plays on.
    expect(h.asked).toEqual(expect.arrayContaining([701, 860]))
    expect(await play()).toEqual(expect.arrayContaining([861, 863]))
    await handy.disconnect()
    expect(handy.state.value).toBe('idle')
    expect(h.closed).toBeGreaterThan(0)
  })

  it('goes back to Handy\'s server over the network, and over Bluetooth only when it refuses', async () => {
    const { useHandy } = await import('~/composables/useHandy')
    const handy = useHandy()
    const connect = async () => {
      const c = handy.connect()
      await settle()
      h.up(true)
      await c
      expect(handy.connected.value).toBe(true)
    }
    await connect()
    h.refuse = true
    expect(await handy.unpairLan()).toBe(false)
    expect(h.picked).toBe(1)
    expect(handy.lanPairing.value).not.toBeNull()
    expect(handy.connected.value).toBe(true)

    vi.resetModules()
    setActivePinia(createPinia())
    const fresh = (await import('~/composables/useHandy')).useHandy()
    h.refuse = false
    const c = fresh.connect()
    await settle()
    h.up(true)
    await c
    expect(await fresh.unpairLan()).toBe(true)
    expect(h.picked).toBe(1)
    expect(h.back).toBe(true)
    expect(fresh.lanPairing.value).toBeNull()
    expect(fresh.state.value).toBe('idle')
    expect(fresh.error.value).toBeNull()
  })

  it('gives up when none comes, and stops at once when told to', async () => {
    vi.useFakeTimers()
    const { useHandy } = await import('~/composables/useHandy')
    const handy = useHandy()
    const waiting = handy.connect()
    await vi.advanceTimersByTimeAsync(91_000)
    await waiting
    expect(handy.state.value).toBe('idle')
    expect(handy.error.value).toContain('did not come')

    const again = handy.connect()
    await vi.advanceTimersByTimeAsync(10)
    await handy.disconnect()
    await again
    expect(handy.state.value).toBe('idle')
  })

  it('says when this computer\'s address changed', async () => {
    h.open = async () => ({ error: 'x', moved: true })
    const { useHandy } = await import('~/composables/useHandy')
    const handy = useHandy()
    await handy.connect()
    expect(handy.error.value).toContain('Pair the Handy again')
    expect(handy.state.value).toBe('idle')
  })
})
