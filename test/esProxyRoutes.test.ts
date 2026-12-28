import type { AddressInfo } from 'node:net'
import http from 'node:http'
import net from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleProxy, setForumFetch, setForumTarget } from '../es-proxy.mjs'
import { clearDnsCache, dohTransport } from '../server/dns.mjs'
import { register } from '../server/media.mjs'
import { routeLimits } from '../server/routeChain.mjs'
import { resetRoutes } from '../server/routes.mjs'

// The ways through the local proxy, end to end: the forum's chain (X-ES-Route,
// the 502 that says why each way failed), the /routes endpoints the app and
// the downloads use, and /media's `?via=` with X-PH-Route. Every server is a
// local stand-in; the proxies send what they carry to 127.0.0.1.

const APP = 'http://localhost:5173'
const listen = (s: http.Server) => new Promise<number>(resolve => s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)))

/** A forward proxy that marks what it carries (X-Through), for absolute URLs and CONNECT alike. */
function forwardProxy(name: string) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url!)
    const up = http.request({ hostname: '127.0.0.1', port: u.port, path: u.pathname + u.search, method: req.method, headers: { ...req.headers, 'x-through': name } }, (a) => {
      res.writeHead(a.statusCode!, a.headers)
      a.pipe(res)
    })
    up.on('error', () => {
      res.writeHead(502)
      res.end()
    })
    req.pipe(up)
  })
  server.on('connect', (req, socket: net.Socket, head) => {
    const up = net.connect(Number(req.url!.split(':').pop()), '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      up.write(head)
      up.pipe(socket)
      socket.pipe(up)
    })
    up.on('error', () => socket.destroy())
    socket.on('error', () => up.destroy())
  })
  return server
}

let forum: http.Server
let site: http.Server
let proxy: http.Server
let good: http.Server
let hole: http.Server
let proxyUrl: string
let goodUrl: string
let holeUrl: string
let deadUrl: string
let sitePort: number
let forumSeen: { url: string, through?: string, method: string }[]
/** How the forum answers a request that came straight there (no proxy). */
let directStatus: number
const holes = new Set<net.Socket>()
const resolver = { ...dohTransport }
const chainLimits = { ...routeLimits }

beforeAll(async () => {
  // The default way is the environment's proxy when there is one: not here.
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'])
    vi.stubEnv(k, '')
  forum = http.createServer((req, res) => {
    forumSeen.push({ url: req.url!, through: req.headers['x-through'] as string | undefined, method: req.method! })
    const status = req.headers['x-through'] ? 200 : directStatus
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: status === 200 }))
  })
  site = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': 4, 'X-Seen-Through': String(req.headers['x-through'] ?? 'nobody') })
    res.end('mp4!')
  })
  good = forwardProxy('good')
  // Takes the connection and never answers.
  hole = http.createServer(() => {})
  hole.on('connection', s => holes.add(s))
  hole.on('connect', (_req, socket: net.Socket) => holes.add(socket))
  setForumTarget({ hostname: '127.0.0.1', port: await listen(forum), secure: false })
  sitePort = await listen(site)
  goodUrl = `http://127.0.0.1:${await listen(good)}`
  holeUrl = `http://127.0.0.1:${await listen(hole)}`
  const dead = http.createServer()
  deadUrl = `http://127.0.0.1:${await listen(dead)}`
  dead.close()
  proxy = http.createServer(handleProxy)
  proxyUrl = `http://127.0.0.1:${await listen(proxy)}`
  dohTransport.system = async (host: string) => {
    if (host === 'site.example')
      return [{ address: '127.0.0.1', family: 4 }]
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })
  }
  dohTransport.get = async () => {
    throw new Error('no DoH in tests')
  }
  clearDnsCache()
})

beforeEach(() => {
  forumSeen = []
  directStatus = 200
  setForumFetch(null)
})

afterEach(async () => {
  Object.assign(routeLimits, chainLimits)
  await resetRoutes()
})

afterAll(() => {
  vi.unstubAllEnvs()
  Object.assign(dohTransport, resolver)
  clearDnsCache()
  setForumTarget(null)
  for (const s of holes)
    s.destroy()
  for (const s of [forum, site, proxy, good, hole])
    s.close()
})

const call = (path: string, init: RequestInit = {}) => fetch(`${proxyUrl}${path}`, { redirect: 'manual', ...init, headers: { Origin: APP, ...init.headers } })
const post = (path: string, body: unknown) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const profile = (id: string, url: string, name = id) => ({ id, name, enabled: true, kind: 'http', url })
async function configure(settings: object) {
  const res = await post('/routes/config', settings)
  expect(res.status).toBe(200)
  return res.json()
}

describe('the forum\'s chain', () => {
  it('with no profile, goes as before and says "default"', async () => {
    const res = await call('/latest.json')
    expect(res.status).toBe(200)
    expect(res.headers.get('x-es-route')).toBe('default')
    expect(res.headers.get('access-control-expose-headers')).toMatch(/X-ES-Route/i)
    expect(forumSeen).toHaveLength(1)
    expect(forumSeen[0].through).toBeUndefined()
  })

  it('goes Direct first while it works', async () => {
    await configure({ profiles: [profile('proxy1', goodUrl, 'Proxy 1')] })
    const res = await call('/latest.json')
    expect(res.headers.get('x-es-route')).toBe('direct')
    expect(forumSeen.map(s => s.through)).toEqual([undefined])
  })

  it('passes a gateway\'s answer by, to the next way', async () => {
    directStatus = 503
    await configure({ profiles: [profile('proxy1', goodUrl, 'Proxy 1')] })
    const res = await call('/latest.json')
    expect(res.status).toBe(200)
    expect(res.headers.get('x-es-route')).toBe('proxy1')
    expect(forumSeen.map(s => s.through)).toEqual([undefined, 'good'])
  })

  it('takes the forum\'s own refusal as the answer', async () => {
    directStatus = 404
    await configure({ profiles: [profile('proxy1', goodUrl)] })
    const res = await call('/t/1.json')
    expect(res.status).toBe(404)
    expect(res.headers.get('x-es-route')).toBe('direct')
    expect(forumSeen).toHaveLength(1)
  })

  it('goes past a dead proxy and one that never answers', async () => {
    routeLimits.levelMs = 300
    await configure({ direct: false, profiles: [profile('proxy1', deadUrl), profile('proxy2', holeUrl), profile('proxy3', goodUrl)] })
    const res = await call('/latest.json')
    expect(res.status).toBe(200)
    expect(res.headers.get('x-es-route')).toBe('proxy3')
    const providers = await (await call('/routes/providers')).json()
    expect(providers.providers.find((p: any) => p.id === 'forum')).toMatchObject({ route: 'proxy3', routeLabel: 'proxy3 · HTTP' })
  })

  it('says why each way failed when none got through', async () => {
    routeLimits.levelMs = 300
    await configure({ direct: false, profiles: [profile('proxy1', deadUrl, 'Proxy 1'), profile('proxy2', holeUrl, 'Proxy 2')] })
    const res = await call('/latest.json')
    expect(res.status).toBe(502)
    const body = await res.json()
    expect(body.attempts).toEqual([
      { route: 'proxy1', error: 'the connection was refused' },
      { route: 'proxy2', error: 'no answer in 1 s' },
    ])
    expect(body.error).toBe('Proxy 1 · HTTP: the connection was refused; Proxy 2 · HTTP: no answer in 1 s')
  })

  it('sends a write the first way only, never again another way', async () => {
    await configure({ direct: false, profiles: [profile('proxy1', deadUrl), profile('proxy2', goodUrl)] })
    const res = await call('/bookmarks.json', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRF-Token': 't', 'X-ES-Cookie': '_t=x' }, body: 'bookmarkable_id=1&bookmarkable_type=Topic' })
    expect(res.status).toBe(502)
    expect(forumSeen).toEqual([])
  })

  it('a read through the app\'s session gets each way as a third argument', async () => {
    const seen: any[] = []
    setForumFetch(async (_url: string, _init: any, route?: { id: string, proxy: string | null }) => {
      seen.push(route ?? null)
      if (route?.id === 'direct')
        throw new Error('net::ERR_CONNECTION_RESET')
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    })
    await configure({ profiles: [profile('proxy1', goodUrl)] })
    const res = await call('/latest.json')
    expect(res.headers.get('x-es-route')).toBe('proxy1')
    expect(seen).toEqual([{ id: 'direct', proxy: null }, { id: 'proxy1', proxy: goodUrl }])
  })
})

describe('/routes', () => {
  it('lists Direct and the profiles that are on', async () => {
    expect(await (await call('/routes')).json()).toEqual({ routes: [{ id: 'direct', label: 'Direct', protocol: 'direct', ok: null }] })
    await configure({ profiles: [profile('proxy1', goodUrl, 'Proxy 1'), { ...profile('proxy2', deadUrl), enabled: false }] })
    const { routes } = await (await call('/routes')).json()
    expect(routes.map((r: any) => r.id)).toEqual(['direct', 'proxy1'])
  })

  it('refuses an address it can\'t use, naming the profile', async () => {
    const res = await post('/routes/config', { profiles: [profile('proxy1', 'ftp://nope:1', 'Office')] })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/^Office: /)
  })

  it('wants the app\'s Origin', async () => {
    const res = await fetch(`${proxyUrl}/routes`)
    expect(res.status).toBe(403)
  })

  it('reads pasted proxies into profiles', async () => {
    const res = await post('/routes/parse', { text: 'http://127.0.0.1:3128' })
    expect(res.status).toBe(200)
    const { profiles } = await res.json()
    expect(profiles[0]).toMatchObject({ kind: 'http', url: 'http://127.0.0.1:3128' })
  })
})

describe('/media', () => {
  const target = () => register({ type: 'http', url: `http://site.example:${sitePort}/v.mp4`, headers: {}, name: 'v.mp4', provider: 'plugin' })

  it('says which way a video came, and lets the app read it', async () => {
    const res = await fetch(`${proxyUrl}/media/${target()}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('x-ph-route')).toBe('default')
    expect(res.headers.get('access-control-expose-headers')).toMatch(/X-PH-Route/)
    expect(await res.text()).toBe('mp4!')
  })

  it('goes `via` the way asked for', async () => {
    await configure({ profiles: [profile('proxy1', goodUrl)] })
    const key = target()
    const viaProxy = await fetch(`${proxyUrl}/media/${key}?via=proxy1`)
    expect(viaProxy.headers.get('x-ph-route')).toBe('proxy1')
    const direct = await fetch(`${proxyUrl}/media/${key}?via=direct`)
    expect(direct.headers.get('x-ph-route')).toBe('direct')
    const chosen = await fetch(`${proxyUrl}/media/${key}`)
    expect(chosen.headers.get('x-ph-route')).toBe('direct')
  })

  it('refuses a way that does not exist or is off', async () => {
    await configure({ profiles: [{ ...profile('proxy1', goodUrl), enabled: false }] })
    const key = target()
    for (const via of ['nope', 'proxy1']) {
      const res = await fetch(`${proxyUrl}/media/${key}?via=${via}`)
      expect(res.status).toBe(400)
      expect((await res.json()).error).toMatch(/no way called/)
    }
  })
})
