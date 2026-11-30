import type { DownloadedItem } from '~/lib/downloadedList'
import { computed, reactive } from 'vue'
import { downloadedMarks } from '~/composables/useDownloaded'
import { indexRecord } from '~/composables/useTopicFilters'
import { downloadedCount, downloadedList, mergeDownloadedItem } from '~/lib/downloadedList'

/** The count shown on the Downloaded button. */
export const downloadedTotal = computed(() => downloadedCount(downloadedMarks.value))

/**
 * Downloaded topics in the shape the lists draw, newest download first. One reactive object per
 * topic, kept across changes, so an opened post loads in place (as with the saved list).
 */
export function useDownloadedTopics<T extends { id: number }>() {
  const cache = new Map<number, T>()
  return computed<T[]>(() => {
    const items = downloadedList(downloadedMarks.value, indexRecord)
    const listed = new Set(items.map(d => d.id))
    for (const id of cache.keys()) {
      if (!listed.has(id))
        cache.delete(id)
    }
    return items.map((d) => {
      const old = cache.get(d.id)
      const merged = mergeDownloadedItem(d, old as Partial<DownloadedItem> | undefined)
      if (old)
        return Object.assign(old, merged)
      const t = reactive(merged) as unknown as T
      cache.set(d.id, t)
      return t
    })
  })
}
