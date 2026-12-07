// @vitest-environment node
import type { AddressInfo } from 'node:net'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleProxy, setForumFetch, setForumTarget } from '../es-proxy.mjs'

// Who may read through the proxy. A local stand-in for the forum, and node:https
// stubbed for the Pixeldrain routes: nothing here leaves this machine.

const APP = 'http://localhost:6969'
const EVIL = 'https://evil.example'

let forum: http.Server
let proxy: http.Server
let port: number
let asked: string[]
let forumHeaders: Record<string, string>
const sessionFetch = vi.fn(async () => new Response('{"ok":1}', { status: 200, headers: forumHeaders }))

const listen = (s: http.Server) => new Promise<number>(resolve => s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)))

beforeEach(async () => {
  asked = []
  forumHeaders = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
  sessionFetch.mockClear()
  // Pixeldrain: answers any request with an empty 200.
  vi.spyOn(https, 'request').mockImplementation(((options: { path: string }, onResponse: (res: unknown) => void) => {
    asked.push(options.path)
    const req = Object.assign(new EventEmitter(), {
      end: () => onResponse({ statusCode: 200, headers: { 'content-type': 'video/mp4' }, resume: () => {}, pipe: (to: http.ServerResponse) => to.end() }),
    })
    return req
  }) as unknown as typeof https.request)
  forum = http.createServer((req, res) => {
    asked.push(req.url!)
    res.writeHead(200, forumHeaders)
    res.end('{"ok":1}')
  })
  proxy = http.createServer(handleProxy)
  setForumTarget({ hostname: '127.0.0.1', port: await listen(forum), secure: false })
  port = await listen(proxy)
})

afterEach(() => {
  vi.restoreAllMocks()
  setForumTarget(null)
  setForumFetch(null)
  forum.close()
  proxy.close()
})

/** A request with exactly these headers: fetch() would not let a test choose Host. */
function ask(path: string, headers: Record<string, string> = {}, method = 'GET') {
  return new Promise<{ status: number, headers: http.IncomingHttpHeaders, body: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: { Host: 'localhost:7071', ...headers }, agent: false }, (res) => {
      let body = ''
      res.on('data', c => (body += c))
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

const READS = ['/latest.json', '/t/some-topic/1.json', '/session/current.json', '/uploads/short-url/a.funscript', '/pd/AbC123', '/pd-stream/AbC123', '/pd-resolve/AbC123', '/config', '/resolve?url=x', '/media/nokey']

function nothingForwarded() {
  expect(asked).toEqual([])
  expect(sessionFetch).not.toHaveBeenCalled()
}

describe('the proxy refuses a page that is not the app', () => {
  it.each([EVIL, 'null', 'http://localhost.evil.example', 'http://192.0.2.20:6969', 'file://', ''])('refuses every read with Origin "%s" before forwarding it', async (origin) => {
    for (const session of [false, true]) {
      setForumFetch(session ? sessionFetch : null)
      for (const path of READS) {
        const res = await ask(path, { Origin: origin })
        expect(res.status, path).toBe(403)
        expect(res.headers['access-control-allow-origin'], path).toBeUndefined()
        expect(res.headers.vary, path).toBe('Origin')
      }
    }
    nothingForwarded()
  })

  it('refuses a foreign preflight the same way', async () => {
    const res = await ask('/latest.json', { 'Origin': EVIL, 'Access-Control-Request-Headers': 'x-es-cookie' }, 'OPTIONS')
    expect(res.status).toBe(403)
    expect(res.headers['access-control-allow-origin']).toBeUndefined()
    expect(res.headers['access-control-allow-headers']).toBeUndefined()
  })

  it('refuses a cross-site element or navigation, which sends no Origin', async () => {
    setForumFetch(sessionFetch)
    for (const referer of [undefined, 'https://evil.example/', 'not a url']) {
      for (const path of ['/latest.json', '/t/1.json', '/pd/AbC123', '/pd-resolve/AbC123']) {
        const res = await ask(path, { 'Sec-Fetch-Site': 'cross-site', ...(referer ? { Referer: referer } : {}) })
        expect(res.status, `${path} ${referer}`).toBe(403)
      }
    }
    nothingForwarded()
  })

  it('refuses a Host that is not one of its own names', async () => {
    setForumFetch(sessionFetch)
    for (const host of ['evil.example:7071', 'localhost.evil.example', '127.0.0.1.nip.io:7071']) {
      for (const path of ['/latest.json', '/pd/AbC123', '/media/nokey'])
        expect((await ask(path, { Host: host })).status, `${host}${path}`).toBe(403)
    }
    nothingForwarded()
  })
})

describe('the proxy still serves the app', () => {
  it.each([APP, 'http://localhost:5173', 'http://127.0.0.1:6969', 'http://[::1]:6969', 'http://localhost'])('answers %s with that origin, not a wildcard, and varies on it', async (origin) => {
    for (const session of [false, true]) {
      setForumFetch(session ? sessionFetch : null)
      for (const path of ['/latest.json', '/pd/AbC123', '/pd-stream/AbC123', '/pd-resolve/AbC123']) {
        const res = await ask(path, { 'Origin': origin, 'Sec-Fetch-Site': 'same-site' })
        expect(res.status, path).toBe(200)
        expect(res.headers['access-control-allow-origin'], path).toBe(origin)
        expect(res.headers.vary, path).toContain('Origin')
      }
    }
  })

  it('answers the app\'s preflight with its origin', async () => {
    const res = await ask('/latest.json', { Origin: APP }, 'OPTIONS')
    expect(res.status).toBe(204)
    expect(res.headers['access-control-allow-origin']).toBe(APP)
    expect(res.headers.vary).toBe('Origin')
    expect(res.headers['access-control-allow-headers']).toContain('X-ES-Cookie')
  })

  // A forwarded file opened as a page stays sandboxed.
  it('sandboxes whatever it forwards', async () => {
    forumHeaders = { 'Content-Type': 'text/html', 'Content-Security-Policy': 'default-src *' }
    for (const session of [false, true]) {
      setForumFetch(session ? sessionFetch : null)
      for (const path of ['/uploads/short-url/a.html', '/pd/AbC123'])
        expect((await ask(path, { Origin: APP })).headers['content-security-policy'], `${session} ${path}`).toBe('sandbox')
    }
  })

  it('keeps what the forum varies on and adds Origin to it', async () => {
    forumHeaders = { ...forumHeaders, Vary: 'Accept-Encoding' }
    for (const session of [false, true]) {
      setForumFetch(session ? sessionFetch : null)
      const res = await ask('/latest.json', { Origin: APP })
      expect(res.headers.vary, String(session)).toBe('Origin, Accept-Encoding')
    }
  })

  // The headers below are what Chromium and Electron were seen to send.
  it.each<[string, Record<string, string>]>([
    ['a plugin through the desktop main process', { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'no-cors' }],
    ['an <img> or <video> of the app', { 'Sec-Fetch-Site': 'same-site', 'Referer': `${APP}/` }],
    ['an <img> or <video> of the app opened as 127.0.0.1', { 'Sec-Fetch-Site': 'cross-site', 'Referer': 'http://127.0.0.1:6969/' }],
    ['a page on the proxy\'s own address', { 'Sec-Fetch-Site': 'same-origin' }],
    ['a program on this computer', {}],
  ])('serves a read with no Origin: %s', async (_who, headers) => {
    setForumFetch(sessionFetch)
    for (const path of ['/latest.json', '/pd/AbC123']) {
      const res = await ask(path, headers)
      expect(res.status, path).toBe(200)
      expect(res.headers['access-control-allow-origin'], path).toBeUndefined()
    }
    expect(sessionFetch).toHaveBeenCalledTimes(1)
  })

  it('plays /media for a <video> whatever site it says it is', async () => {
    // An unknown key: past the gate, and the media code says it is not there.
    const res = await ask('/media/nokey', { 'Sec-Fetch-Site': 'cross-site' })
    expect(res.status).not.toBe(403)
  })

  it('answers to its loopback names', async () => {
    for (const host of ['localhost:7071', '127.0.0.1:7071', '[::1]:7071', 'LOCALHOST:7071', 'localhost'])
      expect((await ask('/latest.json', { Host: host })).status, host).toBe(200)
  })
})
