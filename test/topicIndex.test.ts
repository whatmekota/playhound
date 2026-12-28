import type { TopicRecord, TopicStore } from '~/lib/topicIndex'
import { describe, expect, it } from 'vitest'
import { normalizeTopic, restoreTopic } from '~/lib/idb'
import { indexPost, indexTopics, markSeen, mergeRecord, noteVideoCount, postVideoCount, setHidden, topicRecord } from '~/lib/topicIndex'
import latest from './fixtures/forum/latest.json'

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

const topics = latest.topic_list.topics
const users = latest.users

describe('topicRecord', () => {
  it('maps a forum list topic to an index record, creator from the users list', () => {
    const r = topicRecord(topics.find(t => t.id === 900), users)!
    expect(r).toMatchObject({
      id: 900,
      title: 'Fixture Script Alpha - Slow Teasing Edit',
      tags: ['solo', 'slow'],
      category: 10,
      creator: 'fixture_creator_a',
      likeCount: 4,
      views: 120,
      seenAt: null,
      hidden: false,
    })
    expect(r.created).toBe(topics.find(t => t.id === 900)!.created_at)
  })

  it('reads tags given as objects and skips what is not a titled topic', () => {
    expect(topicRecord({ id: 1, title: 'x', tags: [{ name: 'vr' }, 'pov'] })!.tags).toEqual(['vr', 'pov'])
    expect(topicRecord({ id: 1 })).toBeNull()
    expect(topicRecord({ title: 'x' })).toBeNull()
    expect(topicRecord(null)).toBeNull()
  })
})

describe('indexTopics', () => {
  it('stores every topic of a list page without a request', async () => {
    const store = memoryStore()
    await indexTopics(topics, users, store)
    expect([...store.rows.keys()].sort()).toEqual([900, 901, 902, 903])
  })

  it('keeps seen and hidden when a list shows the topic again', async () => {
    const store = memoryStore()
    await indexTopics(topics, users, store)
    await markSeen({ id: 900, title: 'x' }, store, 123)
    await setHidden({ id: 901, title: 'y' }, true, store)
    await indexTopics(topics, users, store)
    expect(store.rows.get(900)).toMatchObject({ seenAt: 123, title: 'Fixture Script Alpha - Slow Teasing Edit' })
    expect(store.rows.get(901)!.hidden).toBe(true)
  })

  it('does not blank what a list said with a bookmark that knows less', () => {
    const listed = topicRecord(topics.find(t => t.id === 900), users)!
    const bookmark = topicRecord({ id: 900, title: 'Alpha', slug: 'a', tags: [], category_id: 10, created_at: '', image_url: null, views: null, like_count: null, creator: null })!
    expect(mergeRecord(listed, bookmark)).toMatchObject({ title: 'Alpha', views: 120, likeCount: 4, creator: 'fixture_creator_a', created: listed.created })
  })

  it('leaves the store alone for a list with nothing in it', async () => {
    const store = memoryStore()
    await indexTopics([], users, store)
    expect(store.rows.size).toBe(0)
  })
})

describe('writes that overlap', () => {
  /** Reads and writes each take a turn of the event loop, as IndexedDB's do. */
  function slowStore() {
    const store = memoryStore()
    const later = () => new Promise(resolve => setTimeout(resolve, 0))
    return {
      ...store,
      getMany: async (ids: readonly number[]) => { await later(); return store.getMany(ids) },
      putMany: async (rs: readonly TopicRecord[]) => { await later(); return store.putMany(rs) },
    }
  }

  it('a list arriving while a topic is being marked seen does not undo the mark', async () => {
    const store = slowStore()
    const t = { id: 5, title: 'a', tags: [] }
    await Promise.all([markSeen(t, store, 100), setHidden(t, true, store), indexTopics([t], [], store)])
    expect(store.rows.get(5)).toMatchObject({ seenAt: 100, hidden: true })
  })
})

describe('markSeen', () => {
  it('stamps the first visit only', async () => {
    const store = memoryStore()
    await markSeen({ id: 5, title: 'a' }, store, 100)
    await markSeen({ id: 5, title: 'a' }, store, 200)
    expect(store.rows.get(5)!.seenAt).toBe(100)
  })
})

describe('script properties on indexed topics', () => {
  const t = { id: 5, title: '[VR] Night shift 12:30', slug: 'n', tags: ['sr6'], category_id: 10 }

  it('indexing a topic fills axes, format and duration from title and tags', async () => {
    const store = memoryStore()
    await indexTopics([t], [], store)
    expect(store.rows.get(5)!.props).toMatchObject({
      axes: { value: 'multi' },
      format: { value: 'vr' },
      duration: { value: 750 },
    })
    expect((store.rows.get(5)!.props.format as any).confidence).toBeGreaterThan(0)
  })

  it('a record indexed before the classifier gets props the next time a list shows it', async () => {
    const store = memoryStore()
    await indexTopics([t], [], store)
    store.rows.set(5, { ...store.rows.get(5)!, props: {} })
    await indexTopics([t], [], store)
    expect(store.rows.get(5)!.props.format).toMatchObject({ value: 'vr' })
  })

  it('a topic the title says nothing about stays unknown', async () => {
    const store = memoryStore()
    await indexTopics([{ id: 6, title: 'Hello world' }], [], store)
    expect(store.rows.get(6)!.props.duration).toEqual({ value: 'unknown', confidence: 0 })
  })

  it('first-post text that is already loaded adds a duration the title lacked, and a list does not undo it', async () => {
    const store = memoryStore()
    const plain = { id: 7, title: 'Slow edit', tags: [] }
    await indexTopics([plain], [], store)
    await indexPost(plain, 'Length: 7:30', store)
    expect(store.rows.get(7)!.props.duration).toMatchObject({ value: 450 })
    await indexTopics([plain], [], store)
    expect(store.rows.get(7)!.props.duration).toMatchObject({ value: 450 })
  })
})

describe('streamable on the index', () => {
  it('opening a post marks it checked', async () => {
    const store = memoryStore()
    const a = { id: 21, title: 'Has a link', tags: [] }
    const b = { id: 22, title: 'Only Patreon', tags: [] }
    const c = { id: 23, title: 'Never opened', tags: [] }
    await indexTopics([a, b, c], [], store)
    expect(store.rows.get(21)!.props.streamable).toBeUndefined()
    await indexPost(a, 'Download', store, ['https://patreon.com/x', 'https://pixeldrain.com/u/abc123'])
    await indexPost(b, 'Support me', store, ['https://patreon.com/x'])
    expect(store.rows.get(21)!.props.streamable).toEqual({ value: 'yes', host: 'pixeldrain', links: 1 })
    expect(store.rows.get(22)!.props.streamable).toEqual({ value: 'no', links: 0 })
    expect(store.rows.get(23)!.props.streamable).toBeUndefined()
    // A list loaded later does not forget it, and a post indexed without links does not set it.
    await indexTopics([a], [], store)
    await indexPost(c, 'Length: 5:00', store)
    expect(store.rows.get(21)!.props.streamable).toEqual({ value: 'yes', host: 'pixeldrain', links: 1 })
    expect(store.rows.get(23)!.props.streamable).toBeUndefined()
  })
})

describe('stored and restored records', () => {
  const rec = (over: Partial<TopicRecord> = {}): TopicRecord => ({ ...topicRecord({ id: 1, title: 'Example title', tags: ['vr'] })!, ...over })

  it('fills the fields a record from an older version or a hand-made backup lacks', () => {
    expect(normalizeTopic({ id: 3, title: 'Example title' })).toMatchObject({ tags: [], props: {}, hidden: false, seenAt: null, category: 0, creator: null })
    expect(normalizeTopic({ id: 3, title: 'x', tags: 'vr', props: [], hidden: 'yes' })).toMatchObject({ tags: [], props: {}, hidden: false })
  })

  it('drops what is not a topic', () => {
    expect([null, 'x', 7, {}, { id: 'a', title: 'x' }, { id: 1 }].map(normalizeTopic)).toEqual(Array.from({ length: 6 }, () => null))
  })

  it('a restore keeps what was marked here since the backup was made', () => {
    const here = rec({ seenAt: 500, hidden: true, lastSeen: { title: 'Example title', tags: [], lastPosted: 'b' } })
    const backedUp = rec({ seenAt: 100, hidden: false, title: 'Older title' })
    expect(restoreTopic(here, backedUp)).toMatchObject({ seenAt: 500, hidden: true, lastSeen: { lastPosted: 'b' } })
  })

  it('a restore brings back a mark the backup has and this install lacks', () => {
    const here = rec()
    const backedUp = rec({ seenAt: 100, hidden: true, lastSeen: { title: 'Example title', tags: [], lastPosted: 'a' } })
    expect(restoreTopic(here, backedUp)).toMatchObject({ seenAt: 100, hidden: true, lastSeen: { lastPosted: 'a' } })
    expect(restoreTopic(here, rec({ seenAt: 900 })).seenAt).toBe(900)
  })
})

describe('videos in a post', () => {
  const link = (state: string, titles: string[], extra: { title?: string, originalUrl?: string } = {}) => ({ state, items: titles.map(title => ({ title })), originalUrl: extra.originalUrl ?? 'https://x/1', ...extra })

  it('counts each video once, the same one posted again in a reply too, once nothing is being asked', () => {
    expect(postVideoCount([link('ready', ['Part 1.mp4', 'Part 2.mp4']), link('ready', ['part 1.MKV'])])).toBe(2)
    expect(postVideoCount([link('ready', ['Clip.mp4']), link('error', [])])).toBe(1)
    expect(postVideoCount([link('ready', ['A.mp4']), link('resolving', [])])).toBe(null)
    expect(postVideoCount([link('error', [])])).toBe(null)
    expect(postVideoCount([])).toBe(null)
    // A video with no name of its own goes by the link's title, else its address.
    expect(postVideoCount([link('ready', [''], { title: 'Song' }), link('ready', [''], { originalUrl: 'https://x/2' })])).toBe(2)
  })

  it('keeps the count on the topic, the latest one counted', async () => {
    const store = memoryStore()
    const t = { id: 31, slug: 's', title: 'Folder', tags: [] }
    await indexTopics([t], [], store)
    await noteVideoCount(t, 3, store)
    expect(store.rows.get(31)!.props.videoCount).toEqual({ value: 3 })
    await noteVideoCount(t, 2, store)
    expect(store.rows.get(31)!.props.videoCount).toEqual({ value: 2 })
    expect(store.rows.get(31)!.title).toBe('Folder')
  })
})
