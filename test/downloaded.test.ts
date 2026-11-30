import type { TopicRecord } from '~/lib/topicIndex'
import { beforeEach, describe, expect, it } from 'vitest'
import { markDownloaded, markFromJob, parseDownloaded, withDownloaded } from '~/lib/downloaded'
import { KEYS } from '~/lib/persist'
import { filterTopics, noFilters, parseFilters } from '~/lib/topicFilters'

function topic(id: number): TopicRecord {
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
  }
}

describe('downloaded marks (pure)', () => {
  it('a finished download marks the topic downloaded', () => {
    const map = markFromJob({}, 42, { phase: 'done' }, ['Clip.funscript', 'Clip.mp4'], 1000)
    expect(map['42']).toEqual({ at: 1000, files: ['Clip.funscript', 'Clip.mp4'] })
  })

  it('a failed or cancelled download does not mark it', () => {
    expect(markFromJob({}, 42, { phase: 'error' }, ['Clip.mp4'], 1)).toEqual({})
    expect(markFromJob({}, 42, { phase: 'video' }, [], 1)).toEqual({})
    expect(markFromJob({}, undefined, { phase: 'done' }, ['Clip.mp4'], 1)).toEqual({})
  })

  it('a second download keeps the first one\'s files and the newer time, names only', () => {
    const a = markDownloaded({}, 7, ['A.mp4'], 1)
    const b = markDownloaded(a, 7, ['C:/Users/me/Videos/A (2).mp4', 'A.mp4'], 2)
    expect(b['7']).toEqual({ at: 2, files: ['A.mp4', 'A (2).mp4'] })
  })

  it('old data without the key loads', () => {
    expect(parseDownloaded(undefined)).toEqual({})
    expect(parseDownloaded(null)).toEqual({})
    expect(parseDownloaded([1, 2])).toEqual({})
    expect(parseDownloaded({ 5: { at: 9 }, x: { at: 1, files: [] }, 6: 'junk', 8: { at: 'no' } })).toEqual({ 5: { at: 9, files: [] } })
    // A filter saved before this field existed still reads, with nothing picked.
    expect(parseFilters({ tags: ['solo'] }).downloaded).toEqual([])
    expect(noFilters().downloaded).toEqual([])
  })

  it('the filter keeps only downloaded topics', () => {
    const records = withDownloaded([topic(1), topic(2), topic(3)], { 2: { at: 1, files: [] } })
    const ids = (f: string[]) => filterTopics(records, { ...noFilters(), downloaded: f }).map(r => r.id)
    expect(ids(['downloaded'])).toEqual([2])
    expect(ids(['not downloaded'])).toEqual([1, 3])
    expect(ids([])).toEqual([1, 2, 3])
    // Combined with another field by AND.
    expect(filterTopics(records, { ...noFilters(), downloaded: ['downloaded'], status: ['seen'] })).toEqual([])
  })
})

describe('downloaded marks (stored)', () => {
  beforeEach(() => localStorage.clear())

  it('is a data key, so Backup carries it', () => {
    expect(KEYS.esDownloaded.kind).toBe('data')
  })
})
