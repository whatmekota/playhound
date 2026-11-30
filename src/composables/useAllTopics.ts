import type { AllItem, AllSort } from '~/lib/allTopics'
import { computed, reactive } from 'vue'
import { indexRecords } from '~/composables/useTopicFilters'
import { allList, mergeAllItem } from '~/lib/allTopics'

/**
 * Every indexed topic in the shape the lists draw, searched by `query` and ordered by `sort`, while
 * `active` (nothing is worked out otherwise). One reactive object per topic, kept across changes,
 * so an opened post loads in place (as with the saved list).
 */
export function useAllTopics<T extends { id: number }>(o: { active: () => boolean, query: () => string, sort: () => AllSort }) {
  const cache = new Map<number, T>()
  return computed<T[]>(() => {
    if (!o.active()) {
      cache.clear()
      return []
    }
    const items = allList(indexRecords(), { query: o.query(), sort: o.sort() })
    const listed = new Set(items.map(d => d.id))
    for (const id of cache.keys()) {
      if (!listed.has(id))
        cache.delete(id)
    }
    return items.map((d) => {
      const old = cache.get(d.id)
      const merged = mergeAllItem(d, old as Partial<AllItem> | undefined)
      if (old)
        return Object.assign(old, merged)
      const t = reactive(merged) as unknown as T
      cache.set(d.id, t)
      return t
    })
  })
}
