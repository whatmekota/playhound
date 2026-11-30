import type { TopicRecord } from '~/lib/topicIndex'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { downloadedMarks } from '~/composables/useDownloaded'
import { useDownloadedTopics } from '~/composables/useDownloadedTopics'

const records = new Map<number, Partial<TopicRecord>>()
vi.mock('~/composables/useTopicFilters', () => ({ indexRecord: (id: number) => records.get(id) }))
vi.mock('~/composables/useDownloaded', async () => {
  const { ref } = await import('vue')
  return { downloadedMarks: ref<Record<string, { at: number, files: string[] }>>({}) }
})

interface Item { id: number, slug: string, like_count: number | null }

beforeEach(() => {
  records.clear()
  downloadedMarks.value = { 1: { at: 2, files: [] }, 2: { at: 1, files: [] } }
})

describe('useDownloadedTopics', () => {
  it('keeps one object per topic and refreshes every field of it from the index', async () => {
    const topics = useDownloadedTopics<Item>()
    const first = topics.value[0]
    expect(first.slug).toBe('topic')
    records.set(1, { slug: 'indexed', likeCount: 5 })
    downloadedMarks.value = { ...downloadedMarks.value }
    await nextTick()
    expect(topics.value[0]).toBe(first)
    expect(first).toMatchObject({ slug: 'indexed', like_count: 5 })
  })

  it('keeps what opening a post filled in until the index knows better', () => {
    const topics = useDownloadedTopics<Item>()
    topics.value[0].like_count = 9
    downloadedMarks.value = { ...downloadedMarks.value }
    expect(topics.value[0].like_count).toBe(9)
  })

  it('forgets a topic that is no longer listed', () => {
    const topics = useDownloadedTopics<Item>()
    const gone = topics.value[1]
    downloadedMarks.value = { 1: { at: 2, files: [] } }
    expect(topics.value.map(t => t.id)).toEqual([1])
    downloadedMarks.value = { 1: { at: 2, files: [] }, 2: { at: 1, files: [] } }
    expect(topics.value[1]).not.toBe(gone)
  })
})
