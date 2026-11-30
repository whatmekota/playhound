import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FORUM_WRITE_GAP_MS, forumWrite, ForumWriteError, resetForumWriteBudget } from '~/lib/eroscripts'
import { isAllowedWrite } from '../server/forumWrite.mjs'

interface Seen { method: string, path: string, headers: Record<string, string>, body?: string }

/** A transport that answers the CSRF request, then the write, and records both. */
function fakeSend(write: Response, csrf: Response = Response.json({ csrf: 'tok123' })) {
  const seen: Seen[] = []
  const send = vi.fn(async (method: string, path: string, init: { headers: Record<string, string>, body?: string }) => {
    seen.push({ method, path, headers: init.headers, body: init.body })
    return path === '/session/csrf.json' ? csrf : write
  })
  return { send, seen }
}

describe('the forum write allow-list', () => {
  it('lets likes and bookmarks through', () => {
    expect(isAllowedWrite('PUT', '/discourse-reactions/posts/1001/custom-reactions/heart/toggle.json')).toBe(true)
    expect(isAllowedWrite('PUT', '/discourse-reactions/posts/1/custom-reactions/heart/toggle.json?x=1')).toBe(true)
    expect(isAllowedWrite('POST', '/bookmarks.json')).toBe(true)
    expect(isAllowedWrite('DELETE', '/bookmarks/7.json')).toBe(true)
  })

  it('refuses every other write', () => {
    expect(isAllowedWrite('POST', '/posts.json')).toBe(false)
    expect(isAllowedWrite('POST', '/post_actions.json')).toBe(false)
    expect(isAllowedWrite('POST', '/discourse-reactions/posts/1/custom-reactions/heart/toggle.json')).toBe(false)
    expect(isAllowedWrite('PUT', '/discourse-reactions/posts/1/custom-reactions/laughing/toggle.json')).toBe(false)
    expect(isAllowedWrite('DELETE', '/posts/1.json')).toBe(false)
    expect(isAllowedWrite('PUT', '/bookmarks.json')).toBe(false)
    expect(isAllowedWrite('DELETE', '/bookmarks/x.json')).toBe(false)
    expect(isAllowedWrite('POST', '//evil.example/bookmarks.json')).toBe(false)
    expect(isAllowedWrite('POST', '/bookmarks.json/../posts.json')).toBe(false)
  })
})

describe('forumWrite', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    resetForumWriteBudget()
  })
  afterEach(() => vi.useRealTimers())

  it('fetches a CSRF token, then sends the method, body and token', async () => {
    const { send, seen } = fakeSend(Response.json({ id: 9 }))
    const out = await forumWrite(send, 'POST', '/bookmarks.json', { bookmarkable_id: 5, bookmarkable_type: 'Topic' })
    expect(out).toEqual({ id: 9 })
    expect(seen.map(s => `${s.method} ${s.path}`)).toEqual(['GET /session/csrf.json', 'POST /bookmarks.json'])
    expect(seen[1].headers['X-CSRF-Token']).toBe('tok123')
    expect(seen[1].headers['X-Requested-With']).toBe('XMLHttpRequest')
    expect(seen[1].headers['Content-Type']).toContain('application/x-www-form-urlencoded')
    expect(seen[1].body).toBe('bookmarkable_id=5&bookmarkable_type=Topic')
  })

  it('sends a DELETE without a body', async () => {
    const { send, seen } = fakeSend(new Response('', { status: 200 }))
    expect(await forumWrite(send, 'DELETE', '/bookmarks/7.json')).toBeNull()
    expect(seen[1]).toMatchObject({ method: 'DELETE', path: '/bookmarks/7.json', body: undefined })
  })

  it('toggles a like with a bodiless PUT and hands back the post', async () => {
    const post = { id: 1001, current_user_reaction: null, reactions: [{ id: 'heart', count: 166 }] }
    const { send, seen } = fakeSend(Response.json(post))
    expect(await forumWrite(send, 'PUT', '/discourse-reactions/posts/1001/custom-reactions/heart/toggle.json')).toEqual(post)
    expect(seen[1]).toMatchObject({ method: 'PUT', body: undefined })
    expect(seen[1].headers['Content-Type']).toBeUndefined()
    expect(seen[1].headers['X-CSRF-Token']).toBe('tok123')
  })

  it('refuses a write that is not on the allow-list without any request', async () => {
    const { send } = fakeSend(Response.json({}))
    await expect(forumWrite(send, 'POST', '/posts.json', {})).rejects.toMatchObject({ kind: 'blocked' })
    expect(send).not.toHaveBeenCalled()
  })

  it('carries a pasted cookie plus the session cookie the CSRF answer set', async () => {
    const csrf = new Response(JSON.stringify({ csrf: 'tok123' }), { headers: { 'X-ES-Set-Cookie': '_forum_session=abc' } })
    const { send, seen } = fakeSend(Response.json({}), csrf)
    await forumWrite(send, 'POST', '/bookmarks.json', {}, '_t=pasted')
    expect(seen[0].headers['X-ES-Cookie']).toBe('_t=pasted')
    expect(seen[1].headers['X-ES-Cookie']).toBe('_t=pasted; _forum_session=abc')
  })

  it('reads the session cookie from the app transport\'s setCookies too', async () => {
    const csrf = Object.assign(Response.json({ csrf: 'tok123' }), { setCookies: ['_forum_session=zzz; path=/; HttpOnly'] })
    const { send, seen } = fakeSend(Response.json({}), csrf)
    await forumWrite(send, 'POST', '/bookmarks.json', {}, '_t=pasted')
    expect(seen[1].headers['X-ES-Cookie']).toBe('_t=pasted; _forum_session=zzz')
  })

  it('lets a cookie the forum rotated replace the pasted one of the same name', async () => {
    const csrf = new Response(JSON.stringify({ csrf: 'tok123' }), { headers: { 'X-ES-Set-Cookie': '_t=rotated; _forum_session=abc' } })
    const { send, seen } = fakeSend(Response.json({}), csrf)
    await forumWrite(send, 'POST', '/bookmarks.json', {}, '_t=pasted; theme=dark')
    expect(seen[1].headers['X-ES-Cookie']).toBe('_t=rotated; theme=dark; _forum_session=abc')
  })

  it('sends no cookie header when the app has its own session', async () => {
    const { send, seen } = fakeSend(Response.json({}))
    await forumWrite(send, 'POST', '/bookmarks.json', {})
    expect(seen[0].headers['X-ES-Cookie']).toBeUndefined()
    expect(seen[1].headers['X-ES-Cookie']).toBeUndefined()
  })

  it('reports 403 as signed out and does not send the write', async () => {
    const { send, seen } = fakeSend(Response.json({}), new Response('', { status: 403 }))
    await expect(forumWrite(send, 'POST', '/bookmarks.json', {})).rejects.toMatchObject({ kind: 'signed-out', status: 403 })
    expect(seen).toHaveLength(1)
  })

  it('reports a 403 on the write itself as signed out or not allowed', async () => {
    const { send } = fakeSend(new Response('', { status: 403 }))
    await expect(forumWrite(send, 'POST', '/bookmarks.json', {})).rejects.toMatchObject({ kind: 'signed-out', status: 403 })
  })

  it('reports a write answered with a redirect as signed out', async () => {
    const { send } = fakeSend(new Response(null, { status: 302, headers: { Location: '/login' } }))
    await expect(forumWrite(send, 'POST', '/bookmarks.json', {})).rejects.toMatchObject({ kind: 'signed-out', status: 302 })
  })

  it('reports an opaque redirect (status 0) as signed out', async () => {
    const opaque = Object.defineProperties(new Response(null), { type: { value: 'opaqueredirect' }, ok: { value: false } })
    const { send } = fakeSend(opaque)
    await expect(forumWrite(send, 'POST', '/bookmarks.json', {})).rejects.toMatchObject({ kind: 'signed-out' })
  })

  it('reports an answer that is not JSON as an unexpected answer', async () => {
    const { send } = fakeSend(new Response('<html>maintenance</html>', { status: 200 }))
    await expect(forumWrite(send, 'POST', '/bookmarks.json', {})).rejects.toMatchObject({ kind: 'failed', status: 200, message: 'EroScripts sent an unexpected answer' })
  })

  it('reports 422 with what the forum said', async () => {
    const { send } = fakeSend(Response.json({ errors: ['You already bookmarked this'] }, { status: 422 }))
    const err = await forumWrite(send, 'POST', '/bookmarks.json', {}).catch(e => e)
    expect(err).toBeInstanceOf(ForumWriteError)
    expect(err).toMatchObject({ kind: 'refused', status: 422 })
    expect(err.message).toContain('You already bookmarked this')
  })

  it('reports other failures as failed', async () => {
    const { send } = fakeSend(new Response('', { status: 502 }))
    await expect(forumWrite(send, 'POST', '/bookmarks.json', {})).rejects.toMatchObject({ kind: 'failed', status: 502 })
  })

  it('honours 429: reports the reset hint and refuses locally until it passes', async () => {
    const { send } = fakeSend(new Response('', { status: 429, headers: { 'Retry-After': '30' } }))
    await expect(forumWrite(send, 'POST', '/bookmarks.json', {})).rejects.toMatchObject({ kind: 'rate-limited', status: 429, retryAfter: 30 })
    const calls = send.mock.calls.length
    vi.advanceTimersByTime(10_000)
    await expect(forumWrite(send, 'POST', '/bookmarks.json', {})).rejects.toMatchObject({ kind: 'rate-limited', retryAfter: 20 })
    expect(send.mock.calls.length).toBe(calls)
    vi.advanceTimersByTime(20_000)
    const ok = fakeSend(Response.json({ ok: 1 }))
    expect(await forumWrite(ok.send, 'POST', '/bookmarks.json', {})).toEqual({ ok: 1 })
  })

  it('takes the 429 wait from the forum\'s JSON when there is no Retry-After', async () => {
    const { send } = fakeSend(Response.json({ extras: { wait_seconds: 12 } }, { status: 429 }))
    await expect(forumWrite(send, 'POST', '/bookmarks.json', {})).rejects.toMatchObject({ retryAfter: 12 })
  })

  it('spaces writes by the budget', async () => {
    const a = fakeSend(Response.json({}))
    await forumWrite(a.send, 'POST', '/bookmarks.json', {})
    const b = fakeSend(Response.json({}))
    await expect(forumWrite(b.send, 'POST', '/bookmarks.json', {})).rejects.toMatchObject({ kind: 'rate-limited', status: 0 })
    expect(b.send).not.toHaveBeenCalled()
    vi.advanceTimersByTime(FORUM_WRITE_GAP_MS)
    await expect(forumWrite(b.send, 'POST', '/bookmarks.json', {})).resolves.toEqual({})
  })
})
