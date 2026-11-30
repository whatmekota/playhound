import type { TopicRecord, TopicStore } from '~/lib/topicIndex'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { facetCounts, filterTopics, noFilters, parseFilters } from '~/lib/topicFilters'
import { indexTopics, markSeen } from '~/lib/topicIndex'
import { isUpdated, sortWishlist, starTargetId, updatedReason } from '~/lib/wishlistView'

// The index persists to IndexedDB, which jsdom does not have; a Map stands in.
const rows = new Map<number, any>()
vi.mock('~/lib/idb', () => ({
  topicDb: {
    getMany: async (ids: number[]) => ids.map(id => rows.get(id)),
    putMany: async (rs: any[]) => { rs.forEach(r => rows.set(r.id, structuredClone(r))) },
    all: async () => [...rows.values()],
  },
}))

function memoryStore(): TopicStore {
  const m = new Map<number, TopicRecord>()
  return {
    getMany: async ids => ids.map(id => m.get(id)),
    putMany: async (rs) => { rs.forEach(r => m.set(r.id, structuredClone(r))) },
    all: async () => [...m.values()],
  }
}

const topic = (id: number, o: Record<string, unknown> = {}) => ({ id, title: `Topic ${id}`, slug: 's', tags: ['solo'], category_id: 10, created_at: '2026-01-01T00:00:00Z', last_posted_at: '2026-01-02T00:00:00Z', ...o })
function rec(id: number, o: Partial<TopicRecord> = {}): TopicRecord {
  return {
    id,
    slug: 's',
    title: `t${id}`,
    tags: [],
    category: 10,
    creator: null,
    created: '',
    lastPosted: '',
    likeCount: null,
    views: null,
    image: null,
    seenAt: null,
    hidden: false,
    props: {},
    ...o,
  }
}
const withStatus = (...status: ReturnType<typeof noFilters>['status']) => ({ ...noFilters(), status })

describe('wishlist chip', () => {
  let m: typeof import('~/composables/useTopicFilters')
  let saved: typeof import('~/composables/useSavedPosts')

  beforeEach(async () => {
    rows.clear()
    localStorage.clear()
    vi.resetModules()
    saved = await import('~/composables/useSavedPosts')
    m = await import('~/composables/useTopicFilters')
  })

  it('the wishlist chip shows only starred topics', () => {
    const list = [topic(1), topic(2), topic(3)]
    saved.toggleSaved({ ...list[1], image_url: null })
    const f = m.useTopicFilters(() => list)
    expect(f.shown.value.map(t => t.id)).toEqual([1, 2, 3])
    f.toggle('status', 'wishlist')
    expect(f.shown.value.map(t => t.id)).toEqual([2])
    expect(f.facets('status').find(x => x.value === 'wishlist')).toMatchObject({ label: 'Saved', count: 1 })
    // It combines with the other fields by AND.
    f.toggle('tags', 'duo')
    expect(f.shown.value).toEqual([])
  })

  it('a hidden topic stays on the wishlist and is marked hidden', () => {
    const records = [rec(1, { hidden: true, wishlisted: true }), rec(2, { hidden: true }), rec(3, { wishlisted: true })]
    expect(filterTopics(records, noFilters()).map(r => r.id)).toEqual([3])
    const shown = filterTopics(records, withStatus('wishlist'))
    expect(shown.map(r => r.id)).toEqual([1, 3])
    expect(shown[0].hidden).toBe(true)
    expect(facetCounts(records, noFilters(), 'status').find(x => x.value === 'wishlist')?.count).toBe(2)
    expect(facetCounts(records, noFilters(), 'status').find(x => x.value === 'unseen')?.count).toBe(1)
  })
})

describe('wishlist order', () => {
  const items = [
    { id: 1, title: 'Bravo', created_at: '2026-03-01T00:00:00Z' },
    { id: 2, title: 'alpha', created_at: '2026-01-01T00:00:00Z' },
    { id: 3, title: 'Charlie', created_at: '2026-02-01T00:00:00Z' },
  ]
  const meta = (id: number) => ({ 1: { lastPosted: '2026-03-02T00:00:00Z', savedAt: 5 }, 2: { lastPosted: '2026-04-01T00:00:00Z', savedAt: 9 }, 3: { savedAt: 1 } })[id as 1 | 2 | 3]

  it('wishlist sorts by last activity by default', () => {
    // Topic 3 has no last post in the index: its creation date stands in.
    expect(sortWishlist(items, undefined, meta).map(t => t.id)).toEqual([2, 1, 3])
  })

  it('wishlist sorts by recently added, title and created', () => {
    expect(sortWishlist(items, 'added', meta).map(t => t.id)).toEqual([2, 1, 3])
    expect(sortWishlist(items, 'title', meta).map(t => t.id)).toEqual([2, 1, 3])
    expect(sortWishlist(items, 'created', meta).map(t => t.id)).toEqual([1, 3, 2])
    expect(sortWishlist([...items, { id: 9, title: 'x', created_at: items[0].created_at }], 'created', meta).map(t => t.id)).toEqual([9, 1, 3, 2])
  })
})

describe('updated since last seen', () => {
  it('a topic with new posts since last seen is marked updated', async () => {
    const store = memoryStore()
    await indexTopics([topic(1), topic(2)], [], store)
    await markSeen(topic(1), store, 100)
    await markSeen(topic(2), store, 100)
    expect((await store.all()).some(isUpdated)).toBe(false)
    // A later list shows a new post on 1 and a new title on 2.
    await indexTopics([topic(1, { last_posted_at: '2026-02-01T00:00:00Z' }), topic(2, { title: 'Topic 2 v2' })], [], store)
    const [a, b] = await store.getMany([1, 2])
    expect(updatedReason(a!)).toBe('new posts')
    expect(updatedReason(b!)).toBe('title changed')
    expect(filterTopics([a!, b!], withStatus('updated')).map(r => r.id)).toEqual([1, 2])
  })

  it('a topic never opened is never marked updated', async () => {
    const store = memoryStore()
    await indexTopics([topic(1)], [], store)
    await indexTopics([topic(1, { last_posted_at: '2027-01-01T00:00:00Z', title: 'new' })], [], store)
    expect(isUpdated((await store.getMany([1]))[0]!)).toBe(false)
  })

  it('a change of tags is told with what was added and removed', async () => {
    const store = memoryStore()
    await indexTopics([topic(1, { tags: ['solo', 'slow'] })], [], store)
    await markSeen(topic(1, { tags: ['solo', 'slow'] }), store, 1)
    await indexTopics([topic(1, { tags: ['solo', 'vr'] })], [], store)
    expect(updatedReason((await store.getMany([1]))[0]!)).toBe('tags changed: +vr −slow')
  })

  it('opening an updated topic clears the marker', async () => {
    const store = memoryStore()
    const newer = topic(1, { last_posted_at: '2026-02-01T00:00:00Z' })
    await indexTopics([topic(1)], [], store)
    await markSeen(topic(1), store, 100)
    await indexTopics([newer], [], store)
    expect(isUpdated((await store.getMany([1]))[0]!)).toBe(true)
    await markSeen(newer, store, 200)
    const [r] = await store.getMany([1])
    expect(isUpdated(r!)).toBe(false)
    // The first open stays the first open.
    expect(r!.seenAt).toBe(100)
  })

  it('the Updated chip is kept by a saved view', () => {
    expect(parseFilters({ status: ['updated', 'wishlist', 'bogus'] }).status).toEqual(['updated', 'wishlist'])
  })
})

describe('the w key', () => {
  const key = (target: unknown, o: Record<string, unknown> = {}) => ({ key: 'w', target, ...o })
  const el = (tag: string) => document.body.appendChild(document.createElement(tag))

  it('w toggles the star but not while typing', async () => {
    vi.resetModules()
    localStorage.clear()
    const { isSaved, toggleSaved } = await import('~/composables/useSavedPosts')
    const card = el('button')
    card.dataset.topicId = '7'
    const input = el('input')
    const press = (e: ReturnType<typeof key>, openId: number | null = null) => {
      const id = starTargetId(e, openId)
      if (id !== null)
        toggleSaved({ id, slug: 's', title: 't', image_url: null, tags: [], created_at: '', category_id: 10 })
    }
    // On a card it stars that card, and again unstars it.
    press(key(card))
    expect(isSaved(7)).toBe(true)
    press(key(card))
    expect(isSaved(7)).toBe(false)
    // With the sheet open and nothing focused it stars the open topic.
    press(key(document.body), 8)
    expect(isSaved(8)).toBe(true)
    // Not while typing, with a modifier, or held down.
    press(key(input), 9)
    press(key(card, { ctrlKey: true }))
    press(key(card, { repeat: true }))
    press({ key: 'x', target: card })
    expect(isSaved(9)).toBe(false)
    expect(isSaved(7)).toBe(false)
  })
})
