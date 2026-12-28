import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMediaBase } from '~/lib/android/nativeFile'
import { androidCanUse, forumProxyFetch, forumRouteState, setForumRoutes } from '~/lib/android/net'

// The Android app's ways to the forum: Direct and http proxies without a
// login, tried in turn through the native server's X-Ph-Proxy.

const BASE = 'http://127.0.0.1:41234/tok/'
let seen: (string | undefined)[]
/** How the native server answers each way ('direct', a proxy address, or undefined: Settings' proxy). */
let ways: Record<string, 'ok' | 'down' | 503>

beforeEach(() => {
  setMediaBase(BASE)
  seen = []
  ways = {}
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const way = (init.headers as Record<string, string>)['X-Ph-Proxy']
    seen.push(way)
    const how = ways[way ?? 'settings'] ?? 'ok'
    if (how === 'down')
      return new Response(JSON.stringify({ error: 'Could not connect' }), { status: 502, headers: { 'X-Ph-Error': '1' } })
    return new Response('{}', { status: how === 'ok' ? 200 : how, headers: { 'Content-Type': 'application/json' } })
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  setMediaBase(null)
  setForumRoutes({ direct: true, profiles: [] })
})

const p = (id: string, url: string, extra: object = {}) => ({ id, name: id.toUpperCase(), enabled: true, kind: 'http', url, ...extra })

describe('the forum\'s ways in the Android app', () => {
  it('with no profile, goes as before: one request, Settings\' proxy', async () => {
    const res = await forumProxyFetch('http://localhost:7071/latest.json')
    expect(res.status).toBe(200)
    expect(res.headers.get('x-es-route')).toBe('default')
    expect(seen).toEqual([undefined])
  })

  it('tries Direct, then each proxy, and says which got through', async () => {
    setForumRoutes({ direct: true, profiles: [p('proxy1', 'http://10.0.0.2:3128'), p('proxy2', 'http://10.0.0.3:3128')] })
    ways = { 'direct': 'down', 'http://10.0.0.2:3128': 503 }
    const res = await forumProxyFetch('http://localhost:7071/latest.json')
    expect(res.status).toBe(200)
    expect(res.headers.get('x-es-route')).toBe('proxy2')
    expect(seen).toEqual(['direct', 'http://10.0.0.2:3128', 'http://10.0.0.3:3128'])
    expect(forumRouteState().route).toBe('proxy2')
  })

  it('answers 502 with each way\'s reason when none got through', async () => {
    setForumRoutes({ direct: true, profiles: [p('proxy1', 'http://10.0.0.2:3128')] })
    ways = { 'direct': 'down', 'http://10.0.0.2:3128': 'down' }
    const res = await forumProxyFetch('http://localhost:7071/latest.json')
    expect(res.status).toBe(502)
    const body = await res.json()
    expect(body.attempts.map((a: any) => a.route)).toEqual(['direct', 'proxy1'])
    expect(body.error).toMatch(/^Direct: .*; PROXY1: /)
  })

  it('sends a write one way only', async () => {
    setForumRoutes({ direct: true, profiles: [p('proxy1', 'http://10.0.0.2:3128')] })
    ways = { direct: 'down' }
    const res = await forumProxyFetch('http://localhost:7071/bookmarks.json', { method: 'POST', body: 'bookmarkable_id=5', headers: { 'X-CSRF-Token': 't', 'Content-Type': 'application/x-www-form-urlencoded' } })
    expect(res.status).toBe(502)
    expect(seen).toEqual(['direct'])
  })

  it('leaves out what it can\'t go: sing-box profiles and proxies with a login', () => {
    expect(androidCanUse(p('a', 'http://10.0.0.2:3128') as any)).toBe(true)
    expect(androidCanUse(p('b', 'http://me:pw@10.0.0.2:3128') as any)).toBe(false)
    expect(androidCanUse(p('c', 'https://10.0.0.2:443') as any)).toBe(false)
    expect(androidCanUse({ id: 'd', name: 'V', enabled: true, kind: 'singbox' })).toBe(false)
    setForumRoutes({ direct: false, profiles: [{ id: 'd', name: 'V', enabled: true, kind: 'singbox' }, p('proxy2', 'http://10.0.0.3:3128')] })
    expect(forumRouteState().routes.map(r => r.id)).toEqual(['proxy2'])
  })
})
