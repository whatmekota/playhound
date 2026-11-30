import { FORUM_READ_GAP_MS, INDEX_PAGES_MAX } from './eroscripts'
import { pause } from './pause'

/**
 * "Load older topics" in All topics: reads the forum's latest list page by page into the topic index, so
 * the local search and filters reach further back than what was scrolled to. One GET per page,
 * strictly one after the other with FORUM_READ_GAP_MS between, at most INDEX_PAGES_MAX per call,
 * never retried. Started by a click, never on its own; a 429 or a lost session stops it at once.
 */
export type CrawlStop = 'done' | 'end' | 'cancelled' | 'rate-limited' | 'signed-out' | 'failed'

export interface CrawlResult {
  /** List pages read and indexed in this call. */
  pages: number
  /** Topics those pages held. */
  topics: number
  /** The page the next call continues from. */
  next: number
  /** 'done' hit the cap, 'end' ran out of pages. */
  stoppedBecause: CrawlStop
  /** What went wrong when it stopped as 'failed'. */
  detail: string | null
  /** Seconds the forum asked us to wait, after a 429. */
  retryAfter: number | null
}

export interface CrawlOptions {
  /** The page to begin at (0 is the newest). */
  from: number
  /** One GET of a list page in the view's transport; the raw answer, so a 429 can be seen. */
  fetchPage: (page: number, signal?: AbortSignal) => Promise<Response>
  /** One page's JSON: index its topics, say how many it held and whether another page follows. Throws when it cannot store them. */
  take: (data: any) => Promise<{ topics: number, more: boolean }>
  maxPages?: number
  gapMs?: number
  signal?: AbortSignal
  /** After each page. */
  onProgress?: (p: { done: number, total: number, topics: number }) => void
}

export async function crawlPages(opts: CrawlOptions): Promise<CrawlResult> {
  const { from, fetchPage, take, gapMs = FORUM_READ_GAP_MS, signal, onProgress } = opts
  const total = Math.min(Math.max(1, opts.maxPages ?? INDEX_PAGES_MAX), INDEX_PAGES_MAX)
  const out: CrawlResult = { pages: 0, topics: 0, next: from, stoppedBecause: 'done', detail: null, retryAfter: null }
  const stop = (why: CrawlStop, detail: string | null = null) => {
    out.stoppedBecause = why
    out.detail = detail
    return out
  }

  for (let i = 0; i < total; i++) {
    if (i > 0)
      await pause(gapMs, signal)
    if (signal?.aborted)
      return stop('cancelled')
    let res: Response
    try {
      res = await fetchPage(out.next, signal)
    }
    catch {
      return signal?.aborted ? stop('cancelled') : stop('failed', 'network error')
    }
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after'))
      out.retryAfter = wait > 0 ? Math.ceil(wait) : 60
      return stop('rate-limited')
    }
    // The forum answers a logged-out visitor with a 404 for the category lists.
    if (res.status === 401 || res.status === 403 || res.status === 404)
      return stop('signed-out')
    if (!res.ok)
      return stop('failed', `HTTP ${res.status}`)
    const data = await res.json().catch(() => null)
    if (!data || typeof data !== 'object')
      return stop('failed', 'unreadable response')
    if (signal?.aborted)
      return stop('cancelled')
    let got: { topics: number, more: boolean }
    try {
      got = await take(data)
    }
    catch {
      return stop('failed', 'could not save the topics')
    }
    out.pages++
    out.topics += got.topics
    out.next++
    onProgress?.({ done: out.pages, total, topics: out.topics })
    if (!got.more)
      return stop('end')
  }
  return out
}

/** One line for the result, for the bar under the toolbar. */
export function crawlSummary(r: CrawlResult): string {
  const read = `${r.topics} ${r.topics === 1 ? 'topic' : 'topics'} from ${r.pages} ${r.pages === 1 ? 'page' : 'pages'}`
  switch (r.stoppedBecause) {
    case 'done': return `Indexed ${read}.`
    case 'end': return `Indexed ${read}. That was the last page: everything the forum lists is in the index.`
    case 'cancelled': return `Stopped. Indexed ${read}.`
    case 'rate-limited': return `EroScripts is rate limiting you; try again in ${r.retryAfter ?? 60}s. Indexed ${read}.`
    case 'signed-out': return `EroScripts treats you as signed out. Indexed ${read}.`
    case 'failed': return `Stopped: ${r.detail ?? 'something went wrong'}. Indexed ${read}.`
  }
}
