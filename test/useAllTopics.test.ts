import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

// The index persists to IndexedDB, which jsdom does not have; a Map stands in.
const rows = new Map<number, any>()
vi.mock('~/lib/idb', () => ({
  topicDb: {
    getMany: async (ids: number[]) => ids.map(id => rows.get(id)),
    putMany: async (rs: any[]) => { rs.forEach(r => rows.set(r.id, structuredClone(r))) },
    all: async () => [...rows.values()],
  },
}))

const topic = (id: number, o: Record<string, unknown> = {}) => ({ id, slug: `s${id}`, title: `Topic ${id}`, tags: ['vr'], category_id: 14, creator: 'ann', created_at: '2025-01-01T00:00:00Z', last_posted_at: `2025-01-0${id}T00:00:00Z`, like_count: id, views: 10 * id, ...o })

let mod: typeof import('~/composables/useAllTopics')
let filters: typeof import('~/composables/useTopicFilters')

beforeEach(async () => {
  rows.clear()
  localStorage.clear()
  vi.resetModules()
  const { indexTopics } = await import('~/lib/topicIndex')
  filters = await import('~/composables/useTopicFilters')
  mod = await import('~/composables/useAllTopics')
  await indexTopics([topic(1), topic(2, { title: 'Edging run' }), topic(3, { creator: 'bob' })])
  await filters.loadFilterIndex()
})

function make(o: { active?: boolean, query?: string, sort?: 'activity' | 'newest' | 'likes' | 'views' } = {}) {
  const active = ref(o.active ?? true)
  const query = ref(o.query ?? '')
  const sort = ref(o.sort ?? 'activity')
  const list = effectScope().run(() => mod.useAllTopics<{ id: number, title: string }>({ active: () => active.value, query: () => query.value, sort: () => sort.value }))!
  return { list, active, query, sort }
}

describe('all topics (composable)', () => {
  it('lists every indexed topic, the most recently active first', () => {
    expect(make().list.value.map(t => t.id)).toEqual([3, 2, 1])
  })

  it('does no work and lists nothing while another list is showing', () => {
    expect(make({ active: false }).list.value).toEqual([])
  })

  it('follows the search words and the order as they change', () => {
    const { list, query, sort } = make()
    query.value = 'edging'
    expect(list.value.map(t => t.id)).toEqual([2])
    query.value = ''
    sort.value = 'views'
    expect(list.value.map(t => t.id)).toEqual([3, 2, 1])
    sort.value = 'newest'
    expect(list.value).toHaveLength(3)
  })

  it('keeps one object per topic, so a post opened from the list is filled in place', () => {
    const { list, query } = make()
    const before = list.value.find(t => t.id === 2)!
    ;(before as any).likePost = 99
    query.value = 'ann'
    expect(list.value.find(t => t.id === 2)).toBe(before)
    expect((list.value.find(t => t.id === 2) as any).likePost).toBe(99)
  })

  it('picks up a topic the index learns of later', async () => {
    const { list } = make()
    expect(list.value).toHaveLength(3)
    const { indexTopics } = await import('~/lib/topicIndex')
    await indexTopics([topic(4)])
    await filters.loadFilterIndex([4])
    expect(list.value.map(t => t.id)).toContain(4)
    expect(filters.indexCount.value).toBe(4)
  })
})
