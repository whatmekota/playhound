import type { TopicRecord, TopicStore } from '~/lib/topicIndex'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkSummary, useStreamCheck } from '~/composables/useStreamCheck'
import { FORUM_READ_GAP_MS, STREAM_CHECK_MAX } from '~/lib/eroscripts'
import { checkStreamable } from '~/lib/streamCheck'
import { checkableTopics, emptyReason, noFilters, streamableOf } from '~/lib/topicFilters'
import { mergeRecord, topicRecord } from '~/lib/topicIndex'

// useStreamCheck writes through the app's own store and reloads the filter index; both are stood in for.
const db = vi.hoisted(() => ({ rows: new Map<number, any>(), failWrites: false }))
vi.mock('~/lib/idb', () => ({
  topicDb: {
    getMany: async (ids: number[]) => ids.map(id => db.rows.get(id)),
    putMany: async (rs: any[]) => {
      if (db.failWrites)
        throw new Error('write failed')
      rs.forEach(r => db.rows.set(r.id, structuredClone(r)))
    },
    all: async () => [...db.rows.values()],
  },
}))
const loadFilterIndex = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('~/composables/useTopicFilters', () => ({ loadFilterIndex }))

/** A Map stands in for IndexedDB, which jsdom does not have. */
function memoryStore(): TopicStore & { rows: Map<number, TopicRecord> } {
  const rows = new Map<number, TopicRecord>()
  return {
    rows,
    getMany: async ids => ids.map(id => rows.get(id)),
    putMany: async (rs) => { rs.forEach(r => rows.set(r.id, structuredClone(r))) },
    all: async () => [...rows.values()],
  }
}

const topic = (id: number, o: Partial<TopicRecord> = {}): TopicRecord => ({ ...topicRecord({ id, title: `Topic ${id}`, topic_post_id: id * 10 })!, ...o })
const post = (cooked: string, init: ResponseInit = {}) => new Response(JSON.stringify({ cooked }), { status: 200, ...init })
const YES = '<p>Length: 10 min <a href="https://pixeldrain.com/u/abc123">video</a></p>'
const NO = '<p>Just a script <a href="/uploads/short-url/x.funscript">x.funscript</a></p>'

/** Runs `run` to the end while the fake clock ticks. */
async function settle<T>(run: Promise<T>): Promise<T> {
  const box: { v?: T, done: boolean } = { done: false }
  void run.then((v) => { box.v = v; box.done = true })
  for (let i = 0; i < 400 && !box.done; i++)
    await vi.advanceTimersByTimeAsync(FORUM_READ_GAP_MS)
  return box.v as T
}

beforeEach(() => {
  vi.useFakeTimers()
  db.rows.clear()
  db.failWrites = false
  loadFilterIndex.mockClear()
})
afterEach(() => vi.useRealTimers())

describe('checkStreamable', () => {
  it('checks only unchecked topics', async () => {
    const store = memoryStore()
    const fetchPost = vi.fn(async () => post(YES))
    const done = topic(1, { props: { streamable: { value: 'no' } } })
    const r = await settle(checkStreamable([done, topic(2), topic(3)], { fetchPost, store }))
    expect(fetchPost.mock.calls.map(c => c[0])).toEqual([20, 30])
    expect(r).toMatchObject({ checked: 2, streamable: 2, left: 0, stoppedBecause: 'done' })
  })

  it('waits the gap between requests', async () => {
    const fetchPost = vi.fn(async () => post(NO))
    const run = checkStreamable([topic(1), topic(2), topic(3)], { fetchPost, store: memoryStore() })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchPost).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(FORUM_READ_GAP_MS - 1)
    expect(fetchPost).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchPost).toHaveBeenCalledTimes(2)
    await settle(run)
    expect(fetchPost).toHaveBeenCalledTimes(3)
  })

  it('stops on 429 and does not retry', async () => {
    const fetchPost = vi.fn()
      .mockResolvedValueOnce(post(NO))
      .mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'retry-after': '42' } }))
    const r = await settle(checkStreamable([topic(1), topic(2), topic(3)], { fetchPost, store: memoryStore() }))
    expect(fetchPost).toHaveBeenCalledTimes(2)
    expect(r).toMatchObject({ checked: 1, left: 2, stoppedBecause: 'rate-limited', retryAfter: 42 })
  })

  it('stops on signed out', async () => {
    const fetchPost = vi.fn(async () => new Response('{}', { status: 403 }))
    const r = await settle(checkStreamable([topic(1), topic(2)], { fetchPost, store: memoryStore() }))
    expect(fetchPost).toHaveBeenCalledTimes(1)
    expect(r).toMatchObject({ checked: 0, left: 2, stoppedBecause: 'signed-out' })
  })

  it('stops on 401 as signed out too', async () => {
    const r = await settle(checkStreamable([topic(1)], { fetchPost: async () => new Response('{}', { status: 401 }), store: memoryStore() }))
    expect(r).toMatchObject({ checked: 0, left: 1, stoppedBecause: 'signed-out' })
  })

  it.each([404, 410])('a first post that is gone (%i) is recorded as not streamable and the run goes on', async (status) => {
    const store = memoryStore()
    const fetchPost = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status }))
      .mockResolvedValueOnce(post(YES))
    const r = await settle(checkStreamable([topic(1), topic(2)], { fetchPost, store }))
    expect(r).toMatchObject({ checked: 2, streamable: 1, left: 0, stoppedBecause: 'done' })
    expect(streamableOf(store.rows.get(1)!)).toBe(false)
    const again = await settle(checkStreamable([store.rows.get(1)!], { fetchPost, store }))
    expect(again.checked).toBe(0)
  })

  it('says a network error is one, and does not retry', async () => {
    const fetchPost = vi.fn(async () => { throw new TypeError('offline') })
    const r = await settle(checkStreamable([topic(1), topic(2)], { fetchPost, store: memoryStore() }))
    expect(fetchPost).toHaveBeenCalledTimes(1)
    expect(r).toMatchObject({ checked: 0, left: 2, stoppedBecause: 'failed', detail: 'network error' })
  })

  it('says so when the answer is not the JSON of a post, or the forum failed', async () => {
    const store = memoryStore()
    const bad = await settle(checkStreamable([topic(1)], { fetchPost: async () => new Response('<html>', { status: 200 }), store }))
    expect(bad).toMatchObject({ stoppedBecause: 'failed', detail: 'unreadable response' })
    const server = await settle(checkStreamable([topic(1)], { fetchPost: async () => new Response('{}', { status: 500 }), store }))
    expect(server).toMatchObject({ stoppedBecause: 'failed', detail: 'HTTP 500' })
    expect(store.rows.size).toBe(0)
  })

  it('a post with no text at all is recorded as not streamable', async () => {
    const store = memoryStore()
    const r = await settle(checkStreamable([topic(1)], { fetchPost: async () => post(''), store }))
    expect(r).toMatchObject({ checked: 1, streamable: 0, stoppedBecause: 'done' })
    expect(streamableOf(store.rows.get(1)!)).toBe(false)
  })

  it('cancelling while it waits between two reads stops before the next one', async () => {
    const ctl = new AbortController()
    const fetchPost = vi.fn(async () => post(NO))
    const run = checkStreamable([topic(1), topic(2)], { fetchPost, store: memoryStore(), signal: ctl.signal })
    await vi.advanceTimersByTimeAsync(0)
    ctl.abort()
    const r = await settle(run)
    expect(fetchPost).toHaveBeenCalledTimes(1)
    expect(r).toMatchObject({ checked: 1, left: 1, stoppedBecause: 'cancelled' })
  })

  it('a read cut off by cancelling is a cancel, not a failure', async () => {
    const ctl = new AbortController()
    const fetchPost = vi.fn(async (_id: number, signal?: AbortSignal) => {
      ctl.abort()
      throw new DOMException('aborted', signal?.aborted ? 'AbortError' : 'Error')
    })
    const r = await settle(checkStreamable([topic(1)], { fetchPost, store: memoryStore(), signal: ctl.signal }))
    expect(fetchPost.mock.calls[0][1]).toBe(ctl.signal)
    expect(r.stoppedBecause).toBe('cancelled')
  })

  it('a cancelled check keeps what it found', async () => {
    const store = memoryStore()
    const ctl = new AbortController()
    const fetchPost = vi.fn(async () => post(YES))
    const run = checkStreamable([topic(1), topic(2), topic(3)], { fetchPost, store, signal: ctl.signal, onProgress: () => ctl.abort() })
    const r = await settle(run)
    expect(fetchPost).toHaveBeenCalledTimes(1)
    expect(r).toMatchObject({ checked: 1, streamable: 1, left: 2, stoppedBecause: 'cancelled' })
    expect(streamableOf(store.rows.get(1)!)).toBe(true)
    expect(store.rows.has(2)).toBe(false)
  })

  it('never checks more than the cap', async () => {
    const fetchPost = vi.fn(async () => post(NO))
    const many = Array.from({ length: STREAM_CHECK_MAX + 5 }, (_, i) => topic(i + 1))
    const r = await settle(checkStreamable(many, { fetchPost, store: memoryStore() }))
    expect(fetchPost).toHaveBeenCalledTimes(STREAM_CHECK_MAX)
    expect(r).toMatchObject({ checked: STREAM_CHECK_MAX, left: 5, stoppedBecause: 'done' })
  })

  it('a post with a streamable link marks the topic streamable', async () => {
    const store = memoryStore()
    await settle(checkStreamable([topic(1)], { fetchPost: async () => post(YES), store }))
    expect(streamableOf(store.rows.get(1)!)).toBe(true)
  })

  it('a post without one marks it not streamable', async () => {
    const store = memoryStore()
    await settle(checkStreamable([topic(1)], { fetchPost: async () => post(NO), store }))
    expect(streamableOf(store.rows.get(1)!)).toBe(false)
  })

  it('a topic without a post id is skipped', async () => {
    const fetchPost = vi.fn(async () => post(NO))
    const bare = topic(1)
    delete bare.firstPostId
    const r = await settle(checkStreamable([bare], { fetchPost, store: memoryStore() }))
    expect(fetchPost).not.toHaveBeenCalled()
    expect(r).toMatchObject({ checked: 0, left: 0 })
  })
})

describe('useStreamCheck', () => {
  const candidates = (n: number) => Array.from({ length: n }, (_, i) => topic(i + 1))

  it('reads the filter index again once at the end, not after every topic', async () => {
    const check = useStreamCheck({ candidates: () => candidates(4), fetchPost: async () => post(NO), signedIn: () => true })
    await settle(check.run())
    expect(check.result.value).toMatchObject({ checked: 4, stoppedBecause: 'done' })
    expect(loadFilterIndex).toHaveBeenCalledTimes(1)
  })

  it('a store that cannot be written ends the run with a failed result instead of throwing', async () => {
    db.failWrites = true
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const check = useStreamCheck({ candidates: () => candidates(2), fetchPost: async () => post(NO), signedIn: () => true })
    await settle(check.run())
    expect(check.running.value).toBe(false)
    expect(check.result.value).toMatchObject({ checked: 0, stoppedBecause: 'failed' })
    expect(loadFilterIndex).toHaveBeenCalledTimes(1)
  })

  it('names what went wrong when a read failed', () => {
    const r = { checked: 1, streamable: 0, left: 1, stoppedBecause: 'failed' as const, detail: 'HTTP 500', retryAfter: null }
    expect(checkSummary(r)).toBe('0 of 1 checked are streamable. A read failed (HTTP 500): stopped.')
  })
})

describe('the first post id', () => {
  it('comes from the list and survives a later list that lacks it', () => {
    const a = topicRecord({ id: 1, title: 'x', topic_post_id: 77 })!
    expect(a.firstPostId).toBe(77)
    const b = topicRecord({ id: 1, title: 'x' })!
    expect(b.firstPostId).toBeUndefined()
    expect(mergeRecord(a, b).firstPostId).toBe(77)
  })
})

describe('streamable only with nothing checked', () => {
  const on = { ...noFilters(), streamableOnly: true, includeUnchecked: false }
  it('shows the unchecked topics by default, so there is something to discover', () => {
    expect(emptyReason([topic(1), topic(2)], { ...noFilters(), streamableOnly: true })).toBe('')
  })

  it('says to press Check', () => {
    const list = [topic(1), topic(2)]
    expect(checkableTopics(list, on)).toHaveLength(2)
    expect(emptyReason(list, on)).toBe('None of the 2 listed topics have been checked yet. Press Check 2 topics.')
  })
})
