import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FORUM_READ_BUDGET } from '~/lib/eroscripts'
import { createReadGate, isForumReadPath } from '~/lib/forumReadGate'
import { KEYS, NOT_BACKED_UP } from '~/lib/persist'
import { pluginFetch } from '~/plugins/net'

const { pause } = FORUM_READ_BUDGET

let at = 0
const now = () => at
const gate = () => createReadGate({ now })

const ok = () => vi.fn(async () => new Response('{}'))
function limited(headers: Record<string, string> = {}, body: unknown = {}) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status: 429, headers }))
}

beforeEach(() => {
  localStorage.clear()
  at = Date.parse('2026-12-05T12:00:00Z')
})

describe('forum read gate', () => {
  it('a 429 holds every forum read until Retry-After', async () => {
    const g = gate()
    const first = await g.read(limited({ 'retry-after': '300' }))
    expect(first.status).toBe(429)

    const send = ok()
    at += 299_000
    const held = await g.read(send)
    expect(send).not.toHaveBeenCalled()
    expect(held.status).toBe(429)
    expect(held.headers.get('retry-after')).toBe('1')

    at += 1000
    expect((await g.read(send)).status).toBe(200)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('the 429 pause survives a restart', async () => {
    await gate().read(limited({ 'retry-after': '300' }))
    const send = ok()
    expect((await gate().read(send)).status).toBe(429)
    expect(send).not.toHaveBeenCalled()
  })

  it('pauses at least a minute, doubling to an hour while the 429s go on', async () => {
    const g = gate()
    const waits: number[] = []
    for (let i = 0; i < 8; i++) {
      await g.read(limited({ 'retry-after': '5' }))
      waits.push(g.pausedFor())
      at += g.pausedFor()
    }
    expect(waits).toEqual([60, 120, 240, 480, 960, 1920, 3600, 3600].map(s => s * 1000))
    expect(waits[0]).toBe(pause.firstMs)
    expect(waits.at(-1)).toBe(pause.maxMs)
  })

  it('starts at a minute again after a read that worked', async () => {
    const g = gate()
    await g.read(limited())
    at += g.pausedFor()
    await g.read(limited())
    at += g.pausedFor()
    await g.read(ok())
    await g.read(limited())
    expect(g.pausedFor()).toBe(pause.firstMs)
  })

  it('counts several 429s that were in flight together as one', async () => {
    const g = gate()
    await Promise.all([g.read(limited()), g.read(limited()), g.read(limited())])
    expect(g.pausedFor()).toBe(pause.firstMs)
  })

  it('a longer Retry-After wins, from the header or the body', async () => {
    const header = gate()
    await header.read(limited({ 'retry-after': '7200' }))
    expect(header.pausedFor()).toBe(7_200_000)

    localStorage.clear()
    const body = gate()
    const res = await body.read(limited({}, { extras: { wait_seconds: 90 } }))
    expect(body.pausedFor()).toBe(90_000)
    // The caller is told how long the pause really is.
    expect(res.headers.get('retry-after')).toBe('90')
  })

  it('holds the forum reads of plugins too, and nothing else they fetch', async () => {
    const fetched = vi.fn(async (url: string) => new Response('', { status: url.includes('latest') ? 429 : 200 }))
    vi.stubGlobal('fetch', fetched)
    await pluginFetch('http://localhost:7071/latest.json')
    expect((await pluginFetch('http://localhost:7071/t/1.json')).status).toBe(429)
    expect(fetched).toHaveBeenCalledTimes(1)
    expect((await pluginFetch('http://localhost:7071/pd/abc')).status).toBe(200)
    expect((await pluginFetch('https://example.com/x')).status).toBe(200)
    vi.unstubAllGlobals()
  })

  it('works on with a stored value that is not its own', async () => {
    for (const junk of ['nonsense', 'null', '{"strikes":"x","pausedUntil":"later"}']) {
      localStorage.setItem(KEYS.esReadGate.key, junk)
      expect((await gate().read(ok())).status).toBe(200)
    }
  })

  it('keeps its pause out of backups', () => {
    expect(NOT_BACKED_UP.has(KEYS.esReadGate.key)).toBe(true)
  })

  it('knows the forum paths from the proxy\'s other routes', () => {
    for (const path of ['/latest.json?page=1', '/c/scripts/free-scripts/14.json', '/posts/5.json', '/session/csrf.json', '/uploads/short-url/abc.funscript', '/u/search/users.json?term=a'])
      expect(isForumReadPath(path), path).toBe(true)
    for (const path of ['/pd/abc', '/pd-resolve/abc', '/pd-stream/abc', '/media/x', '/resolve?url=x', '/ytdlp/status', '/config', '/register'])
      expect(isForumReadPath(path), path).toBe(false)
  })
})
