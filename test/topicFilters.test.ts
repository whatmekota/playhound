import type { TopicRecord } from '~/lib/topicIndex'
import { describe, expect, it } from 'vitest'
import { activeFields, checkableTopics, clearField, emptyReason, facetCounts, filterTopics, minutesToSeconds, noFilters, parseFilters, secondsToMinutes, toggleValue, uncheckedCount } from '~/lib/topicFilters'

const scored = (value: string | number, confidence = 0.9) => ({ value, confidence })
function rec(id: number, o: Partial<TopicRecord> & { axes?: string, format?: string, duration?: number } = {}): TopicRecord {
  const { axes = 'unknown', format = 'unknown', duration, ...rest } = o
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
    props: { axes: scored(axes), format: scored(format), duration: scored(duration ?? 'unknown') },
    ...rest,
  }
}

const records = [
  rec(1, { tags: ['Solo', 'slow'], creator: 'Ann', axes: 'single', format: '2d', duration: 600 }),
  rec(2, { tags: ['solo'], creator: 'Bob', axes: 'multi', format: 'vr', duration: 1800, seenAt: 5 }),
  rec(3, { tags: ['slow'], creator: 'Ann', axes: 'multi', format: 'vr', category: 11 }),
  rec(4, { tags: ['solo', 'slow'], creator: 'Cy' }),
  rec(5, { tags: ['solo'], creator: 'Ann', hidden: true }),
]
const ids = (l: readonly TopicRecord[]) => l.map(r => r.id)
const pick = (o: Partial<ReturnType<typeof noFilters>>) => ({ ...noFilters(), ...o })

describe('topic filters', () => {
  it('no filter leaves everything but the hidden', () => {
    expect(ids(filterTopics(records, noFilters()))).toEqual([1, 2, 3, 4])
  })

  it('fields combine with AND', () => {
    expect(ids(filterTopics(records, pick({ tags: ['solo'], creators: ['ann'] })))).toEqual([1])
    expect(ids(filterTopics(records, pick({ formats: ['vr'], status: ['unseen'] })))).toEqual([3, 4])
  })

  it('values within a field combine with OR', () => {
    expect(ids(filterTopics(records, pick({ creators: ['bob', 'cy'] })))).toEqual([2, 4])
    expect(ids(filterTopics(records, pick({ tags: ['solo', 'slow'], categories: ['10'] })))).toEqual([1, 2, 4])
  })

  it('a topic with an unknown property matches only while include-unknown is on', () => {
    expect(ids(filterTopics(records, pick({ formats: ['vr'] })))).toEqual([2, 3, 4])
    expect(ids(filterTopics(records, pick({ formats: ['vr'], includeUnknown: { axes: true, formats: false, duration: true } })))).toEqual([2, 3])
  })

  it('a duration range keeps topics inside it, and the unknown ones by the toggle', () => {
    const f = pick({ minDuration: 300, maxDuration: 900 })
    expect(ids(filterTopics(records, f))).toEqual([1, 3, 4])
    expect(ids(filterTopics(records, { ...f, includeUnknown: { axes: true, formats: true, duration: false } }))).toEqual([1])
  })

  it('counts reflect the other active filters', () => {
    const count = (f: ReturnType<typeof noFilters>, field: 'tags' | 'creators' | 'formats') =>
      Object.fromEntries(facetCounts(records, f, field).map(x => [x.value, x.count]))
    expect(count(noFilters(), 'tags')).toEqual({ solo: 3, slow: 3 })
    expect(count(pick({ creators: ['ann'] }), 'tags')).toEqual({ solo: 1, slow: 2 })
    // The field's own picks do not shrink its counts: Bob stays pickable next to Ann.
    expect(count(pick({ creators: ['ann'] }), 'creators')).toEqual({ ann: 2, bob: 1, cy: 1 })
    expect(count(pick({ tags: ['slow'] }), 'formats')).toEqual({ '2d': 1, 'vr': 1 })
  })

  it('a picked value with no match stays listed with a zero count', () => {
    const f = pick({ tags: ['gone'], creators: ['bob'] })
    expect(facetCounts(records, f, 'tags').find(x => x.value === 'gone')).toMatchObject({ count: 0, label: 'gone' })
  })

  it('facets keep the forum\'s spelling for the label', () => {
    expect(facetCounts(records, noFilters(), 'tags').find(x => x.value === 'solo')!.label).toBe('Solo')
  })

  it('clear filters restores the full list', () => {
    const f = pick({ tags: ['solo'], creators: ['ann'], minDuration: 1, status: ['seen'] })
    expect(activeFields(f)).toEqual(['tags', 'creators', 'status', 'duration'])
    expect(ids(filterTopics(records, clearField(clearField(f, 'status'), 'duration')))).toEqual([1])
    expect(activeFields(noFilters())).toEqual([])
  })

  it('a tag spelled twice on one topic counts once', () => {
    const twice = [rec(1, { tags: ['Solo', 'solo'] })]
    expect(facetCounts(twice, noFilters(), 'tags')).toEqual([{ value: 'solo', label: 'Solo', count: 1 }])
  })

  it('the downloaded field splits topics into downloaded and not downloaded', () => {
    const marked = [rec(1, { downloaded: true }), rec(2), rec(3, { downloaded: true })]
    expect(ids(filterTopics(marked, pick({ downloaded: ['downloaded'] })))).toEqual([1, 3])
    expect(ids(filterTopics(marked, pick({ downloaded: ['not downloaded'] })))).toEqual([2])
    expect(Object.fromEntries(facetCounts(marked, noFilters(), 'downloaded').map(x => [x.value, x.count]))).toEqual({ 'downloaded': 2, 'not downloaded': 1 })
  })

  it('the library field splits topics into those with a video in the library and the rest', () => {
    const marked = [{ ...rec(1), inLibrary: true }, rec(2), { ...rec(3, { downloaded: true }), inLibrary: false }]
    expect(ids(filterTopics(marked, pick({ library: ['in library'] })))).toEqual([1])
    expect(ids(filterTopics(marked, pick({ library: ['not in library'] })))).toEqual([2, 3])
    expect(Object.fromEntries(facetCounts(marked, noFilters(), 'library').map(x => [x.value, x.count]))).toEqual({ 'in library': 1, 'not in library': 2 })
    expect(activeFields(pick({ library: ['not in library'] }))).toEqual(['library'])
    // Stored picks: only the two values are kept, and filters saved before the field existed read as none.
    expect(parseFilters({ library: ['in library', 'nonsense'] }).library).toEqual(['in library'])
    expect(parseFilters({ downloaded: ['downloaded'] }).library).toEqual([])
  })

  it('toggling a value picks it and then takes it off again', () => {
    const on = toggleValue(noFilters(), 'tags', 'solo')
    expect(on.tags).toEqual(['solo'])
    expect(toggleValue(on, 'tags', 'solo').tags).toEqual([])
  })

  it('empty result explains which filters excluded everything', () => {
    expect(emptyReason(records, noFilters())).toBe('')
    expect(emptyReason(records, pick({ tags: ['solo'] }))).toBe('')
    const f = pick({ creators: ['bob'], categories: ['11'] })
    expect(ids(filterTopics(records, f))).toEqual([])
    expect(emptyReason(records, f)).toBe('No topic matches. Without Category (1) or Creator (1) some would.')
    expect(emptyReason([], pick({ tags: ['x'] }))).toBe('There are no topics here to filter.')
  })

  it('an empty result no single filter explains lists them all', () => {
    const f = pick({ creators: ['bob'], categories: ['11'], tags: ['nothing'] })
    expect(emptyReason(records, f)).toBe('No topic matches these filters together: Tags, Category, Creator.')
  })

  it('stored picks are capped in number and in length', () => {
    const many = Array.from({ length: 500 }, (_, i) => `tag${i}`)
    expect(parseFilters({ tags: many }).tags).toHaveLength(200)
    expect(parseFilters({ tags: ['ok', 'x'.repeat(101)] }).tags).toEqual(['ok'])
  })

  it('stored filters are read back, and bad parts are dropped', () => {
    const f = pick({ tags: ['a'], status: ['seen'], minDuration: 60, includeUnknown: { axes: false, formats: true, duration: true } })
    expect(parseFilters(JSON.parse(JSON.stringify(f)))).toEqual(f)
    expect(parseFilters({ tags: 'x', status: ['seen', 'huh'], minDuration: -1, includeUnknown: 3 })).toEqual(pick({ status: ['seen'] }))
    expect(parseFilters(null)).toEqual(noFilters())
  })
})

describe('the duration inputs', () => {
  it('keep fractional minutes instead of rounding them', () => {
    expect(secondsToMinutes(90)).toBe('1.5')
    expect(secondsToMinutes(600)).toBe('10')
    expect(secondsToMinutes(null)).toBe('')
    expect(minutesToSeconds('1.5')).toBe(90)
    expect(minutesToSeconds(0.1)).toBe(6)
    expect(secondsToMinutes(minutesToSeconds('2.25'))).toBe('2.25')
  })

  it('read a blank or invalid entry as an open end', () => {
    for (const v of ['', '  ', '-1', 'abc'])
      expect(minutesToSeconds(v)).toBeNull()
    expect(minutesToSeconds('0')).toBe(0)
  })
})

describe('a hidden topic that is saved', () => {
  const list = [rec(1, { tags: ['a'] }), rec(2, { tags: ['a'], hidden: true, wishlisted: true }), rec(3, { tags: ['a'], hidden: true })]
  const count = (f: ReturnType<typeof noFilters>, field: 'tags' | 'status') => Object.fromEntries(facetCounts(list, f, field).map(x => [x.value, x.count]))

  it('is left out until Saved is picked, in the list and in the counts alike', () => {
    expect(ids(filterTopics(list, noFilters()))).toEqual([1])
    expect(count(noFilters(), 'tags')).toEqual({ a: 1 })
    // Not listed yet, but the Saved chip counts it: picking it shows it.
    expect(count(noFilters(), 'status')).toMatchObject({ unseen: 1, wishlist: 1 })
  })

  it('is listed and counted once Saved is picked', () => {
    const f = pick({ status: ['wishlist'] })
    expect(ids(filterTopics(list, f))).toEqual([2])
    expect(count(f, 'tags')).toEqual({ a: 1 })
    expect(uncheckedCount(list, f)).toBe(1)
  })
})

describe('streamable only and new', () => {
  const stream = (value: 'yes' | 'no') => ({ props: { axes: scored('unknown'), format: scored('unknown'), duration: scored('unknown'), streamable: { value } } })
  const list = [rec(1, stream('yes')), rec(2, stream('no')), rec(3), rec(4, { ...stream('yes'), hidden: true })]
  const SINCE = Date.parse('2026-11-01T00:00:00Z')

  it('streamable only keeps topics whose first post has a streamable link', () => {
    expect(ids(filterTopics(list, pick({ streamableOnly: true, includeUnchecked: false })))).toEqual([1])
    expect(activeFields(pick({ streamableOnly: true }))).toEqual(['streamable'])
    expect(ids(filterTopics(list, noFilters()))).toEqual([1, 2, 3])
  })

  it('unchecked topics are included by default and left out when switched off', () => {
    const on = pick({ streamableOnly: true })
    expect(noFilters().includeUnchecked).toBe(true)
    expect(uncheckedCount(list, on)).toBe(1)
    expect(ids(filterTopics(list, on))).toEqual([1, 3])
    expect(ids(filterTopics(list, { ...on, includeUnchecked: false }))).toEqual([1])
    // Only topics the other filters leave count as unchecked.
    expect(uncheckedCount(list, { ...on, tags: ['nope'] })).toBe(0)
  })

  it('the checkable topics are the unchecked ones that know their first post', () => {
    const topics = [rec(1, stream('yes')), rec(2, { firstPostId: 20 }), rec(3), rec(4, { firstPostId: 40, hidden: true })]
    expect(ids(checkableTopics(topics, noFilters()))).toEqual([2])
    expect(ids(checkableTopics(topics, pick({ tags: ['nope'] })))).toEqual([])
  })

  it('streamable only with nothing checked yet says what to press', () => {
    const topics = [rec(1, { firstPostId: 10 }), rec(2, { firstPostId: 20 })]
    const f = pick({ streamableOnly: true, includeUnchecked: false })
    expect(emptyReason(topics, f)).toBe('None of the 2 listed topics have been checked yet. Press Check 2 topics.')
    expect(emptyReason([rec(1, { firstPostId: 10 })], f)).toBe('None of the 1 listed topic has been checked yet. Press Check 1 topic.')
  })

  it('new shows only unseen topics created since the last visit', () => {
    const fresh = '2026-11-20T10:00:00Z'
    const old = '2026-10-01T10:00:00Z'
    const topics = [rec(1, { created: fresh }), rec(2, { created: old }), rec(3, { created: fresh, seenAt: 5 }), rec(4, { created: '' })]
    expect(ids(filterTopics(topics, pick({ onlyNew: true }), SINCE))).toEqual([1])
    // A first visit has no time to compare with: nothing is new.
    expect(ids(filterTopics(topics, pick({ onlyNew: true }), null))).toEqual([])
    // It composes with the other fields (AND).
    expect(ids(filterTopics([rec(1, { created: fresh, tags: ['a'] }), rec(5, { created: fresh })], pick({ onlyNew: true, tags: ['a'] }), SINCE))).toEqual([1])
  })

  it('all is the default and changes nothing', () => {
    const f = noFilters()
    expect(f.onlyNew).toBe(false)
    expect(activeFields(f)).toEqual([])
    const topics = [rec(1, { created: '2026-11-20T10:00:00Z' }), rec(2, { seenAt: 5 })]
    expect(ids(filterTopics(topics, f, SINCE))).toEqual([1, 2])
    expect(parseFilters({ tags: ['x'] })).toMatchObject({ onlyNew: false, streamableOnly: false, includeUnchecked: true })
  })
})
