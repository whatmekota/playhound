import type { TopicRecord } from '~/lib/topicIndex'
import { describe, expect, it } from 'vitest'
import { markFromJob, parseDownloaded } from '~/lib/downloaded'
import { downloadedCount, downloadedList, mergeDownloadedItem } from '~/lib/downloadedList'

function record(id: number, over: Partial<TopicRecord> = {}): TopicRecord {
  return {
    id,
    slug: `slug-${id}`,
    title: `Indexed ${id}`,
    tags: ['solo'],
    category: 14,
    creator: 'someone',
    created: '2026-01-01T00:00:00Z',
    lastPosted: '',
    likeCount: 3,
    views: 40,
    image: `https://img/${id}.jpg`,
    seenAt: null,
    hidden: false,
    props: {},
    ...over,
  }
}

const index = (...rs: TopicRecord[]) => (id: number) => rs.find(r => r.id === id)

describe('downloaded list (pure)', () => {
  it('lists downloaded topics newest first', () => {
    const map = { 1: { at: 100, files: [] }, 2: { at: 300, files: [] }, 3: { at: 200, files: [] } }
    expect(downloadedList(map, index(record(1), record(2), record(3))).map(d => d.id)).toEqual([2, 3, 1])
  })

  it('a downloaded topic missing from the index is still listed', () => {
    const map = parseDownloaded({ 9: { at: 5, files: ['A.mp4'], title: 'Kept at download', image: 'https://img/kept.jpg' } })
    const [d] = downloadedList(map, index())
    expect(d).toMatchObject({ id: 9, title: 'Kept at download', image_url: 'https://img/kept.jpg', category_id: 0, tags: [] })
  })

  it('an old mark without a title falls back to the topic id', () => {
    const map = parseDownloaded({ 12: { at: 5, files: [] } })
    expect(downloadedList(map, index())[0].title).toBe('Topic 12')
  })

  it('topics that were not downloaded are not listed', () => {
    const map = markFromJob({}, 2, { phase: 'done' }, ['A.mp4'], 1)
    const failed = markFromJob(map, 3, { phase: 'error' }, ['B.mp4'], 2)
    expect(downloadedList(failed, index(record(1), record(2), record(3))).map(d => d.id)).toEqual([2])
  })

  it('the count counts downloaded topics', () => {
    expect(downloadedCount({})).toBe(0)
    expect(downloadedCount({ 1: { at: 1, files: [] }, 2: { at: 2, files: [] } })).toBe(2)
  })

  it('the index record wins over the title kept at download time', () => {
    const map = { 4: { at: 1, files: [], title: 'Old title' } }
    expect(downloadedList(map, index(record(4)))[0]).toMatchObject({ title: 'Indexed 4', creator: 'someone', slug: 'slug-4' })
  })

  it('a mark keeps the title and cover given at download time, and an older one when the new has none', () => {
    const a = markFromJob({}, 4, { phase: 'done' }, ['A.mp4'], 1, { title: 'T', image: 'https://i/c.jpg' })
    expect(a['4']).toEqual({ at: 1, files: ['A.mp4'], title: 'T', image: 'https://i/c.jpg' })
    const b = markFromJob(a, 4, { phase: 'done' }, ['B.mp4'], 2, {})
    expect(b['4']).toMatchObject({ at: 2, title: 'T', image: 'https://i/c.jpg' })
    expect(parseDownloaded(JSON.parse(JSON.stringify(b)))).toEqual(b)
  })

  it('a refreshed item takes every field from the fresh data, and keeps a cover, counts and poster only when it lacks them', () => {
    const [fresh] = downloadedList({ 4: { at: 9, files: [] } }, index(record(4, { slug: 'renamed', tags: ['vr'], category: 15, created: '2026-02-02T00:00:00Z', image: undefined, likeCount: undefined, views: undefined, creator: undefined })))
    const old = { slug: 'old', tags: ['solo'], category_id: 14, created_at: '2026-01-01T00:00:00Z', image_url: 'https://img/opened.jpg', like_count: 8, views: 90, creator: 'someone' }
    expect(mergeDownloadedItem(fresh, old)).toMatchObject({ slug: 'renamed', tags: ['vr'], category_id: 15, created_at: '2026-02-02T00:00:00Z', image_url: 'https://img/opened.jpg', like_count: 8, views: 90, creator: 'someone' })
    const [indexed] = downloadedList({ 4: { at: 9, files: [] } }, index(record(4)))
    expect(mergeDownloadedItem(indexed, old)).toMatchObject({ image_url: 'https://img/4.jpg', like_count: 3, views: 40 })
  })
})
