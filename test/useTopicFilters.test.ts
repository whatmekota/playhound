import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

// The index persists to IndexedDB, which jsdom does not have; a Map stands in.
const rows = new Map<number, any>()
vi.mock('~/lib/idb', () => ({
  topicDb: {
    getMany: async (ids: number[]) => ids.map(id => rows.get(id)),
    putMany: async (rs: any[]) => { rs.forEach(r => rows.set(r.id, structuredClone(r))) },
    all: async () => [...rows.values()],
  },
}))

const t1 = { id: 1, title: '[VR] Slow tease', slug: 's', tags: ['solo'], category_id: 10, creator: 'Ann' }
const t2 = { id: 2, title: 'Fast pack', slug: 'f', tags: ['vr'], category_id: 11, creator: 'Bob' }
const t3 = { id: 3, title: 'Not indexed yet', slug: 'n', tags: ['solo'], category_id: 10, creator: 'Ann' }

let m: typeof import('~/composables/useTopicFilters')

// Each test gets a fresh module because the selection is module state.
beforeEach(async () => {
  rows.clear()
  localStorage.clear()
  vi.resetModules()
  const { indexTopics, markSeen } = await import('~/lib/topicIndex')
  m = await import('~/composables/useTopicFilters')
  await indexTopics([t1, t2])
  await markSeen(t2)
  await m.loadFilterIndex()
})

describe('useTopicFilters', () => {
  it('offers authors from the whole index, not only the list on screen', () => {
    // The list holds only t3 (not indexed yet); the index holds Ann's and Bob's posts.
    const f = m.useTopicFilters(() => [t3])
    expect(f.facets('creators').map(x => x.label)).toEqual(['Ann'])
    expect(f.facetsEverywhere('creators').map(x => [x.label, x.count])).toEqual([['Ann', 1], ['Bob', 1]])
  })

  it('shows the list as it is while no filter is on', () => {
    const f = m.useTopicFilters(() => [t1, t2, t3])
    expect(f.shown.value.map(t => t.id)).toEqual([1, 2, 3])
    expect(f.reason.value).toBe('')
  })

  it('filters the shown list by what the index knows, and by the item itself when it is not indexed', () => {
    const f = m.useTopicFilters(() => [t1, t2, t3])
    f.toggle('status', 'unseen')
    expect(f.shown.value.map(t => t.id)).toEqual([1, 3])
    f.toggle('creators', 'ann')
    f.toggle('formats', 'vr')
    // t3 has no known format; include-unknown is on by default.
    expect(f.shown.value.map(t => t.id)).toEqual([1, 3])
    f.setUnknown('formats', false)
    expect(f.shown.value.map(t => t.id)).toEqual([1])
  })

  it('filters by what the user liked, as a list said or as liked in the app', async () => {
    const { indexTopics } = await import('~/lib/topicIndex')
    await indexTopics([{ ...t1, liked: true }])
    // A source that does not say (a search, or a list read signed out) keeps what is known.
    await indexTopics([t1])
    await indexTopics([{ ...t1, liked: null, topic_post_liked: false }])
    // Liking only a reply is not liking the post.
    await indexTopics([{ ...t3, id: 4, liked: true, topic_post_liked: false }])
    expect(rows.get(4).liked).toBe(false)
    await m.loadFilterIndex()
    const f = m.useTopicFilters(() => [t1, t2, t3])
    f.toggle('liked', 'not liked')
    expect(f.shown.value.map(t => t.id)).toEqual([2, 3])
    await m.markLiked(2, true)
    expect(f.shown.value.map(t => t.id)).toEqual([3])
    await m.markLiked(1, false)
    expect(f.shown.value.map(t => t.id)).toEqual([1, 3])
  })

  it('clear filters brings the full list back', async () => {
    const f = m.useTopicFilters(() => [t1, t2])
    f.toggle('tags', 'solo')
    expect(f.shown.value.map(t => t.id)).toEqual([1])
    f.clear()
    await nextTick()
    expect(f.shown.value.map(t => t.id)).toEqual([1, 2])
    expect(f.active.value).toEqual([])
  })

  it('the selection is kept for the next start', async () => {
    m.useTopicFilters(() => [t1]).toggle('tags', 'solo')
    await nextTick()
    vi.resetModules()
    const again = await import('~/composables/useTopicFilters')
    expect(again.useTopicFilters(() => [t1, t2]).filters.value.tags).toEqual(['solo'])
  })

  it('an empty result gives the reason', () => {
    const f = m.useTopicFilters(() => [t1, t2])
    f.toggle('creators', 'bob')
    f.toggle('tags', 'solo')
    expect(f.shown.value).toEqual([])
    expect(f.reason.value).toContain('Without')
  })
})

describe('the topic index', () => {
  it('reading some topics again leaves the rest as they were', async () => {
    const { markSeen } = await import('~/lib/topicIndex')
    await markSeen(t1)
    rows.set(2, { ...rows.get(2), hidden: true })
    await m.loadFilterIndex([1])
    expect(m.indexRecord(1)?.seenAt).toBeTypeOf('number')
    expect(m.indexRecord(2)?.hidden).toBe(false)
    await m.loadFilterIndex()
    expect(m.indexRecord(2)?.hidden).toBe(true)
  })

  it('a count is worked out once until the filters or the list change', () => {
    const f = m.useTopicFilters(() => [t1, t2])
    expect(f.facets('tags')).toBe(f.facets('tags'))
    const before = f.facets('tags')
    f.toggle('creators', 'ann')
    expect(f.facets('tags')).not.toBe(before)
  })

  it('a list of what the user kept keeps its hidden topics under a filter', async () => {
    const { setHidden } = await import('~/lib/topicIndex')
    await setHidden(t1, true)
    await m.loadFilterIndex()
    const kept = m.useTopicFilters(() => [t1, t2], null, () => true, () => true)
    const other = m.useTopicFilters(() => [t1, t2])
    kept.toggle('tags', 'solo')
    expect(kept.shown.value.map(t => t.id)).toEqual([1])
    expect(other.shown.value.map(t => t.id)).toEqual([])
  })
})

describe('the New toggle', () => {
  const SINCE = Date.parse('2026-11-01T00:00:00Z')
  const n1 = { id: 11, title: 'Fresh one', slug: 'a', tags: [], category_id: 10, creator: 'Ann', created_at: '2026-11-20T10:00:00Z' }
  const n2 = { id: 12, title: 'Old one', slug: 'b', tags: [], category_id: 10, creator: 'Ann', created_at: '2026-10-01T10:00:00Z' }

  it('a seen topic leaves new', async () => {
    const { indexTopics, markSeen } = await import('~/lib/topicIndex')
    await indexTopics([n1, n2])
    await m.loadFilterIndex()
    const f = m.useTopicFilters(() => [n1, n2], SINCE)
    f.setNew(true)
    expect(f.shown.value.map(t => t.id)).toEqual([11])
    await markSeen(n1)
    await m.loadFilterIndex()
    expect(f.shown.value).toEqual([])
    f.setNew(false)
    expect(f.shown.value.map(t => t.id)).toEqual([11, 12])
  })

  it('the choice persists', async () => {
    m.useTopicFilters(() => [n1], SINCE).setNew(true)
    await nextTick()
    vi.resetModules()
    const again = await import('~/composables/useTopicFilters')
    expect(again.useTopicFilters(() => [n1, n2], SINCE).filters.value.onlyNew).toBe(true)
  })

  it('opening a post marks it checked, and streamable only follows', async () => {
    const { indexPost } = await import('~/lib/topicIndex')
    const f = m.useTopicFilters(() => [t1, t2])
    f.setStreamableOnly(true)
    // Unchecked topics are included by default, so there is something to discover.
    expect(f.shown.value.map(t => t.id)).toEqual([1, 2])
    f.setIncludeUnchecked(false)
    expect(f.shown.value).toEqual([])
    expect(f.unchecked.value).toBe(2)
    await indexPost(t1, 'text', undefined, ['https://gofile.io/d/abc'])
    await m.loadFilterIndex()
    expect(f.shown.value.map(t => t.id)).toEqual([1])
    expect(f.unchecked.value).toBe(1)
    f.setIncludeUnchecked(true)
    expect(f.shown.value.map(t => t.id)).toEqual([1, 2])
  })

  it('script only shows the checked posts with no streamable video, and switches streamable only off', async () => {
    const { indexPost } = await import('~/lib/topicIndex')
    const f = m.useTopicFilters(() => [t1, t2])
    f.setStreamableOnly(true)
    f.setScriptOnly(true)
    expect(f.filters.value).toMatchObject({ scriptOnly: true, streamableOnly: false })
    f.setIncludeUnchecked(false)
    await indexPost(t1, 'text', undefined, ['https://gofile.io/d/abc'])
    await indexPost(t2, 'text', undefined, ['https://example.com/scripts.zip'])
    await m.loadFilterIndex()
    expect(f.shown.value.map(t => t.id)).toEqual([2])
    f.setVideo('streamable')
    expect(f.shown.value.map(t => t.id)).toEqual([1])
    f.setVideo('any')
    expect(f.active.value).toEqual([])
  })
})

describe('opening a topic', () => {
  const SINCE = Date.parse('2026-11-01T00:00:00Z')
  const n1 = { id: 21, title: 'Fresh one', slug: 'a', tags: [], category_id: 10, creator: 'Ann', created_at: '2026-11-20T10:00:00Z', last_posted_at: '2026-11-20T10:00:00Z' }
  const n2 = { id: 22, title: 'Other fresh one', slug: 'b', tags: [], category_id: 10, creator: 'Ann', created_at: '2026-11-21T10:00:00Z', last_posted_at: '2026-11-21T10:00:00Z' }
  const ids = (f: ReturnType<typeof m.useTopicFilters>) => f.shown.value.map(t => t.id)

  async function setup() {
    const { indexTopics } = await import('~/lib/topicIndex')
    await indexTopics([n1, n2])
    await m.loadFilterIndex()
    return m.useTopicFilters(() => [n1, n2], SINCE)
  }

  it('an opened topic stays in New by default', async () => {
    const f = await setup()
    f.setNew(true)
    await m.markOpened(n1)
    expect(ids(f)).toEqual([21, 22])
  })

  it('an opened topic stays in Unseen by default', async () => {
    const f = await setup()
    f.toggle('status', 'unseen')
    await m.markOpened(n1)
    expect(ids(f)).toEqual([21, 22])
  })

  it('an opened topic stays in Updated by default', async () => {
    const { indexTopics, markSeen } = await import('~/lib/topicIndex')
    await indexTopics([n1, n2])
    await markSeen(n1)
    const posted = { ...n1, last_posted_at: '2026-11-25T10:00:00Z' }
    await indexTopics([posted, n2])
    await m.loadFilterIndex()
    const f = m.useTopicFilters(() => [posted, n2], SINCE)
    f.toggle('status', 'updated')
    expect(ids(f)).toEqual([21])
    await m.markOpened(posted)
    expect(ids(f)).toEqual([21])
    expect(m.indexRecord(21)).toMatchObject({ lastSeen: { lastPosted: '2026-11-20T10:00:00Z' } })
  })

  it('with the option on an opened topic leaves New', async () => {
    const f = await setup()
    f.setNew(true)
    f.setOpenedLeave(true)
    await m.markOpened(n1)
    expect(ids(f)).toEqual([22])
    f.setOpenedLeave(false)
    expect(ids(f)).toEqual([21, 22])
  })

  it('the option persists', async () => {
    m.useTopicFilters(() => []).setOpenedLeave(true)
    await nextTick()
    vi.resetModules()
    const again = await import('~/composables/useTopicFilters')
    expect(again.useTopicFilters(() => []).openedLeave.value).toBe(true)
  })

  it('the index still records the topic as seen', async () => {
    await setup()
    await m.markOpened(n1)
    expect(rows.get(21).seenAt).toBeTypeOf('number')
    expect(rows.get(21).lastSeen).toBeTruthy()
    expect(rows.get(22).seenAt).toBeNull()
  })
})
