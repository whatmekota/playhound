/**
 * The Downloads list: what runs, what failed and what finished, from the
 * jobs of usePostDownload, and what its indicator in the nav shows.
 *
 * Vue-free so it is unit tested directly.
 */

export type JobPhase = 'scripts' | 'video' | 'done' | 'error'

/** What of a job the list reads (usePostDownload's DownloadJob has these). */
export interface JobLike {
  phase: JobPhase
  /** The proxy is still putting an HLS stream together: no size to count towards yet. */
  packaging?: boolean
  received: number
  total: number | null
  startedAt: number
  endedAt?: number
}

export const isRunning = (j: Pick<JobLike, 'phase'>) => j.phase === 'scripts' || j.phase === 'video'

/** How far one job is, 0 to 1, or null when that can't be told (packaging a stream, a size nobody gave). */
export function jobProgress(j: JobLike): number | null {
  if (j.phase === 'done')
    return 1
  if (!isRunning(j) || j.packaging || !j.total)
    return null
  return Math.min(1, j.received / j.total)
}

const RANK: Record<JobPhase, number> = { scripts: 0, video: 0, error: 1, done: 2 }

/**
 * The list's order: running first, in the order they started; then the
 * failed and then the finished ones, the latest first, so what just
 * happened is at the top of its group.
 */
export function listOrder<T extends JobLike>(jobs: Iterable<T>): T[] {
  return [...jobs].sort((a, b) => RANK[a.phase] - RANK[b.phase]
    || (isRunning(a) ? a.startedAt - b.startedAt : (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt)))
}

export interface DownloadsSummary {
  running: number
  failed: number
  done: number
  /**
   * Of the running downloads whose size is known, how much has arrived,
   * 0 to 1; null when none of them has a size to measure against.
   */
  progress: number | null
}

/** What the Downloads indicator shows: how many in each state, and how far the running ones are together. */
export function downloadsSummary(jobs: Iterable<JobLike>): DownloadsSummary {
  const out: DownloadsSummary = { running: 0, failed: 0, done: 0, progress: null }
  let received = 0
  let total = 0
  for (const j of jobs) {
    if (isRunning(j)) {
      out.running++
      if (j.total && !j.packaging) {
        received += Math.min(j.received, j.total)
        total += j.total
      }
    }
    else if (j.phase === 'error') {
      out.failed++
    }
    else {
      out.done++
    }
  }
  if (total > 0)
    out.progress = received / total
  return out
}

/** The summary in words, for the indicator's tooltip and the screen reader: "2 downloading, 1 failed". */
export function summaryText(s: DownloadsSummary): string {
  const parts: string[] = []
  if (s.running)
    parts.push(`${s.running} downloading`)
  if (s.failed)
    parts.push(`${s.failed} failed`)
  if (!parts.length && s.done)
    parts.push(`${s.done} finished`)
  return parts.join(', ') || 'Nothing yet'
}

/** The short status beside "Downloads" in the nav: how far the running ones are, else what failed, else nothing. */
export function summaryShort(s: DownloadsSummary): string {
  if (s.running)
    return s.progress !== null ? `${Math.floor(s.progress * 100)}%` : `${s.running}`
  if (s.failed)
    return `${s.failed} failed`
  return ''
}
