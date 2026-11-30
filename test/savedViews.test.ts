import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { KEYS } from '~/lib/persist'
import { parseViews } from '~/lib/savedViews'

// useTopicFilters reads the topic index, which lives in IndexedDB; an empty store stands in.
vi.mock('~/lib/idb', () => ({ topicDb: { getMany: async () => [], putMany: async () => {}, all: async () => [] } }))

let filters: typeof import('~/composables/useTopicFilters')
let views: typeof import('~/composables/useSavedViews')

// Each test gets a fresh module because the selection is module state.
beforeEach(async () => {
  localStorage.clear()
  vi.resetModules()
  filters = await import('~/composables/useTopicFilters')
  views = await import('~/composables/useSavedViews')
})

const mode = { sort: 'top', period: 'weekly', tags: [{ id: 7, name: 'VR', slug: 'vr' }], query: 'tease', categories: { free: true, paid: true } } as const

describe('saved views', () => {
  it('saving a view keeps the filters and the sort', async () => {
    const f = filters.useTopicFilters(() => [])
    f.toggle('tags', 'solo')
    f.setStatus(['unseen'])
    await nextTick()
    const v = views.useSavedViews()
    expect(v.save('  Solo, unseen ', f.filters.value, mode)).toBe(true)
    expect(v.views.value).toHaveLength(1)
    expect(v.views.value[0]).toMatchObject({ name: 'Solo, unseen', filters: { tags: ['solo'], status: ['unseen'] }, mode })
    await nextTick()
    // It is user data: written to the key that Backup carries.
    expect(KEYS.esViews.kind).toBe('data')
    expect(parseViews(JSON.parse(localStorage.getItem(KEYS.esViews.key)!))).toHaveLength(1)
  })

  it('applying a view restores them', async () => {
    const f = filters.useTopicFilters(() => [])
    const v = views.useSavedViews()
    f.toggle('tags', 'solo')
    f.setDuration(60, 600)
    await nextTick()
    v.save('A', f.filters.value, mode)
    f.clear()
    await nextTick()
    expect(f.active.value).toEqual([])
    let applied: unknown
    v.apply(v.views.value[0], f.replace, (m) => { applied = m })
    await nextTick()
    expect(f.filters.value).toMatchObject({ tags: ['solo'], minDuration: 60, maxDuration: 600 })
    expect(applied).toEqual(mode)
  })

  it('a name must be unique and non-empty', async () => {
    const f = filters.useTopicFilters(() => [])
    const v = views.useSavedViews()
    expect(v.save('Mine', f.filters.value, mode)).toBe(true)
    expect(v.save('   ', f.filters.value, mode)).toBe(false)
    expect(v.error.value).toMatch(/name/i)
    expect(v.save('mINE', f.filters.value, mode)).toBe(false)
    expect(v.error.value).toMatch(/exists/i)
    expect(v.save('Other', f.filters.value, mode)).toBe(true)
    expect(v.error.value).toBe('')
    // Renaming: another view's name is taken, its own name in another case is fine.
    expect(v.rename(v.views.value[1].id, 'MINE')).toBe(false)
    expect(v.rename(v.views.value[0].id, 'MINE')).toBe(true)
    expect(v.views.value.map(x => x.name)).toEqual(['MINE', 'Other'])
    expect(v.views.value).toHaveLength(2)
  })

  it('deleting a view does not touch the filters', async () => {
    const f = filters.useTopicFilters(() => [])
    const v = views.useSavedViews()
    f.toggle('creators', 'ann')
    await nextTick()
    v.save('A', f.filters.value, mode)
    v.save('B', f.filters.value, mode)
    v.remove(v.views.value[0].id)
    await nextTick()
    expect(v.views.value.map(x => x.name)).toEqual(['B'])
    expect(f.filters.value.creators).toEqual(['ann'])
  })

  it('a view saved before a new filter field still loads', () => {
    // An older shape: no includeUnknown, no duration, no mode at all, plus junk around it.
    const old = [
      { id: 'a', name: 'Old', filters: { tags: ['solo'], status: ['seen', 'bogus'] } },
      { id: 'b', name: '', filters: {} },
      null,
      'x',
      { id: 'a', name: 'Duplicate id' },
      { id: 'c', name: 'Bad mode', filters: 5, mode: { sort: 'nope', period: 3, tags: [{ name: 1 }, { id: 1, name: 'T', slug: 't' }], query: 9 } },
    ]
    const loaded = parseViews(old)
    expect(loaded.map(v => v.name)).toEqual(['Old', 'Bad mode'])
    expect(loaded[0].filters).toMatchObject({ tags: ['solo'], status: ['seen'], minDuration: null, includeUnknown: { axes: true, formats: true, duration: true } })
    expect(loaded[0].mode).toEqual({ sort: 'latest', period: 'all', tags: [], query: '', categories: { free: true, paid: false } })
    expect(loaded[1].mode).toEqual({ sort: 'latest', period: 'all', tags: [{ id: 1, name: 'T', slug: 't' }], query: '', categories: { free: true, paid: false } })
    for (const bad of [undefined, null, 5, 'x', {}, { views: 3 }])
      expect(parseViews(bad)).toEqual([])
  })

  it('a view keeps the Free and Paid choice it was made with', () => {
    expect(parseViews([{ id: 'a', name: 'Paid', mode: { categories: { free: false, paid: true } } }])[0].mode.categories).toEqual({ free: false, paid: true })
    // Neither is not a list: it falls back to the default, like the stored choice does.
    expect(parseViews([{ id: 'b', name: 'Neither', mode: { categories: { free: false, paid: false } } }])[0].mode.categories).toEqual({ free: true, paid: false })
  })

  it('stored views are capped in number and in length', () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ id: `v${i}`, name: `View ${i}` }))
    expect(parseViews(many)).toHaveLength(100)
    const long = 'x'.repeat(201)
    const [kept] = parseViews([{ id: 'a', name: 'A', mode: { query: long, tags: Array.from({ length: 30 }, (_, i) => ({ id: i, name: `t${i}`, slug: `t${i}` })) } }])
    expect(kept.mode.query).toBe('')
    expect(kept.mode.tags).toHaveLength(20)
    expect(parseViews([{ id: 'a', name: 'n'.repeat(61) }])).toEqual([])
  })

  it('no more than the cap of views can be saved', () => {
    const f = filters.useTopicFilters(() => [])
    const v = views.useSavedViews()
    for (let i = 0; i < 100; i++)
      expect(v.save(`View ${i}`, f.filters.value, mode)).toBe(true)
    expect(v.save('One too many', f.filters.value, mode)).toBe(false)
    expect(v.error.value).toMatch(/at most 100/)
  })

  it('views survive a restart', async () => {
    const f = filters.useTopicFilters(() => [])
    views.useSavedViews().save('Kept', f.filters.value, mode)
    await nextTick()
    vi.resetModules()
    views = await import('~/composables/useSavedViews')
    expect(views.useSavedViews().views.value.map(v => v.name)).toEqual(['Kept'])
  })
})
