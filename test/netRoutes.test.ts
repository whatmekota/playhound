import type { AddressInfo } from 'node:net'
import { Buffer } from 'node:buffer'
import http from 'node:http'
import net from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { clearDnsCache, dohTransport } from '../server/dns.mjs'
import { megaLink } from '../server/hosts.mjs'
import { plainProxyAddress, toProfiles } from '../server/profiles.mjs'
import { routeLimits } from '../server/routeChain.mjs'
import { chainFor, currentRoute, levelsFor, providerOfHost, PROVIDERS, providersSummary, resetRoutes, routedFetch, routeLabel, routesSummary, runTests, setRouteSettings, speedLimits, tidySettings } from '../server/routes.mjs'

// The registry of ways: settings, ranking by speed test, and the way each
// provider uses. Every way here is a local server: nothing leaves this machine.
// The sites have names under .example (a proxy never carries a request for
// this machine's own addresses), which the stand-in proxies and the stubbed
// resolver send to 127.0.0.1; blocked.example only the proxies can reach.

const listen = (s: http.Server) => new Promise<number>(resolve => s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)))

/** A tiny forward proxy (absolute URLs, and CONNECT as undici asks), slowed down by `delay` ms. */
function forwardProxy(delay = 0) {
  const seen: string[] = []
  const server = http.createServer((req, res) => {
    seen.push(req.url!)
    setTimeout(() => {
      const u = new URL(req.url!)
      const up = http.request({ hostname: '127.0.0.1', port: u.port, path: u.pathname + u.search, method: req.method, headers: req.headers }, (a) => {
        res.writeHead(a.statusCode!, a.headers)
        a.pipe(res)
      })
      up.on('error', () => {
        res.writeHead(502)
        res.end()
      })
      req.pipe(up)
    }, delay)
  })
  server.on('connect', (req, socket: net.Socket, head) => {
    seen.push(req.url!)
    const port = Number(req.url!.split(':').pop())
    setTimeout(() => {
      const up = net.connect(port, '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        up.write(head)
        up.pipe(socket)
        socket.pipe(up)
      })
      up.on('error', () => socket.destroy())
      socket.on('error', () => up.destroy())
    }, delay)
  })
  return { server, seen }
}

let site: http.Server
let siteUrl: string
let fast: ReturnType<typeof forwardProxy>
let slow: ReturnType<typeof forwardProxy>
let fastUrl: string
let slowUrl: string
let deadUrl: string
let sitePort: number
const probes = new Map(PROVIDERS.map(p => [p.id, p.probe]))
const limits = { ...speedLimits }
const chainLimits = { ...routeLimits }
const resolver = { ...dohTransport }

beforeAll(async () => {
  site = http.createServer((req, res) => {
    const n = Number(new URL(req.url!, 'http://x').searchParams.get('bytes') ?? 2)
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': n })
    res.end(Buffer.alloc(n))
  })
  sitePort = await listen(site)
  siteUrl = `http://site.example:${sitePort}`
  dohTransport.system = async (host: string) => {
    if (host === 'site.example')
      return [{ address: '127.0.0.1', family: 4 }]
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })
  }
  dohTransport.get = async () => {
    throw new Error('no DoH in tests')
  }
  clearDnsCache()
  fast = forwardProxy()
  slow = forwardProxy(150)
  fastUrl = `http://127.0.0.1:${await listen(fast.server)}`
  slowUrl = `http://127.0.0.1:${await listen(slow.server)}`
  const dead = http.createServer()
  deadUrl = `http://127.0.0.1:${await listen(dead)}`
  dead.close()
  Object.assign(speedLimits, { host: siteUrl, bytes: 400_000, ms: 2000, probeMs: 2000, background: false })
  // One provider probed, at the local site; the rest not at all.
  for (const p of PROVIDERS)
    p.probe = p.id === 'mega' ? `${siteUrl}/probe` : null
})

afterEach(async () => {
  Object.assign(routeLimits, chainLimits)
  await resetRoutes()
})

afterAll(() => {
  Object.assign(dohTransport, resolver)
  clearDnsCache()
  for (const p of PROVIDERS)
    p.probe = probes.get(p.id) ?? null
  Object.assign(speedLimits, limits)
  site.close()
  fast.server.close()
  slow.server.close()
})

const http1 = (id: string, url: string, extra: object = {}) => ({ id, name: id.toUpperCase(), enabled: true, kind: 'http', url, ...extra })

describe('settings', () => {
  it('checks and tidies what the app sends', () => {
    const s = tidySettings({ direct: false, dns: 'doh', profiles: [http1('proxy1', '127.0.0.1:8080'), { id: 'proxy2', name: 'Empty', kind: 'http', url: '' }] })
    expect(s.direct).toBe(false)
    expect(s.dns).toBe('doh')
    // An empty slot is left out; an address without a scheme is http.
    expect(s.profiles).toEqual([{ id: 'proxy1', name: 'PROXY1', enabled: true, kind: 'http', protocol: 'http', url: 'http://127.0.0.1:8080' }])
  })

  it('names the profile whose address can\'t be used', () => {
    expect(() => tidySettings({ profiles: [http1('proxy1', 'ftp://x:1')] })).toThrow(/^PROXY1: /)
    expect(() => tidySettings({ profiles: [http1('direct', 'http://x:1')] })).toThrow(/no usable id/)
    expect(() => tidySettings({ profiles: [http1('a', 'http://x:1'), http1('a', 'http://y:1')] })).toThrow(/no usable id/)
    expect(() => tidySettings({ profiles: [{ id: 'sb', name: 'VLESS', kind: 'singbox' }] })).toThrow(/outbound/)
    expect(() => tidySettings({ profiles: [{ id: 'xr', name: 'XHTTP', kind: 'xray', outbound: { type: 'vless' } }] })).toThrow(/^XHTTP: there is no Xray outbound/)
  })

  it('keeps an Xray profile with its outbound as it is', () => {
    const outbound = { protocol: 'vless', settings: { vnext: [{ address: 'h', port: 443, users: [{ id: 'x' }] }] }, streamSettings: { network: 'xhttp' } }
    expect(tidySettings({ profiles: [{ id: 'xr', name: 'XHTTP', kind: 'xray', protocol: 'vless', outbound }] }).profiles)
      .toEqual([{ id: 'xr', name: 'XHTTP', enabled: true, kind: 'xray', protocol: 'vless', outbound }])
  })

  it('defaults to Direct on and system-then-DoH', () => {
    expect(tidySettings({})).toEqual({ direct: true, dns: 'fallback', profiles: [] })
  })
})

describe('profiles from pasted links', () => {
  it('uses a plain http(s) proxy as it is, and hands the rest to sing-box', () => {
    expect(plainProxyAddress({ type: 'http', server: 'p.example', server_port: 3128, username: 'me', password: 'p@ss' })).toBe('http://me:p%40ss@p.example:3128')
    expect(plainProxyAddress({ type: 'http', server: 'p.example', server_port: 443, tls: { enabled: true, server_name: 'p.example' } })).toBe('https://p.example:443')
    expect(plainProxyAddress({ type: 'http', server: 'p.example', server_port: 80, path: '/x' })).toBeNull()
    expect(plainProxyAddress({ type: 'socks', server: 'p.example', server_port: 1080 })).toBeNull()
    const out = toProfiles({ profiles: [
      { name: 'H', protocol: 'http', outbound: { type: 'http', server: 'h', server_port: 1 } },
      { name: 'V', protocol: 'vless', outbound: { type: 'vless', server: 'v', server_port: 443, uuid: 'x' } },
    ] })
    expect(out[0]).toEqual({ name: 'H', kind: 'http', protocol: 'http', url: 'http://h:1' })
    expect(out[1]).toMatchObject({ name: 'V', kind: 'singbox', protocol: 'vless' })
    const xray = { protocol: 'vless', settings: {}, streamSettings: { network: 'xhttp' } }
    expect(toProfiles({ profiles: [{ name: 'X', protocol: 'vless', outbound: xray, engine: 'xray' }] })).toEqual([{ name: 'X', kind: 'xray', protocol: 'vless', outbound: xray }])
  })
})

describe('mEGA links', () => {
  it('are read whatever MEGA host they name (megajs takes mega.nz only)', () => {
    expect(megaLink('https://www.mega.nz/file/abc#key').href).toBe('https://mega.nz/file/abc#key')
    expect(megaLink('https://mega.io/folder/abc#key/file/def').href).toBe('https://mega.nz/folder/abc#key/file/def')
    expect(megaLink('https://mega.co.nz/#!abc!key').href).toBe('https://mega.nz/#!abc!key')
    expect(megaLink('https://mega.nz/embed/abc#key').href).toBe('https://mega.nz/file/abc#key')
    expect(megaLink('https://mega.nz/embed#!abc!key').href).toBe('https://mega.nz/#!abc!key')
    expect(megaLink('http://mega.co.nz/#!abc!key').href).toBe('https://mega.nz/#!abc!key')
  })
})

describe('the ways', () => {
  it('knows providers by their hosts', () => {
    expect(providerOfHost('g.api.mega.co.nz')).toBe('mega')
    expect(providerOfHost('gfs270n122.userstorage.mega.co.nz')).toBe('mega')
    expect(providerOfHost('discuss.eroscripts.com')).toBe('forum')
    expect(providerOfHost('store1.gofile.io')).toBe('gofile')
    expect(providerOfHost('example.com')).toBeNull()
  })

  it('with no profile, everything goes the default way', async () => {
    expect(currentRoute('mega')).toBe('default')
    expect(routesSummary().routes.map(r => r.id)).toEqual(['direct'])
    expect(providersSummary().providers.find(p => p.id === 'forum')).toMatchObject({ route: 'default', routeLabel: 'Settings → Network' })
  })

  it('lists Direct and the profiles that are on, with their protocol', async () => {
    await setRouteSettings({ profiles: [http1('proxy1', fastUrl), http1('proxy2', slowUrl, { enabled: false })] })
    expect(routesSummary().routes).toEqual([
      { id: 'direct', label: 'Direct', protocol: 'direct', ok: null },
      { id: 'proxy1', label: 'PROXY1', protocol: 'http', ok: null },
    ])
    expect(routeLabel('proxy1')).toBe('PROXY1 · HTTP')
  })

  it('goes through a profile when Direct is off, and says which', async () => {
    await setRouteSettings({ direct: false, profiles: [http1('proxy1', fastUrl)] })
    const res = await routedFetch('plugin', `${siteUrl}/x?bytes=3`)
    expect(res.status).toBe(200)
    expect((res as any).phRoute).toBe('proxy1')
    expect(fast.seen.at(-1)).toBe(`site.example:${sitePort}`)
    const p = providersSummary().providers.find(x => x.id === 'plugin')!
    expect(p.route).toBe('proxy1')
    expect(p.routeLabel).toBe('PROXY1 · HTTP')
    expect(p.chosenAt).toBeTypeOf('number')
  })

  it('falls through a dead proxy to the next', async () => {
    await setRouteSettings({ direct: false, profiles: [http1('proxy1', deadUrl), http1('proxy2', fastUrl)] })
    const res = await routedFetch('gofile', `${siteUrl}/y`)
    expect((res as any).phRoute).toBe('proxy2')
    expect(chainFor('gofile').state().last.proxy1).toMatchObject({ ok: false, error: 'the connection was refused' })
  })

  it('says why each way failed when none got through', async () => {
    await setRouteSettings({ direct: false, profiles: [http1('proxy1', deadUrl)] })
    await expect(routedFetch('pixeldrain', `${siteUrl}/z`)).rejects.toMatchObject({
      code: 'ROUTES_FAILED',
      message: 'Could not reach Pixeldrain: PROXY1 · HTTP: the connection was refused',
    })
  })

  it('goes `via` the way asked for, whatever the provider would choose', async () => {
    await setRouteSettings({ profiles: [http1('proxy1', fastUrl), http1('proxy2', slowUrl)] })
    const res = await routedFetch('mega', `${siteUrl}/v`, {}, { via: 'proxy2' })
    expect((res as any).phRoute).toBe('proxy2')
    expect(slow.seen.at(-1)).toBe(`site.example:${sitePort}`)
  })
})

describe('speed tests', () => {
  it('measures each way and puts the fastest working profile first', async () => {
    await setRouteSettings({ direct: false, profiles: [http1('slow', slowUrl), http1('fast', fastUrl), http1('dead', deadUrl)] })
    expect(levelsFor('mega').map(l => l.id)).toEqual(['slow', 'fast', 'dead'])
    await runTests()
    const routes = Object.fromEntries(routesSummary().routes.map(r => [r.id, r]))
    expect(routes.fast).toMatchObject({ ok: true })
    expect(routes.fast.latencyMs).toBeTypeOf('number')
    expect(routes.fast.speedBps).toBeGreaterThan(0)
    expect(routes.fast.testedAt).toBeTypeOf('number')
    expect(routes.dead.ok).toBe(false)
    expect(levelsFor('mega').map(l => l.id)).toEqual(['fast', 'slow', 'dead'])
  })

  it('puts Direct last for a provider it failed for, while a profile worked', async () => {
    await setRouteSettings({ profiles: [http1('proxy1', fastUrl)] })
    const mega = PROVIDERS.find(p => p.id === 'mega')!
    // "MEGA" is hidden from Direct here: its name does not resolve, but the proxy reaches it.
    mega.probe = `http://blocked.example:${sitePort}/probe`
    try {
      expect(levelsFor('mega')[0].id).toBe('direct')
      await runTests()
      expect(levelsFor('mega').map(l => l.id)).toEqual(['proxy1', 'direct'])
      // Direct still works for the neutral host, so for the others it stays first.
      expect(levelsFor('gofile')[0].id).toBe('direct')
    }
    finally {
      mega.probe = `${siteUrl}/probe`
    }
  })

  it('a test of one way leaves the others\' results alone', async () => {
    await setRouteSettings({ profiles: [http1('proxy1', fastUrl), http1('proxy2', slowUrl)] })
    await runTests({ route: 'proxy2' })
    const routes = Object.fromEntries(routesSummary().routes.map(r => [r.id, r]))
    expect(routes.proxy2.testedAt).toBeTypeOf('number')
    expect(routes.proxy1.testedAt).toBeUndefined()
  })

  it('forgets a way\'s result when its address changes, not when it is renamed', async () => {
    await setRouteSettings({ profiles: [http1('proxy1', fastUrl)] })
    await runTests({ route: 'proxy1' })
    await setRouteSettings({ profiles: [http1('proxy1', fastUrl, { name: 'Renamed' })] })
    expect(routesSummary().routes.find(r => r.id === 'proxy1')!.testedAt).toBeTypeOf('number')
    await setRouteSettings({ profiles: [http1('proxy1', slowUrl, { name: 'Renamed' })] })
    expect(routesSummary().routes.find(r => r.id === 'proxy1')!.testedAt).toBeUndefined()
  })
})
