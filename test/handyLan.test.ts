import type { Buffer } from 'node:buffer'
// @vitest-environment node
import type { HandyServerSettings } from '../src/lib/handyProto'
import type { HandyDirectLink } from '../src/lib/handyRpc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { serveHandyLan } from '../desktop/handylan.mjs'
import { nearestAddress, newLanPath, openHandyLan, pairHandyLan, unpairHandyLan } from '../src/lib/handyLan'
import { decodeMessage, decodeRequest, encodeRequest, protoRead, Writer } from '../src/lib/handyProto'
import { createHandyRpc, HandyLinkError, HandyLinkLost } from '../src/lib/handyRpc'

const { readFields, sub, u } = protoRead
const text = (fs: any, n: number) => new TextDecoder().decode(sub(fs, n))
const reply = (id: number, field: number, body = new Writer()) => new Writer().int(1, 3).message(4, new Writer().int(1, id).message(field, body)).bytes()
const failure = (id: number, code: number) => new Writer().int(1, 3).message(4, new Writer().int(1, id).message(2, new Writer().int(1, code).text(2, 'no'))).bytes()

const closers: (() => void)[] = []
afterEach(() => closers.splice(0).forEach(f => f()))

const PATH = `/handy/${'ab'.repeat(12)}`
async function serve(o: { heartbeatMs?: number } = {}) {
  const seen = { up: [] as boolean[], messages: [] as Uint8Array[] }
  const s: any = await serveHandyLan({ host: '127.0.0.1', port: 0, path: PATH, onOpen: () => seen.up.push(true), onClose: () => seen.up.push(false), onMessage: d => seen.messages.push(d), ...o })
  closers.push(() => s.close())
  return { s, seen }
}
function dial(port: number, path: string, options = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, options)
  closers.push(() => ws.terminate())
  return new Promise<WebSocket | null>((resolve) => {
    ws.once('open', () => resolve(ws))
    ws.once('error', () => resolve(null))
  })
}

describe('listening for the Handy (desktop/handylan.mjs)', () => {
  it('lets in only the one with the token, and passes frames both ways', async () => {
    const { s, seen } = await serve()
    expect(await dial(s.port, '/handy')).toBeNull()
    expect(await dial(s.port, `/handy/${'cd'.repeat(12)}`)).toBeNull()
    expect(s.send(new Uint8Array([1]))).toBe(false)
    const ws = (await dial(s.port, `${PATH}?m=aabbccddeeff`))!
    const got = new Promise<Buffer>(resolve => ws.once('message', d => resolve(d as Buffer)))
    ws.send(new Uint8Array([1, 2, 3]))
    await vi.waitFor(() => expect(seen.messages.map(m => [...m])).toEqual([[1, 2, 3]]))
    s.send(new Uint8Array([9, 8]))
    expect([...await got]).toEqual([9, 8])
  })

  it('takes a Handy that dials in again over the link it had', async () => {
    const { s, seen } = await serve()
    await dial(s.port, PATH)
    const again = (await dial(s.port, PATH))!
    await vi.waitFor(() => expect(seen.up).toEqual([true, false, true]))
    again.close()
    await vi.waitFor(() => expect(seen.up).toEqual([true, false, true, false]))
  })

  it('notices one that went without a word', async () => {
    const { s, seen } = await serve({ heartbeatMs: 30 })
    await dial(s.port, PATH, { autoPong: false })
    await vi.waitFor(() => expect(seen.up).toEqual([true, false]))
  })

  it('says when this computer no longer has the address, or the port is taken', async () => {
    const on = { path: PATH, onOpen() {}, onClose() {}, onMessage() {} }
    expect(await serveHandyLan({ ...on, host: '192.0.2.1', port: 0 })).toMatchObject({ moved: true })
    const { s } = await serve()
    expect((await serveHandyLan({ ...on, host: '127.0.0.1', port: s.port }) as any).error).toContain('taken')
    expect(await serveHandyLan({ ...on, host: '0.0.0.0', port: 0 })).toHaveProperty('error')
  })
})

describe('the link over it', () => {
  it('answers the Handy\'s clock question, matches answers, and starts anew after a drop', async () => {
    let up: (v: boolean) => void = () => {}
    let message: (b: Uint8Array) => void = () => {}
    const sent: Uint8Array[] = []
    const hold = (keep: (f: any) => void) => (f: any) => {
      keep(f)
      return () => {}
    }
    const bridge = { addresses: async () => [], open: async () => ({}), send: (b: Uint8Array) => sent.push(b), close: vi.fn(), onUp: hold(f => (up = f)), onMessage: hold(f => (message = f)) }
    const links: HandyDirectLink[] = []
    const onDrop = vi.fn()
    const lan = openHandyLan(bridge, { host: '10.0.0.2', port: 1, path: PATH }, { onLink: l => links.push(l), onNotification: () => {}, onDrop })
    await lan.ready
    up(true)
    // Several requests at once (REQUESTS), one of them for the time.
    const ask = (id: number, field: number) => new Writer().int(2, id).message(field, new Writer())
    message(new Writer().int(1, 2).message(3, new Writer().message(1, ask(7, 300)).message(1, ask(8, 301))).bytes())
    expect(sent).toHaveLength(1)
    const res = readFields(sub(readFields(sent[0]), 4)!)
    expect(u(res, 1)).toBe(7)
    const time = readFields(sub(res, 300)!)[0].v as bigint
    expect(Math.abs(Number(time) - Date.now())).toBeLessThan(2000)

    const info = links[0].request({ kind: 'publicInfoGet' })
    message(reply(decodeRequest(sent[1])!.id, 718, new Writer().int(1, 4).text(3, '4.4.1')))
    expect((await info).info).toEqual({ model: 4, firmware: '4.4.1' })

    const lost = links[0].request({ kind: 'hspStop' }).catch(e => e)
    up(false)
    expect(await lost).toBeInstanceOf(HandyLinkError)
    expect(onDrop).toHaveBeenCalledTimes(1)
    await expect(links[0].send({ kind: 'hdspStop' })).rejects.toThrow('left the network')
    up(true)
    expect(links).toHaveLength(2)
    lan.close()
    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(bridge.close).toHaveBeenCalled()
  })
})

const CLOUD: HandyServerSettings = { environment: 0, host: 'old.example', port: 443, path: '/x', query: 'q', certificate: 2 }

/** A Handy on Bluetooth that keeps its server settings. */
function handy(o: { ip?: string, old?: boolean, server?: HandyServerSettings, loseAnswer?: boolean } = {}) {
  const dev = { server: o.server ?? { ...CLOUD }, log: [] as string[] }
  const rpc = createHandyRpc(async (bytes) => {
    const r = decodeRequest(bytes)!
    const f = r.fields
    const answer = () => {
      if (r.field === 620)
        return reply(r.id, 620, new Writer().message(1, new Writer().text(6, o.ip ?? '0.0.0.0')).int(2, o.ip ? 1 : 0))
      if (r.field === 717)
        return reply(r.id, 717, new Writer().int(1, 3))
      if (r.field === 707) {
        dev.log.push(`restart ${u(f, 3)}`)
        return failure(r.id, 5)
      }
      if (o.old)
        return failure(r.id, 1000)
      if (r.field === 2012) {
        dev.log.push('set')
        expect([7, 8, 9, 10, 11, 12].every(n => u(f, n) === 1)).toBe(true)
        dev.server = { environment: u(f, 1), host: text(f, 2), port: u(f, 3), path: text(f, 4), query: text(f, 5), certificate: u(f, 6) }
        return o.loseAnswer ? failure(r.id, 5) : reply(r.id, 2012)
      }
      const s = dev.server
      return reply(r.id, 2011, new Writer().int(1, s.environment).text(2, s.host).int(3, s.port).text(4, s.path).text(5, s.query).int(6, s.certificate))
    }
    const a = answer()
    queueMicrotask(() => rpc.receive(a))
  }, () => {})
  return { dev, link: { request: rpc.request, send: rpc.send, close: () => {} } as HandyDirectLink }
}

describe('pairing', () => {
  const at = (extra = {}) => ({ addresses: ['10.8.0.2', '192.168.1.20'], deviceId: 'ble1', name: 'Handy 2', previous: null, save: () => {}, ...extra })

  it('points it at this computer\'s address on its network, with the way back saved first, and undoes it', async () => {
    const { dev, link } = handy({ ip: '192.168.1.77' })
    const p = await pairHandyLan(link, at({ save: () => dev.log.push('saved') }))
    expect(dev.log).toEqual(['saved', 'set'])
    expect(dev.server).toEqual({ environment: 3, host: '192.168.1.20', port: 8845, path: p.path, query: '', certificate: 1 })
    expect(p.path).toMatch(/^\/handy\/[a-f0-9]{24}$/)
    expect(p.before).toEqual(CLOUD)

    // Paired again after the address changed: the same path, and still the first way back.
    const again = await pairHandyLan(link, at({ previous: p, addresses: ['192.168.1.33'] }))
    expect(again).toMatchObject({ path: p.path, host: '192.168.1.33', before: CLOUD })
    dev.log.length = 0
    // Under a new Bluetooth id: known by the path it was given. The restart keeps WiFi and Bluetooth on.
    expect(await unpairHandyLan(link, 'ble2', again)).toBe(true)
    expect(dev.server).toEqual(CLOUD)
    expect(dev.log).toEqual(['set', 'restart 3'])
    // Once more, already back: still over.
    expect(await unpairHandyLan(link, 'ble3', again)).toBe(true)
  })

  it('over the network, a yes counts even when the Handy leaves right after; a no does not', async () => {
    const p = { path: PATH, host: '192.168.1.20', port: 8845, deviceId: 'ble1', name: 'Handy 2', before: CLOUD }
    const now: HandyServerSettings = { ...CLOUD, environment: 3, path: PATH }
    const answers = (set: () => Promise<any>): HandyDirectLink => {
      let left = false
      return {
        request: async (r) => {
          if (left)
            throw new HandyLinkLost('gone')
          if (r.kind === 'serverGet')
            return { server: now } as any
          left = true
          return set()
        },
        send: async () => {},
        close: () => {},
      }
    }
    expect(await unpairHandyLan(answers(async () => ({})), 'ble1', p, true)).toBe(true)
    await expect(unpairHandyLan(answers(async () => ({})), 'ble1', p)).rejects.toThrow('gone')
    await expect(unpairHandyLan(answers(() => Promise.reject(new HandyLinkError('no', 5))), 'ble1', p, true)).rejects.toThrow('no')
  })

  it('with no way back kept, sends it to Handy\'s own server', async () => {
    const { dev, link } = handy({ server: { ...CLOUD, environment: 3, host: '192.168.1.9' } })
    // Another Handy than the paired one: that pairing stays, and its way back is not written here.
    const other = { path: PATH, host: '192.168.1.20', port: 8845, deviceId: 'ble1', name: 'Handy 2', before: CLOUD }
    expect(await unpairHandyLan(link, 'ble9', other)).toBe(false)
    expect(dev.server).toMatchObject({ environment: 0, host: '192.168.1.9' })
    await unpairHandyLan(link, 'ble9', null)
    expect(dev.server.environment).toBe(0)
  })

  it('counts a write whose answer got lost but that took effect', async () => {
    const { dev, link } = handy({ ip: '192.168.1.77', loseAnswer: true })
    await pairHandyLan(link, at())
    expect(dev.server.environment).toBe(3)
  })

  it('changes nothing on a Handy off WiFi or with older firmware, and says which', async () => {
    const off = handy()
    await expect(pairHandyLan(off.link, at())).rejects.toThrow('not on WiFi')
    const old = handy({ ip: '192.168.1.77', old: true })
    await expect(pairHandyLan(old.link, at())).rejects.toThrow('firmware update')
    expect([...off.dev.log, ...old.dev.log]).toEqual([])
  })

  it('picks the address closest to the Handy\'s', () => {
    expect(nearestAddress(['10.0.0.1', '192.168.0.4', '192.168.1.4'], '192.168.1.200')).toBe('192.168.1.4')
    expect(nearestAddress([], '192.168.1.200')).toBeNull()
    expect(newLanPath()).not.toBe(newLanPath())
  })

  it('a hundred points stay under what the Handy takes in one message', () => {
    const points = Array.from({ length: 100 }, (_, i) => ({ t: 30_000_000 + i * 100, x: 100 }))
    expect(encodeRequest(0x7FFFFFFE, { kind: 'hspAdd', points, flush: true, tail: 1_000_000 }).length).toBeLessThan(2048)
    expect(decodeMessage(new Uint8Array([1]))).toBeNull()
  })
})
