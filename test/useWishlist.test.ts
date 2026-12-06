import type { BookmarkTopic } from '~/lib/eroscripts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { savedPosts } from '~/composables/useSavedPosts'
import { useWishlist, wishlistState } from '~/composables/useWishlist'
import { bookmarkTopics, FORUM_WRITE_GAP_MS, resetForumWriteBudget } from '~/lib/eroscripts'
import page0 from './fixtures/forum/bookmarks-page-0.json'
import page1 from './fixtures/forum/bookmarks-page-1.json'

const topic = (id: number) => ({ id, slug: `t${id}`, title: `Topic ${id}`, image_url: null, tags: [], created_at: '2026-01-01T00:00:00Z', category_id: 14 })
const forum = [...bookmarkTopics(page0), ...bookmarkTopics(page1)]

interface Call { method: string, path: string, body?: string, at: number }

/** A transport that answers the CSRF request and each write; `answer` decides the write's response. */
function fakeForum(answer: (c: Call) => Response | Promise<Response> = c => (c.method === 'POST' ? Response.json({ success: 'OK', id: 100 + Number(/bookmarkable_id=(\d+)/.exec(c.body ?? '')?.[1]) }) : Response.json({ success: 'OK', topic_bookmarked: false }))) {
  const calls: Call[] = []
  const send = vi.fn(async (method: string, path: string, init: { headers: Record<string, string>, body?: string }) => {
    if (path === '/session/csrf.json')
      return Response.json({ csrf: 'tok' })
    const call = { method, path, body: init.body, at: Date.now() }
    calls.push(call)
    return answer(call)
  })
  return { send, calls }
}

function setup(o: { answer?: Parameters<typeof fakeForum>[0], signedIn?: boolean, list?: BookmarkTopic[], complete?: boolean, sleep?: (ms: number) => Promise<void>, findBookmark?: (id: number) => Promise<number | null> } = {}) {
  const f = fakeForum(o.answer)
  const listBookmarks = vi.fn(async () => ({ topics: o.list ?? [], complete: o.complete ?? true }))
  const w = useWishlist({
    send: f.send,
    cookie: () => '',
    canWrite: () => o.signedIn ?? true,
    listBookmarks,
    findBookmark: o.findBookmark,
    sleep: o.sleep ?? (ms => vi.advanceTimersByTimeAsync(ms)),
  })
  return { ...f, listBookmarks, w }
}

/** Time passes between user actions, as the forum's write budget expects. */
const later = () => vi.advanceTimersByTimeAsync(FORUM_WRITE_GAP_MS + 1)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-01-01T12:00:00Z'))
  resetForumWriteBudget()
  savedPosts.value = []
  wishlistState.value = { queue: [], askedPush: false }
})
afterEach(() => vi.useRealTimers())

describe('useWishlist', () => {
  it('a star click makes exactly one bookmark create and links the star to it', async () => {
    const { w, calls } = setup()
    const { saved, write } = w.star(topic(7))
    expect(saved).toBe(true)
    expect(await write).toBe(true)
    expect(calls.map(c => `${c.method} ${c.path} ${c.body}`)).toEqual(['POST /bookmarks.json bookmarkable_id=7&bookmarkable_type=Topic'])
    expect(savedPosts.value[0]).toMatchObject({ id: 7, bookmarkId: 107, syncState: 'synced' })
    expect(wishlistState.value.queue).toEqual([])
  })

  it('an unstar click makes exactly one delete with the stored bookmark id', async () => {
    const { w, calls } = setup()
    await w.star(topic(7)).write
    await later()
    const { saved, write } = w.star(topic(7))
    expect(saved).toBe(false)
    await write
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['POST /bookmarks.json', 'DELETE /bookmarks/107.json'])
    expect(savedPosts.value).toEqual([])
    expect(wishlistState.value.queue).toEqual([])
  })

  it('pressing the star of a post bookmarked only on the forum takes the bookmark away, saving nothing', async () => {
    const { w, calls } = setup()
    const { saved, write } = w.star(topic(7), { bookmarkId: 55 })
    expect(saved).toBe(false)
    expect(await write).toBe(true)
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['DELETE /bookmarks/55.json'])
    expect(savedPosts.value).toEqual([])
    expect(wishlistState.value.queue).toEqual([])
  })

  it('an unstar with no bookmark id known looks it up, then deletes it', async () => {
    const findBookmark = vi.fn(async () => 321)
    const { w, calls } = setup({ findBookmark })
    savedPosts.value = [{ ...topic(7), like_count: null, views: null, savedAt: 1, bookmarkId: null, syncState: 'synced' }]
    expect(await w.star(topic(7)).write).toBe(true)
    expect(findBookmark).toHaveBeenCalledWith(7)
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['DELETE /bookmarks/321.json'])
    expect(wishlistState.value.queue).toEqual([])
  })

  it('an unstar whose lookup finds no bookmark sends nothing and leaves nothing queued', async () => {
    const { w, calls } = setup({ findBookmark: async () => null })
    savedPosts.value = [{ ...topic(7), like_count: null, views: null, savedAt: 1, bookmarkId: null, syncState: 'pending' }]
    expect(await w.star(topic(7)).write).toBe(true)
    expect(calls).toEqual([])
    expect(wishlistState.value.queue).toEqual([])
  })

  it('an unstar whose lookup fails stays queued for Sync', async () => {
    const { w, calls } = setup({ findBookmark: async () => { throw new Error('offline') } })
    savedPosts.value = [{ ...topic(7), like_count: null, views: null, savedAt: 1, bookmarkId: null, syncState: 'synced' }]
    await w.star(topic(7)).write
    expect(calls).toEqual([])
    expect(wishlistState.value.queue).toMatchObject([{ id: 7, kind: 'delete' }])
  })

  it('unstarring a star the forum never had sends nothing', async () => {
    const { w, calls } = setup()
    savedPosts.value = [{ ...topic(7), like_count: null, views: null, savedAt: 1, bookmarkId: null, syncState: 'local' }]
    await w.star(topic(7)).write
    expect(calls).toEqual([])
    expect(savedPosts.value).toEqual([])
    expect(wishlistState.value.queue).toEqual([])
  })

  it('keeps the star and queues the create when the forum cannot be reached, without retrying on its own', async () => {
    const { w, calls } = setup({ answer: () => new Response('', { status: 502 }) })
    expect(await w.star(topic(7)).write).toBe(false)
    expect(savedPosts.value[0]).toMatchObject({ id: 7, syncState: 'pending' })
    expect(wishlistState.value.queue).toMatchObject([{ id: 7, kind: 'create' }])
    expect(w.pending.value).toBe(1)
    expect(w.lastError.value).not.toBe('')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(calls).toHaveLength(1)
  })

  it('replays a queued change once on the next Sync, and not again after it went through', async () => {
    let up = false
    const { w, calls } = setup({ answer: () => (up ? Response.json({ id: 55 }) : new Response('', { status: 502 })) })
    await w.star(topic(7)).write
    up = true
    await later()
    expect(await w.sync()).toBe(true)
    expect(calls.map(c => c.method)).toEqual(['POST', 'POST'])
    expect(savedPosts.value[0]).toMatchObject({ bookmarkId: 55, syncState: 'synced' })
    expect(wishlistState.value.queue).toEqual([])
    await later()
    await w.sync()
    expect(calls).toHaveLength(2)
  })

  it('a star made while signed out stays local and sends nothing', async () => {
    const { w, calls } = setup({ signedIn: false })
    await w.star(topic(7)).write
    expect(calls).toEqual([])
    expect(savedPosts.value[0]).toMatchObject({ id: 7, syncState: 'local' })
    expect(wishlistState.value.queue).toEqual([])
    expect(await w.sync()).toBe(false)
    expect(calls).toEqual([])
  })

  it('the first Sync after signing in asks before it bookmarks a star made while signed out', async () => {
    const o = { signedIn: false }
    const { w, calls } = setup(o)
    await w.star(topic(7)).write
    o.signedIn = true
    await w.sync()
    expect(calls).toEqual([])
    expect(w.askPush.value).toBe(true)
    expect(await w.pushExisting()).toBe(true)
    expect(calls.map(c => c.path)).toEqual(['/bookmarks.json'])
    expect(savedPosts.value[0]).toMatchObject({ id: 7, syncState: 'synced' })
  })

  it('skips a queued write the user undid while the Sync was running', async () => {
    let w!: ReturnType<typeof setup>['w']
    let undone = false
    const sleep = async (ms: number) => {
      if (!undone) {
        undone = true
        w.star(topic(2))
      }
      await vi.advanceTimersByTimeAsync(ms)
    }
    const s = setup({ list: [], sleep })
    w = s.w
    savedPosts.value = [1, 2, 3].map(id => ({ ...topic(id), like_count: null, views: null, savedAt: id }))
    await w.sync()
    expect(await w.pushExisting()).toBe(true)
    expect(s.calls.map(c => c.body)).toEqual(['bookmarkable_id=1&bookmarkable_type=Topic', 'bookmarkable_id=3&bookmarkable_type=Topic'])
    expect(savedPosts.value.map(p => p.id)).toEqual([1, 3])
  })

  it('says the forum could not be reached only when the network failed', async () => {
    const { w } = setup({ answer: () => { throw new TypeError('Failed to fetch') } })
    expect(await w.star(topic(7)).write).toBe(false)
    expect(w.lastError.value).toContain('could not be reached')
    expect(wishlistState.value.queue).toMatchObject([{ id: 7, kind: 'create' }])
  })

  it('logs an unexpected failure, keeps the change queued and does not blame the network', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { w } = setup({ answer: () => { throw new Error('unexpected') } })
    expect(await w.star(topic(7)).write).toBe(false)
    expect(log).toHaveBeenCalledOnce()
    expect(w.lastError.value).not.toContain('reached')
    expect(wishlistState.value.queue).toMatchObject([{ id: 7, kind: 'create' }])
    log.mockRestore()
  })

  it('saves a forum-only bookmark on Sync without writing anything', async () => {
    const { w, calls } = setup({ list: forum })
    expect(await w.sync()).toBe(true)
    expect(calls).toEqual([])
    expect(savedPosts.value.map(p => [p.id, p.bookmarkId, p.syncState]).sort()).toEqual([[900, 1, 'synced'], [901, 2, 'synced'], [906, 3, 'synced']])
  })

  it('sends no write when the bookmark list cannot be read', async () => {
    const { w, calls, listBookmarks } = setup()
    await w.star(topic(7)).write
    savedPosts.value = savedPosts.value.map(p => ({ ...p, syncState: 'pending' as const }))
    wishlistState.value = { ...wishlistState.value, queue: [{ id: 7, kind: 'create', bookmarkId: null, at: 1 }] }
    listBookmarks.mockRejectedValueOnce(new Error('The forum did not answer'))
    await later()
    const before = calls.length
    expect(await w.sync()).toBe(false)
    expect(calls).toHaveLength(before)
    expect(w.lastError.value).toBe('The forum did not answer')
  })

  it('asks about existing stars after a Sync, and sends nothing before the user says yes', async () => {
    const { w, calls } = setup({ list: forum.slice(0, 1) })
    savedPosts.value = [1, 2, 900].map(id => ({ ...topic(id), like_count: null, views: null, savedAt: id }))
    expect(w.askPush.value).toBe(false)
    await w.sync()
    expect(calls).toEqual([])
    expect(w.unpushed.value).toBe(2)
    expect(w.askPush.value).toBe(true)
    expect(savedPosts.value.find(p => p.id === 900)).toMatchObject({ syncState: 'synced', bookmarkId: 1 })
  })

  it('on yes, pushes existing stars one at a time, a write gap apart', async () => {
    const { w, calls } = setup({ list: [] })
    savedPosts.value = [1, 2, 3].map(id => ({ ...topic(id), like_count: null, views: null, savedAt: id }))
    await w.sync()
    expect(await w.pushExisting()).toBe(true)
    expect(calls.map(c => c.path)).toEqual(['/bookmarks.json', '/bookmarks.json', '/bookmarks.json'])
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(FORUM_WRITE_GAP_MS)
    expect(calls[2].at - calls[1].at).toBeGreaterThanOrEqual(FORUM_WRITE_GAP_MS)
    expect(savedPosts.value.every(p => p.syncState === 'synced')).toBe(true)
    expect(w.askPush.value).toBe(false)
  })

  it('stops the push at a 429, keeps the rest queued, and does not loop', async () => {
    const { w, calls } = setup({ list: [], answer: () => new Response(JSON.stringify({ extras: { wait_seconds: 30 } }), { status: 429 }) })
    savedPosts.value = [1, 2, 3].map(id => ({ ...topic(id), like_count: null, views: null, savedAt: id }))
    await w.sync()
    expect(await w.pushExisting()).toBe(false)
    expect(calls).toHaveLength(1)
    expect(wishlistState.value.queue).toHaveLength(3)
    expect(w.lastError.value).toContain('rate limiting')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(calls).toHaveLength(1)
  })

  it('on no, keeps the stars local and never asks again', async () => {
    const { w, calls } = setup({ list: [] })
    savedPosts.value = [1].map(id => ({ ...topic(id), like_count: null, views: null, savedAt: id }))
    await w.sync()
    expect(w.askPush.value).toBe(true)
    w.declinePush()
    expect(w.askPush.value).toBe(false)
    await w.sync()
    expect(w.askPush.value).toBe(false)
    expect(calls).toEqual([])
    expect(savedPosts.value[0].syncState ?? 'local').toBe('local')
  })

  it('treats a 404 on a queued delete as already done', async () => {
    const { w, calls } = setup({ list: forum.slice(0, 1), answer: () => new Response('{}', { status: 404 }) })
    wishlistState.value = { ...wishlistState.value, queue: [{ id: 900, kind: 'delete', bookmarkId: 1, at: Date.parse('2026-10-01T00:00:00Z') }] }
    expect(await w.sync()).toBe(true)
    expect(calls).toHaveLength(1)
    expect(wishlistState.value.queue).toEqual([])
  })
})
