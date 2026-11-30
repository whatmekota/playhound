import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { topicListPath } from '~/lib/eroscripts'
import { categoryLabel, categoryListBase, DEFAULT_CATEGORIES, inChosenCategories, needsStrict, parseCategories, toggleCategory } from '~/lib/scriptCategories'
import { topicRecord } from '~/lib/topicIndex'

const topic = (id: number, category_id?: number) => ({ id, category_id })

describe('scriptCategories', () => {
  it('paid scripts are hidden by default', () => {
    expect(DEFAULT_CATEGORIES).toEqual({ free: true, paid: false })
    expect(parseCategories(undefined)).toEqual({ free: true, paid: false })
    const list = [topic(1, 14), topic(2, 15), topic(3, 14)]
    expect(inChosenCategories(list, DEFAULT_CATEGORIES).map(t => t.id)).toEqual([1, 3])
  })

  it('free only keeps the free list path', () => {
    const base = categoryListBase({ free: true, paid: false })
    expect(base).toBe('/c/scripts/free-scripts/14/l')
    expect(topicListPath(base, { sort: 'latest' })).toBe('/c/scripts/free-scripts/14/l/latest.json')
    expect(categoryListBase({ free: false, paid: true })).toBe('/c/scripts/paid-scripts/15/l')
  })

  it('both categories use the parent list and drop other categories', () => {
    const both = { free: true, paid: true }
    expect(categoryListBase(both)).toBe('/c/scripts/5/l')
    expect(needsStrict(both)).toBe(true)
    expect(needsStrict(DEFAULT_CATEGORIES)).toBe(false)
    const page = [topic(1, 14), topic(2, 15), topic(3, 31), topic(4, 21), topic(5, 5)]
    expect(inChosenCategories(page, both, true).map(t => t.id)).toEqual([1, 2])
    // Without strict (search, creator lists) only the two named categories are told apart.
    expect(inChosenCategories(page, DEFAULT_CATEGORIES).map(t => t.id)).toEqual([1, 3, 4, 5])
  })

  it('turning paid on does not need a second request per page', () => {
    // One path per page for the choice, whichever categories it holds.
    const paths = [0, 1, 2].map(page => topicListPath(categoryListBase({ free: true, paid: true }), { sort: 'top', period: 'weekly', page }))
    expect(paths).toEqual([
      '/c/scripts/5/l/top.json?period=weekly',
      '/c/scripts/5/l/top.json?period=weekly&page=1',
      '/c/scripts/5/l/top.json?period=weekly&page=2',
    ])
  })

  it('paid topics of unknown category are not guessed at, and the last category stays on', () => {
    expect(inChosenCategories([topic(1)], DEFAULT_CATEGORIES)).toHaveLength(1)
    expect(toggleCategory(DEFAULT_CATEGORIES, 'free')).toEqual(DEFAULT_CATEGORIES)
    expect(toggleCategory(DEFAULT_CATEGORIES, 'paid')).toEqual({ free: true, paid: true })
    expect(parseCategories({ free: false, paid: false })).toEqual(DEFAULT_CATEGORIES)
    expect(parseCategories('junk')).toEqual(DEFAULT_CATEGORIES)
  })

  it('paid topics are indexed with their category and left out of the list while paid is off', () => {
    const paid = { id: 7, title: 'Paid pack', category_id: 15, tags: [] }
    expect(topicRecord(paid)?.category).toBe(15)
    const rows = [topicRecord({ id: 1, title: 'Free one', category_id: 14, tags: [] }), topicRecord(paid)].flatMap(r => (r ? [r] : []))
    const shownRows = inChosenCategories([{ id: 1, category_id: 14 }, { id: 7, category_id: 15 }], DEFAULT_CATEGORIES).map(t => t.id)
    expect(rows.filter(r => shownRows.includes(r.id)).map(r => r.category)).toEqual([14])
  })

  it('names the free and paid categories', () => {
    expect(categoryLabel('14')).toBe('Free scripts')
    expect(categoryLabel(15)).toBe('Paid scripts')
    expect(categoryLabel('99')).toBe('Category 99')
  })
})

describe('useScriptCategories', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  it('a whole choice can be set, and damaged ones fall back to the default', async () => {
    const cats = (await import('~/composables/useScriptCategories')).useScriptCategories()
    cats.set({ free: false, paid: true })
    expect(cats.base.value).toBe('/c/scripts/paid-scripts/15/l')
    cats.set('junk')
    expect(cats.choice.value).toEqual(DEFAULT_CATEGORIES)
  })

  it('a stored choice survives a restart', async () => {
    const first = (await import('~/composables/useScriptCategories')).useScriptCategories()
    expect(first.base.value).toBe('/c/scripts/free-scripts/14/l')
    first.toggle('paid')
    await nextTick()
    expect(first.base.value).toBe('/c/scripts/5/l')

    // A new module, as after a restart: only storage is left.
    vi.resetModules()
    const second = (await import('~/composables/useScriptCategories')).useScriptCategories()
    expect(second.choice.value).toEqual({ free: true, paid: true })
    expect(second.base.value).toBe('/c/scripts/5/l')
  })
})
