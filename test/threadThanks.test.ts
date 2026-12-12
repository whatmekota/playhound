import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forumLikes, sessionCookie } from '~/composables/useForumSession'
import { likeThread, loadThread, resetThreads, sayThanks, threadLike, threadState } from '~/composables/useThreadThanks'
import { resetForumWriteBudget } from '~/lib/eroscripts'
import { KEYS } from '~/lib/persist'
import { profilePath, threadEndPath, threadFacts, threadOfUrl, threadReadError, titleFromSlug } from '~/lib/threadThanks'
import { isForumPage, isThreadPagePath } from '../desktop/esRules.mjs'

const PROXY = 'http://localhost:7071'
const THREAD = { id: 345390, slug: 'my-script' }

/** A topic JSON as the forum answers a signed-in member, in the shape checked against the live forum. */
function topic(o: { liked?: boolean, canUndo?: boolean, yours?: boolean, count?: number } = {}) {
  const count = o.count ?? 27
  return {
    id: THREAD.id,
    title: 'My Script',
    slug: 'my-script',
    highest_post_number: 125,
    details: { created_by: { id: 1, username: 'scripter' } },
    post_stream: {
      posts: [{
        id: 900,
        username: 'scripter',
        yours: !!o.yours,
        reactions: count ? [{ id: 'heart', type: 'emoji', count }] : [],
        current_user_reaction: o.liked ? { id: 'heart', type: 'emoji', can_undo: o.canUndo ?? true } : null,
        current_user_used_main_reaction: !!o.liked,
        actions_summary: [o.liked ? { id: 2, count, acted: true, can_undo: o.canUndo ?? true } : { id: 2, count, can_act: !o.yours }],
      }],
    },
  }
}

/** The answer to the heart toggle. */
function toggled(liked: boolean, count: number) {
  return { id: 900, reactions: [{ id: 'heart', type: 'emoji', count }], current_user_reaction: liked ? { id: 'heart', type: 'emoji', can_undo: true } : null }
}

interface Seen { method: string, url: string, headers: Record<string, string>, body?: string }

/** fetch as the local forum proxy would answer it: the topic, the CSRF token, the toggle. Records every request. */
function fakeForum(answers: { topic?: () => Response, toggle?: () => Response } = {}) {
  const seen: Seen[] = []
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    seen.push({ method: init.method ?? 'GET', url, headers: { ...(init.headers as Record<string, string>) }, body: init.body as string | undefined })
    const path = url.slice(PROXY.length)
    if (path === `/t/${THREAD.id}.json`)
      return answers.topic?.() ?? Response.json(topic())
    if (path === '/session/csrf.json')
      return Response.json({ csrf: 'tok' })
    if (path === '/discourse-reactions/posts/900/custom-reactions/heart/toggle.json')
      return answers.toggle?.() ?? Response.json(toggled(true, 28))
    return new Response('not here', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { seen, fetchMock }
}

beforeEach(() => {
  localStorage.clear()
  resetThreads()
  resetForumWriteBudget()
  forumLikes.states.clear()
  sessionCookie.value = '_t=abc'
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  sessionCookie.value = ''
})

describe('thread helpers', () => {
  it('finds the thread a video links to', () => {
    expect(threadOfUrl('https://discuss.eroscripts.com/t/my-script/345390')).toEqual({ id: 345390, slug: 'my-script' })
    expect(threadOfUrl('https://example.com/t/my-script/1')).toBeNull()
    expect(threadOfUrl(undefined)).toBeNull()
  })

  it('takes the title, starter and last post from a topic JSON', () => {
    expect(threadFacts(topic())).toEqual({ title: 'My Script', slug: 'my-script', starter: 'scripter', lastPost: 125 })
    expect(threadFacts({})).toEqual({ title: null, slug: null, starter: null, lastPost: null })
  })

  it('opens the end of a thread, at its last post when known', () => {
    expect(threadEndPath(THREAD, 125)).toBe('/t/my-script/345390/125')
    expect(threadEndPath({ id: 7, slug: '' })).toBe('/t/topic/7/last')
    expect(titleFromSlug(THREAD)).toBe('my script')
    expect(profilePath('Half Baked')).toBe('/u/Half%20Baked')
  })

  it('says plainly why a thread could not be read', () => {
    expect(threadReadError(429, { signedIn: true, retryAfter: 300 })).toBe('EroScripts asked playhound to slow down. Try again in 5 min')
    expect(threadReadError(404, { signedIn: false })).toContain('Sign in')
    expect(threadReadError(404, { signedIn: true })).toContain('gone')
    expect(threadReadError(502, { signedIn: true })).toBe('Could not reach EroScripts')
  })
})

describe('the desktop forum window', () => {
  it('opens thread pages only', () => {
    expect(isThreadPagePath(threadEndPath(THREAD, 125))).toBe(true)
    expect(isThreadPagePath('/t/345390/last')).toBe(true)
    expect(isThreadPagePath('/t/my-script/345390')).toBe(true)
    for (const bad of ['/session/csrf.json', '/t/x/1?ref=1', 'https://evil.example/t/x/1', '/t/x/1/../../admin', '//evil.example/t/1', 42])
      expect(isThreadPagePath(bad)).toBe(false)
  })

  it('keeps the window on the forum', () => {
    expect(isForumPage('https://discuss.eroscripts.com/t/x/1')).toBe(true)
    expect(isForumPage('https://discuss.eroscripts.com.evil.example/')).toBe(false)
    expect(isForumPage('not a url')).toBe(false)
  })
})

describe('reading a thread', () => {
  it('reads the thread once, signed in, through the forum proxy with the session', async () => {
    const { seen } = fakeForum()
    const s = await loadThread(THREAD)
    expect(s).toMatchObject({ status: 'ready', title: 'My Script', starter: 'scripter', postId: 900, lastPost: 125 })
    expect(threadLike(THREAD)).toMatchObject({ postId: 900, liked: false, count: 27 })
    await loadThread(THREAD)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ method: 'GET', url: `${PROXY}/t/${THREAD.id}.json` })
    expect(seen[0].headers['X-ES-Cookie']).toBe('_t=abc')
  })

  it('reads nothing signed out', async () => {
    sessionCookie.value = ''
    const { fetchMock } = fakeForum()
    expect((await loadThread(THREAD)).status).toBe('idle')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a 429 holds the read, says for how long, and holds the next reads too', async () => {
    const { fetchMock } = fakeForum({ topic: () => new Response('{}', { status: 429, headers: { 'retry-after': '120' } }) })
    const s = await loadThread(THREAD)
    expect(s.status).toBe('failed')
    expect(s.error).toContain('slow down')
    // The shared gate keeps its own clock (the real one), and its pause is kept across restarts.
    expect(JSON.parse(localStorage.getItem(KEYS.esReadGate.key)!).strikes).toBe(1)
    await loadThread(THREAD, true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reads a liked post that can no longer be taken back', async () => {
    fakeForum({ topic: () => Response.json(topic({ liked: true, canUndo: false })) })
    await loadThread(THREAD)
    expect(threadLike(THREAD)).toMatchObject({ liked: true, canUndo: false })
  })
})

describe('liking a thread', () => {
  it('one click: reads the thread for its first post, then one CSRF token and one toggle', async () => {
    const { seen } = fakeForum()
    expect(await likeThread(THREAD)).toEqual({ ok: true, liked: true })
    expect(seen.map(r => `${r.method} ${r.url.slice(PROXY.length)}`)).toEqual([
      `GET /t/${THREAD.id}.json`,
      'GET /session/csrf.json',
      'PUT /discourse-reactions/posts/900/custom-reactions/heart/toggle.json',
    ])
    const write = seen[2]
    expect(write.headers['X-CSRF-Token']).toBe('tok')
    expect(write.headers['X-Requested-With']).toBe('XMLHttpRequest')
    expect(write.headers['X-ES-Cookie']).toContain('_t=abc')
    expect(threadLike(THREAD)).toMatchObject({ liked: true, count: 28, canUndo: true })
  })

  it('signed out, it sends nothing and offers to sign in', async () => {
    sessionCookie.value = ''
    const { fetchMock } = fakeForum()
    expect(await likeThread(THREAD)).toMatchObject({ ok: false, signIn: true })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('takes a like back only while the forum allows it', async () => {
    const { seen } = fakeForum({ topic: () => Response.json(topic({ liked: true, canUndo: false })) })
    await loadThread(THREAD)
    const r = await likeThread(THREAD)
    expect(r).toMatchObject({ ok: false })
    expect(r.ok ? '' : r.message).toContain('few minutes')
    expect(seen).toHaveLength(1)
  })

  it('never likes the user’s own post', async () => {
    const { seen } = fakeForum({ topic: () => Response.json(topic({ yours: true })) })
    const r = await likeThread(THREAD)
    expect(r.ok ? '' : r.message).toContain('your own post')
    expect(seen).toHaveLength(1)
  })

  it('says when the forum rate limits the like, and puts the heart back', async () => {
    fakeForum({ toggle: () => Response.json({ extras: { wait_seconds: 30 } }, { status: 429 }) })
    const r = await likeThread(THREAD)
    expect(r.ok ? '' : r.message).toContain('rate limiting likes')
    expect(threadLike(THREAD)).toMatchObject({ liked: false, count: 27 })
  })

  it('a second click inside the write gap is refused, not sent', async () => {
    const { seen } = fakeForum()
    await likeThread(THREAD)
    const r = await likeThread(THREAD)
    expect(r.ok ? '' : r.message).toBe('Slow down a little')
    expect(seen.filter(x => x.method === 'PUT')).toHaveLength(1)
  })

  it('says when the forum could not be reached', async () => {
    fakeForum()
    await loadThread(THREAD)
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }))
    const r = await likeThread(THREAD)
    expect(r.ok ? '' : r.message).toContain('Could not reach EroScripts')
  })
})

describe('say thanks', () => {
  it('opens the end of the thread in the browser where the app has no forum window', async () => {
    fakeForum()
    await loadThread(THREAD)
    const open = vi.fn()
    vi.stubGlobal('open', open)
    expect(await sayThanks(THREAD)).toBe('browser')
    expect(open).toHaveBeenCalledWith('https://discuss.eroscripts.com/t/my-script/345390/125', '_blank', 'noopener')
    expect(threadState(THREAD).status).toBe('ready')
  })
})
