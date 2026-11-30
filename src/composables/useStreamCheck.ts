import type { StreamCheckResult } from '~/lib/streamCheck'
import type { TopicRecord } from '~/lib/topicIndex'
import { computed, getCurrentInstance, onBeforeUnmount, onDeactivated, ref } from 'vue'
import { loadFilterIndex } from '~/composables/useTopicFilters'
import { STREAM_CHECK_MAX } from '~/lib/eroscripts'
import { checkStreamable } from '~/lib/streamCheck'

/** While a run goes on, the filter index is read again at most this often: it holds every topic. */
const RELOAD_EVERY_MS = 5000

/**
 * The "Check N topics" button of the filter panel: one click starts one bounded run (see
 * streamCheck.ts), progress and the result are shown, and the filter index is read again every few
 * seconds and when the run ends (the gap between reads is the throttle). Leaving the panel or the view cancels.
 */
export function useStreamCheck(opts: {
  candidates: () => readonly TopicRecord[]
  fetchPost: (postId: number, signal?: AbortSignal) => Promise<Response>
  signedIn: () => boolean
}) {
  const running = ref(false)
  const progress = ref({ done: 0, total: 0 })
  const result = ref<StreamCheckResult | null>(null)
  const count = computed(() => Math.min(opts.candidates().length, STREAM_CHECK_MAX))
  let abort: AbortController | null = null

  function cancel() {
    abort?.abort()
  }

  async function run() {
    if (running.value || !count.value || !opts.signedIn())
      return
    abort = new AbortController()
    running.value = true
    result.value = null
    progress.value = { done: 0, total: count.value }
    let streamable = 0
    let reloaded = Date.now()
    try {
      result.value = await checkStreamable(opts.candidates(), {
        fetchPost: opts.fetchPost,
        signal: abort.signal,
        onProgress: (p) => {
          progress.value = { done: p.done, total: p.total }
          streamable = p.streamable
          if (Date.now() - reloaded >= RELOAD_EVERY_MS) {
            reloaded = Date.now()
            void loadFilterIndex()
          }
        },
      })
    }
    catch (err) {
      // The index could not be written: what was read before that is kept.
      console.warn('[streamable] check stopped', err)
      result.value = { checked: progress.value.done, streamable, left: count.value - progress.value.done, stoppedBecause: 'failed', detail: 'could not save the answer', retryAfter: null }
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
  return { running, progress, result, count, run, cancel }
}

/** The result in words. */
export function checkSummary(r: StreamCheckResult): string {
  const base = `${r.streamable} of ${r.checked} checked ${r.streamable === 1 ? 'is' : 'are'} streamable`
  switch (r.stoppedBecause) {
    case 'rate-limited': return `${base}. EroScripts asked to slow down: stopped, try again in ${r.retryAfter ?? 60} s.`
    case 'signed-out': return `${base}. EroScripts says you are signed out: stopped.`
    case 'failed': return `${base}. A read failed${r.detail ? ` (${r.detail})` : ''}: stopped.`
    case 'cancelled': return `${base}. Cancelled.`
    default: return `${base}.`
  }
}
