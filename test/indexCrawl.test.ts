import { afterEach, describe, expect, it, vi } from 'vitest'
import { FORUM_READ_GAP_MS, INDEX_PAGES_MAX } from '~/lib/eroscripts'
import { crawlPages, crawlSummary } from '~/lib/indexCrawl'

function page(more = true, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify({ topic_list: { topics: [{ id: 1 }, { id: 2 }], more_topics_url: more ? '/latest?page=1' : undefined } }), { status, headers })
}
const take = (more = true) => vi.fn(async () => ({ topics: 2, more }))

afterEach(() => vi.useRealTimers())

describe('index crawl', () => {
  it('reads at most INDEX_PAGES_MAX pages in one call, one after the other, and says where to continue', async () => {
    const order: string[] = []
    let open = 0
    const fetchPage = vi.fn(async (p: number) => {
      order.push(`start ${p}`)
      open++
      expect(open).toBe(1)
      await Promise.resolve()
      open--
      return page()
    })
    const r = await crawlPages({ from: 3, fetchPage, take: take(), gapMs: 0 })
    expect(fetchPage).toHaveBeenCalledTimes(INDEX_PAGES_MAX)
    expect(order[0]).toBe('start 3')
    expect(r).toMatchObject({ pages: INDEX_PAGES_MAX, topics: INDEX_PAGES_MAX * 2, next: 3 + INDEX_PAGES_MAX, stoppedBecause: 'done' })
  })

  it('never asks for more pages than the cap, however many are wanted', async () => {
    const fetchPage = vi.fn(async () => page())
    await crawlPages({ from: 0, fetchPage, take: take(), gapMs: 0, maxPages: 500 })
    expect(fetchPage).toHaveBeenCalledTimes(INDEX_PAGES_MAX)
  })

  it('leaves FORUM_READ_GAP_MS between two reads', async () => {
    vi.useFakeTimers()
    const fetchPage = vi.fn(async () => page())
    const run = crawlPages({ from: 0, fetchPage, take: take(), maxPages: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchPage).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(FORUM_READ_GAP_MS - 1)
    expect(fetchPage).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchPage).toHaveBeenCalledTimes(2)
    await run
  })

  it('stops at the last page and does not ask past it', async () => {
    const fetchPage = vi.fn(async () => page(false))
    const r = await crawlPages({ from: 0, fetchPage, take: take(false), gapMs: 0 })
    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(r).toMatchObject({ pages: 1, stoppedBecause: 'end', next: 1 })
  })

  it('stops on a 429 with the wait the forum gave, without retrying', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '41' } }))
    const r = await crawlPages({ from: 0, fetchPage, take: take(), gapMs: 0 })
    expect(fetchPage).toHaveBeenCalledTimes(2)
    expect(r).toMatchObject({ pages: 1, next: 1, stoppedBecause: 'rate-limited', retryAfter: 41 })
  })

  it('waits a minute when a 429 names no time', async () => {
    const r = await crawlPages({ from: 0, fetchPage: async () => new Response('', { status: 429 }), take: take(), gapMs: 0 })
    expect(r.retryAfter).toBe(60)
  })

  it('stops as signed out on 401, 403 and the 404 the forum gives a logged-out visitor', async () => {
    for (const status of [401, 403, 404]) {
      const r = await crawlPages({ from: 0, fetchPage: async () => new Response('', { status }), take: take(), gapMs: 0 })
      expect(r.stoppedBecause).toBe('signed-out')
    }
  })

  it('stops on any other error and names it', async () => {
    const r = await crawlPages({ from: 0, fetchPage: async () => new Response('', { status: 500 }), take: take(), gapMs: 0 })
    expect(r).toMatchObject({ stoppedBecause: 'failed', detail: 'HTTP 500', pages: 0 })
  })

  it('stops on a network error and on an answer that is not JSON', async () => {
    expect((await crawlPages({ from: 0, fetchPage: async () => { throw new TypeError('x') }, take: take(), gapMs: 0 })).detail).toBe('network error')
    expect((await crawlPages({ from: 0, fetchPage: async () => new Response('<html>'), take: take(), gapMs: 0 })).detail).toBe('unreadable response')
  })

  it('stops, keeping the pages before it, when the topics cannot be stored', async () => {
    const t = vi.fn().mockResolvedValueOnce({ topics: 2, more: true }).mockRejectedValueOnce(new Error('quota'))
    const r = await crawlPages({ from: 0, fetchPage: async () => page(), take: t, gapMs: 0 })
    expect(r).toMatchObject({ pages: 1, topics: 2, next: 1, stoppedBecause: 'failed', detail: 'could not save the topics' })
  })

  it('stops when cancelled, before the next read', async () => {
    const abort = new AbortController()
    const fetchPage = vi.fn(async () => page())
    const r = await crawlPages({ from: 0, fetchPage, take: vi.fn(async () => { abort.abort(); return { topics: 2, more: true } }), gapMs: 0, signal: abort.signal })
    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(r.stoppedBecause).toBe('cancelled')
  })

  it('reports progress after each page', async () => {
    const seen: number[] = []
    await crawlPages({ from: 0, fetchPage: async () => page(), take: take(), gapMs: 0, maxPages: 3, onProgress: p => seen.push(p.done) })
    expect(seen).toEqual([1, 2, 3])
  })

  it('writes a line for every way it can stop', () => {
    const base = { pages: 2, topics: 60, next: 2, detail: null, retryAfter: null }
    expect(crawlSummary({ ...base, stoppedBecause: 'done' })).toBe('Indexed 60 topics from 2 pages.')
    expect(crawlSummary({ ...base, stoppedBecause: 'end' })).toContain('last page')
    expect(crawlSummary({ ...base, stoppedBecause: 'rate-limited', retryAfter: 30 })).toContain('30s')
    expect(crawlSummary({ ...base, stoppedBecause: 'failed', detail: 'HTTP 500' })).toContain('HTTP 500')
    expect(crawlSummary({ ...base, stoppedBecause: 'cancelled' })).toMatch(/^Stopped/)
    expect(crawlSummary({ ...base, stoppedBecause: 'signed-out' })).toContain('signed out')
  })
})
