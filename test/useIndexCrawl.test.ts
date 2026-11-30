import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INDEX_PAGES_MAX } from '~/lib/eroscripts'
import { KEYS } from '~/lib/persist'

// The index lives in IndexedDB, which jsdom does not have; the crawl only reads it again at the end.
vi.mock('~/lib/idb', () => ({ topicDb: { getMany: async () => [], putMany: async () => {}, all: async () => [] } }))

const page = () => new Response(JSON.stringify({ topic_list: { topics: [{ id: 1 }], more_topics_url: '/latest?page=1' } }))

/** A fresh module each time: the cursor is read from storage when the module loads, as at app start. */
async function load(fetchPage: (p: number) => Promise<Response>) {
  vi.resetModules()
  const { useIndexCrawl } = await import('~/composables/useIndexCrawl')
  const take = vi.fn(async () => ({ topics: 1, more: true }))
  return { crawl: useIndexCrawl({ base: () => '/c/free', fetchPage: async p => fetchPage(p), take, gapMs: 0 }), take }
}

beforeEach(() => localStorage.clear())
afterEach(() => vi.useRealTimers())

describe('load older topics (composable)', () => {
  it('continues from the page it stopped at, also after the app was restarted', async () => {
    const first = vi.fn(async () => page())
    await (await load(first)).crawl.run()
    expect(first.mock.calls.map(c => c[0])).toEqual([0, 1, 2, 3, 4])

    // The saved position is real JSON, not "[object Object]".
    expect(JSON.parse(localStorage.getItem(KEYS.esCrawl.key)!)).toEqual({ base: '/c/free', page: INDEX_PAGES_MAX })

    const second = vi.fn(async () => page())
    await (await load(second)).crawl.run()
    expect(second.mock.calls[0]![0]).toBe(INDEX_PAGES_MAX)
  })

  it('starts at the newest when the list is a different one', async () => {
    localStorage.setItem(KEYS.esCrawl.key, JSON.stringify({ base: '/c/paid', page: 40 }))
    const fetchPage = vi.fn(async () => page())
    await (await load(fetchPage)).crawl.run()
    expect(fetchPage.mock.calls[0]![0]).toBe(0)
  })

  it('starts at the newest when the stored position is damaged', async () => {
    for (const bad of ['[object Object]', '{"base":"/c/free","page":-3}', '{"base":"/c/free","page":"x"}', 'null']) {
      localStorage.setItem(KEYS.esCrawl.key, bad)
      const fetchPage = vi.fn(async () => page())
      await (await load(fetchPage)).crawl.run()
      expect(fetchPage.mock.calls[0]![0]).toBe(0)
    }
  })

  it('goes back to the newest after the last page, to pick up what was posted since', async () => {
    const end = new Response(JSON.stringify({ topic_list: { topics: [{ id: 1 }] } }))
    const { crawl, take } = await load(async () => end)
    take.mockResolvedValue({ topics: 1, more: false })
    await crawl.run()
    expect(JSON.parse(localStorage.getItem(KEYS.esCrawl.key)!)).toEqual({ base: '/c/free', page: 0 })
  })

  it('keeps off the forum for as long as a 429 says, then allows a click again', async () => {
    vi.useFakeTimers()
    const fetchPage = vi.fn(async () => new Response('', { status: 429, headers: { 'retry-after': '30' } }))
    const { crawl } = await load(fetchPage)
    await crawl.run()
    expect(crawl.blocked.value).toBe(true)
    await crawl.run()
    expect(fetchPage).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(29_999)
    expect(crawl.blocked.value).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(crawl.blocked.value).toBe(false)
    await crawl.run()
    expect(fetchPage).toHaveBeenCalledTimes(2)
  })

  it('does not start a second run while one is going', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const fetchPage = vi.fn(async () => { await gate; return page() })
    const { crawl } = await load(fetchPage)
    const run = crawl.run()
    await crawl.run()
    expect(fetchPage).toHaveBeenCalledTimes(1)
    crawl.cancel()
    release()
    await run
    expect(crawl.result.value?.stoppedBecause).toBe('cancelled')
  })
})
