import type { AddressInfo } from 'node:net'
import http from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleProxy, setForumFetch, setForumTarget } from '../es-proxy.mjs'

// A local stand-in for discuss.eroscripts.com: nothing here reaches the live forum.

interface Seen { method?: string, url?: string, headers: http.IncomingHttpHeaders, body: string }

const APP = 'http://localhost:5173'
let forum: http.Server
let proxy: http.Server
let seen: Seen[]
let answer: (res: http.ServerResponse) => void
let proxyUrl: string

const listen = (s: http.Server) => new Promise<number>(resolve => s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)))

beforeEach(async () => {
  seen = []
  answer = (res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': ['_forum_session=abc; path=/; HttpOnly', 'other=1; path=/'] })
    res.end('{"csrf":"tok"}')
  }
  forum = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => (body += c))
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body })
      answer(res)
    })
  })
  proxy = http.createServer(handleProxy)
  const forumPort = await listen(forum)
  setForumTarget({ hostname: '127.0.0.1', port: forumPort, secure: false })
  proxyUrl = `http://127.0.0.1:${await listen(proxy)}`
})

afterEach(() => {
  setForumTarget(null)
  setForumFetch(null)
  forum.close()
  proxy.close()
})

function write(method: string, path: string, init: { origin?: string | null, headers?: Record<string, string>, body?: string } = {}) {
  return fetch(`${proxyUrl}${path}`, {
    method,
    // Never follow: a redirect must not leave this machine.
    redirect: 'manual',
    headers: {
      ...(init.origin === null ? {} : { Origin: init.origin ?? APP }),
      'X-CSRF-Token': 'tok123',
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded',
      ...init.headers,
    },
    body: init.body,
  })
}

describe('the proxy forwards forum writes', () => {
  it('sends a POST with its method, body, CSRF token and pasted cookie to the forum', async () => {
    const res = await write('POST', '/bookmarks.json', { headers: { 'X-ES-Cookie': '_t=pasted; _forum_session=abc' }, body: 'bookmarkable_id=5&bookmarkable_type=Topic' })
    expect(res.status).toBe(200)
    expect(seen).toHaveLength(1)
    expect(seen[0].method).toBe('POST')
    expect(seen[0].url).toBe('/bookmarks.json')
    expect(seen[0].body).toBe('bookmarkable_id=5&bookmarkable_type=Topic')
    expect(seen[0].headers['x-csrf-token']).toBe('tok123')
    expect(seen[0].headers['x-requested-with']).toBe('XMLHttpRequest')
    expect(seen[0].headers['content-type']).toBe('application/x-www-form-urlencoded')
    expect(seen[0].headers.cookie).toBe('_t=pasted; _forum_session=abc')
    // The forum sees the forum's own origin, never the app's.
    expect(seen[0].headers.origin).toBe('https://discuss.eroscripts.com')
  })

  it('sends a DELETE', async () => {
    await write('DELETE', '/bookmarks/7.json', { headers: { 'X-ES-Cookie': '_t=pasted' } })
    expect(seen[0]).toMatchObject({ method: 'DELETE', url: '/bookmarks/7.json', body: '' })
  })

  it('hands the session cookie of an answer back to the app, since a page cannot read Set-Cookie', async () => {
    const res = await fetch(`${proxyUrl}/session/csrf.json`, { headers: { 'Origin': APP, 'X-ES-Cookie': '_t=pasted' } })
    expect(res.headers.get('x-es-set-cookie')).toBe('_forum_session=abc; other=1')
    expect(res.headers.get('access-control-expose-headers')).toContain('X-ES-Set-Cookie')
  })

  it('keeps the session cookie from any page that is not the app', async () => {
    const res = await fetch(`${proxyUrl}/session/csrf.json`, { headers: { 'X-ES-Cookie': '_t=pasted' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('x-es-set-cookie')).toBeNull()
    expect(res.headers.get('access-control-expose-headers')).not.toContain('X-ES-Set-Cookie')
    // A foreign page gets nothing at all.
    const foreign = await fetch(`${proxyUrl}/session/csrf.json`, { headers: { 'Origin': 'https://evil.example', 'X-ES-Cookie': '_t=pasted' } })
    expect(foreign.status).toBe(403)
    expect(foreign.headers.get('x-es-set-cookie')).toBeNull()
  })

  it('lets the page read Retry-After', async () => {
    const res = await fetch(`${proxyUrl}/latest.json`, { headers: { 'X-ES-Cookie': '_t=pasted' } })
    expect(res.headers.get('access-control-expose-headers')).toContain('Retry-After')
  })

  it('sends a write through the app\'s own session when no cookie was pasted', async () => {
    const forumFetch = vi.fn(async () => new Response('{"id":3}', { status: 200, headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'x=1' } }))
    setForumFetch(forumFetch)
    const res = await write('PUT', '/discourse-reactions/posts/1001/custom-reactions/heart/toggle.json')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: 3 })
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(forumFetch).toHaveBeenCalledTimes(1)
    const [url, init] = forumFetch.mock.calls[0] as unknown as [string, { method: string, body: string, headers: Record<string, string> }]
    expect(url).toBe('https://discuss.eroscripts.com/discourse-reactions/posts/1001/custom-reactions/heart/toggle.json')
    expect(init.method).toBe('PUT')
    expect(init.body).toBe('')
    expect(init.headers['X-CSRF-Token']).toBe('tok123')
    expect(init.headers['X-Requested-With']).toBe('XMLHttpRequest')
    expect(init.headers.Cookie).toBeUndefined()
  })

  it('does not follow a redirect on a write made through the session fetch either', async () => {
    const forumFetch = vi.fn(async () => new Response(null, { status: 302, headers: { Location: '/login' } }))
    setForumFetch(forumFetch)
    const res = await write('POST', '/bookmarks.json', { body: 'a=1' })
    expect(res.status).toBe(302)
    expect(forumFetch).toHaveBeenCalledTimes(1)
    expect(forumFetch.mock.calls[0][1]).toMatchObject({ method: 'POST', redirect: 'manual' })
  })

  it('does not follow a redirect on a write', async () => {
    answer = (res) => {
      res.writeHead(302, { Location: '/login' })
      res.end()
    }
    const res = await write('POST', '/bookmarks.json', { headers: { 'X-ES-Cookie': '_t=x' }, body: 'a=1' })
    expect(res.status).toBe(302)
    expect(seen).toHaveLength(1)
  })

  it('passes the forum\'s refusal through', async () => {
    answer = (res) => {
      res.writeHead(429, { 'Retry-After': '30' })
      res.end('{}')
    }
    const res = await write('POST', '/bookmarks.json', { headers: { 'X-ES-Cookie': '_t=x' }, body: 'a=1' })
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('30')
  })
})

describe('the proxy is not a general forum writer', () => {
  const sessionFetch = vi.fn()
  beforeEach(() => {
    sessionFetch.mockClear()
    setForumFetch(sessionFetch)
  })

  it('refuses a write from a page that is not the app', async () => {
    for (const origin of [null, 'https://evil.example', 'http://localhost.evil.example']) {
      const res = await write('POST', '/bookmarks.json', { origin, headers: { 'X-ES-Cookie': '_t=x' }, body: 'a=1' })
      expect(res.status, String(origin)).toBe(403)
    }
    expect(seen).toHaveLength(0)
    expect(sessionFetch).not.toHaveBeenCalled()
  })

  it('refuses a write that is not a like or a bookmark', async () => {
    for (const [method, path] of [['POST', '/posts.json'], ['DELETE', '/posts/1.json'], ['PUT', '/bookmarks.json'], ['POST', '/pd/AbC123'], ['PATCH', '/bookmarks.json']]) {
      const res = await write(method, path, { body: 'a=1' })
      expect(res.status, `${method} ${path}`).toBe(403)
    }
    expect(seen).toHaveLength(0)
    expect(sessionFetch).not.toHaveBeenCalled()
  })

  it('refuses a body over the limit', async () => {
    const res = await write('POST', '/bookmarks.json', { headers: { 'X-ES-Cookie': '_t=x' }, body: 'a='.padEnd(20 * 1024, 'x') })
    expect(res.status).toBe(413)
    expect(seen).toHaveLength(0)
  })

  it('counts the limit in bytes, not characters', async () => {
    // 10,000 two-byte characters are 20,000 bytes.
    const res = await write('POST', '/bookmarks.json', { headers: { 'X-ES-Cookie': '_t=x' }, body: 'é'.repeat(10_000) })
    expect(res.status).toBe(413)
    expect(seen).toHaveLength(0)
  })

  it('still answers reads as before', async () => {
    const res = await fetch(`${proxyUrl}/latest.json`, { headers: { 'X-ES-Cookie': '_t=x' } })
    expect(res.status).toBe(200)
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/latest.json' })
  })
})

describe('the proxy\'s CORS answer', () => {
  it('lets the page send DELETE and the CSRF header', async () => {
    const res = await fetch(`${proxyUrl}/bookmarks/7.json`, { method: 'OPTIONS', headers: { Origin: APP } })
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-methods')).toContain('DELETE')
    const headers = res.headers.get('access-control-allow-headers')!.toLowerCase()
    expect(headers).toContain('x-csrf-token')
    expect(headers).toContain('x-requested-with')
  })
})
