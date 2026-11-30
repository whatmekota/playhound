import type { TopicRecord, TopicStore } from './topicIndex'
import { FORUM_READ_GAP_MS, STREAM_CHECK_MAX } from './eroscripts'
import { firstStreamHost } from './streamHosts'
import { streamableOf } from './topicFilters'
import { indexPost, topicFromRecord } from './topicIndex'

/**
 * The forum's topic lists say nothing about video links, so "streamable" is only known for posts
 * that were read. This reads the first post of unchecked topics, one GET /posts/{id}.json each,
 * strictly one after the other with FORUM_READ_GAP_MS between, at most STREAM_CHECK_MAX per call,
 * and records the answer through indexPost. Started by a click, never on its own, never retried.
 */
export type StreamCheckStop = 'done' | 'cancelled' | 'rate-limited' | 'signed-out' | 'failed'

export interface StreamCheckResult {
  /** Posts read and recorded. */
  checked: number
  /** Of those, how many have a streamable link. */
  streamable: number
  /** Unchecked topics with a known first post that this call did not get to (cap, or it stopped). */
  left: number
  stoppedBecause: StreamCheckStop
  /** What went wrong when it stopped as 'failed'. */
  detail: string | null
  /** Seconds the forum asked us to wait, after a 429. */
  retryAfter: number | null
}

export interface StreamCheckOptions {
  /** One GET of /posts/{id}.json in the view's transport; `signal` aborts it. */
  fetchPost: (postId: number, signal?: AbortSignal) => Promise<Response>
  gapMs?: number
  signal?: AbortSignal
  /** After each topic: how many of the batch are done. */
  onProgress?: (p: { done: number, total: number, streamable: number }) => void
  store?: TopicStore
}

/** The link targets of a post's HTML. */
export function linkHrefs(root: ParentNode): string[] {
  return Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]'), a => a.href)
}

/** Waits `ms`, or less when `signal` aborts. */
function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}

export async function checkStreamable(items: readonly TopicRecord[], opts: StreamCheckOptions): Promise<StreamCheckResult> {
  const { fetchPost, gapMs = FORUM_READ_GAP_MS, signal, onProgress, store } = opts
  const todo = items.filter(r => r.firstPostId !== undefined && streamableOf(r) === null)
  const batch = todo.slice(0, STREAM_CHECK_MAX)
  const out: StreamCheckResult = { checked: 0, streamable: 0, left: todo.length, stoppedBecause: 'done', detail: null, retryAfter: null }
  const stop = (why: StreamCheckStop, detail: string | null = null) => {
    out.stoppedBecause = why
    out.detail = detail
    return out
  }

  for (const [i, r] of batch.entries()) {
    if (i > 0)
      await pause(gapMs, signal)
    if (signal?.aborted)
      return stop('cancelled')
    let res: Response
    try {
      res = await fetchPost(r.firstPostId!, signal)
    }
    catch {
      return signal?.aborted ? stop('cancelled') : stop('failed', 'network error')
    }
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after'))
      out.retryAfter = wait > 0 ? Math.ceil(wait) : 60
      return stop('rate-limited')
    }
    if (res.status === 401 || res.status === 403)
      return stop('signed-out')
    let cooked = ''
    // A deleted or hidden first post will never answer: record it as not streamable so it is not asked for again.
    if (res.status !== 404 && res.status !== 410) {
      if (!res.ok)
        return stop('failed', `HTTP ${res.status}`)
      const body = await res.json().catch(() => null)
      if (typeof body?.cooked !== 'string')
        return stop('failed', 'unreadable response')
      cooked = body.cooked
    }
    if (signal?.aborted)
      return stop('cancelled')

    // A parsed document, not innerHTML on an element: nothing in the post is fetched.
    const doc = new DOMParser().parseFromString(cooked, 'text/html')
    const hrefs = linkHrefs(doc)
    await indexPost(topicFromRecord(r), doc.body.textContent ?? '', store, hrefs)
    out.checked++
    out.left--
    if (firstStreamHost(hrefs))
      out.streamable++
    onProgress?.({ done: i + 1, total: batch.length, streamable: out.streamable })
  }
  return out
}
