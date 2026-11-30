import type { TopicRecord } from '~/lib/topicIndex'
import { describe, expect, it } from 'vitest'
import { allList, matchesQuery, mergeAllItem } from '~/lib/allTopics'

function rec(id: number, o: Partial<TopicRecord> = {}): TopicRecord {
  return { id, slug: `s${id}`, title: `Topic ${id}`, tags: [], category: 12, creator: null, created: '', lastPosted: '', likeCount: null, views: null, image: null, seenAt: null, hidden: false, props: {}, ...o }
}
const ids = (xs: { id: number }[]) => xs.map(x => x.id)

describe('all topics', () => {
  it('lists every topic of the index in the shape the lists draw', () => {
    const [item] = allList([rec(5, { title: 'Hello', creator: 'ann', tags: ['vr'], likeCount: 3, views: 9, image: 'https://x/y.jpg', created: '2025-01-01T00:00:00Z', lastPosted: '2025-02-01T00:00:00Z', category: 14 })], { query: '', sort: 'activity' })
    expect(item).toEqual({ id: 5, slug: 's5', title: 'Hello', views: 9, like_count: 3, created_at: '2025-01-01T00:00:00Z', last_posted_at: '2025-02-01T00:00:00Z', category_id: 14, tags: ['vr'], image_url: 'https://x/y.jpg', creator: 'ann' })
  })

  it('orders by last activity, newest first, by default', () => {
    const list = allList([rec(1, { lastPosted: '2025-01-01T00:00:00Z' }), rec(2, { lastPosted: '2025-03-01T00:00:00Z' }), rec(3, { lastPosted: '2025-02-01T00:00:00Z' })], { query: '', sort: 'activity' })
    expect(ids(list)).toEqual([2, 3, 1])
  })

  it('orders by when the topic was made, by likes and by views', () => {
    const rs = [rec(1, { created: '2025-01-01T00:00:00Z', likeCount: 5, views: 10 }), rec(2, { created: '2025-03-01T00:00:00Z', likeCount: 50, views: 1 }), rec(3, { created: '2025-02-01T00:00:00Z', likeCount: null, views: 99 })]
    expect(ids(allList(rs, { query: '', sort: 'newest' }))).toEqual([2, 3, 1])
    expect(ids(allList(rs, { query: '', sort: 'likes' }))).toEqual([2, 1, 3])
    expect(ids(allList(rs, { query: '', sort: 'views' }))).toEqual([3, 1, 2])
  })

  it('puts topics without a time or a count last, and keeps ties in a fixed order', () => {
    const list = allList([rec(1), rec(2), rec(3, { lastPosted: '2025-01-01T00:00:00Z' })], { query: '', sort: 'activity' })
    expect(ids(list)).toEqual([3, 2, 1])
  })

  it('finds a topic by words of its title, creator or tags, all of them, in any case', () => {
    const r = rec(1, { title: 'Slow Burn', creator: 'Blue_Fox', tags: ['multi-axis', 'vr'] })
    expect(matchesQuery(r, 'slow')).toBe(true)
    expect(matchesQuery(r, 'BLUE_fox')).toBe(true)
    expect(matchesQuery(r, 'burn vr')).toBe(true)
    expect(matchesQuery(r, 'burn pov')).toBe(false)
    expect(matchesQuery(r, '   ')).toBe(true)
  })

  it('narrows the list to what the search finds', () => {
    const list = allList([rec(1, { title: 'Alpha' }), rec(2, { title: 'Beta' })], { query: 'beta', sort: 'activity' })
    expect(ids(list)).toEqual([2])
  })

  it('keeps a cover, counts and creator an item lacks from the one shown before', () => {
    const fresh = allList([rec(1)], { query: '', sort: 'activity' })[0]!
    const merged = mergeAllItem(fresh, { image_url: 'https://x/c.jpg', like_count: 7, views: 70, creator: 'ann' })
    expect(merged).toMatchObject({ image_url: 'https://x/c.jpg', like_count: 7, views: 70, creator: 'ann' })
    expect(mergeAllItem({ ...fresh, like_count: 1 }, { like_count: 7 }).like_count).toBe(1)
  })
})
