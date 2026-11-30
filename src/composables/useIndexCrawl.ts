import type { CrawlResult } from '~/lib/indexCrawl'
import { StorageSerializers, useLocalStorage } from '@vueuse/core'
import { getCurrentInstance, onBeforeUnmount, onDeactivated, ref } from 'vue'
import { loadFilterIndex } from '~/composables/useTopicFilters'
import { INDEX_PAGES_MAX } from '~/lib/eroscripts'
import { crawlPages } from '~/lib/indexCrawl'
import { KEYS } from '~/lib/persist'

/** Where the next "Load older topics" continues: the page of the list `base` it was reading. A list that is not that one starts at the newest. */
const cursor = useLocalStorage<unknown>(KEYS.esCrawl.key, null, { serializer: StorageSerializers.object })
function startPage(base: string): number {
  const c = cursor.value as { base?: unknown, page?: unknown } | null
  return c && c.base === base && typeof c.page === 'number' && Number.isInteger(c.page) && c.page >= 0 ? c.page : 0
}

/**
 * The "Load older topics" button of All topics: one click starts one bounded run (see indexCrawl.ts), its
 * progress and result are shown, and the filter index is read again when the run ends. Leaving the
 * view cancels. The next click continues where this one stopped; after the last page it starts over
 * at the newest, which picks up what was posted since.
 */
export function useIndexCrawl(opts: {
  /** The list being read, as its path, so a change of categories starts over. */
  base: () => string
  fetchPage: (page: number, signal?: AbortSignal) => Promise<Response>
  take: (data: any) => Promise<{ topics: number, more: boolean }>
  /** The wait between two pages; only a test sets it. */
  gapMs?: number
}) {
  const running = ref(false)
  const progress = ref({ done: 0, total: 0 })
  const result = ref<CrawlResult | null>(null)
  /** True while the forum's 429 wait is running: the button stays off until it is over. */
  const blocked = ref(false)
  let blockTimer: ReturnType<typeof setTimeout> | undefined
  let abort: AbortController | null = null

  function cancel() {
    abort?.abort()
  }

  async function run() {
    if (running.value || blocked.value)
      return
    abort = new AbortController()
    running.value = true
    result.value = null
    progress.value = { done: 0, total: INDEX_PAGES_MAX }
    const base = opts.base()
    try {
      const r = await crawlPages({
        from: startPage(base),
        fetchPage: opts.fetchPage,
        take: opts.take,
        signal: abort.signal,
        gapMs: opts.gapMs,
        onProgress: (p) => { progress.value = { done: p.done, total: p.total } },
      })
      cursor.value = { base, page: r.stoppedBecause === 'end' ? 0 : r.next }
      result.value = r
      if (r.stoppedBecause === 'rate-limited') {
        blocked.value = true
        clearTimeout(blockTimer)
        blockTimer = setTimeout(() => { blocked.value = false }, (r.retryAfter ?? 60) * 1000)
      }
    }
    finally {
      running.value = false
      abort = null
      void loadFilterIndex()
    }
  }

  if (getCurrentInstance()) {
    onBeforeUnmount(cancel)
    onDeactivated(cancel)
  }
  return { running, blocked, progress, result, run, cancel }
}
