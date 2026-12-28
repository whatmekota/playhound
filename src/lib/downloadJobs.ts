/**
 * The Downloads page: what runs, what waits its turn, what is paused or
 * failed and what finished, from the jobs of usePostDownload, and what its
 * indicator in the nav shows.
 *
 * Vue-free so it is unit tested directly.
 */

/**
 * queued: waiting for one of the downloads at a time to finish (Downloads →
 * At the same time). paused: stopped on purpose, kept to go on. A failed one
 * may be kept to go on too (`resumable`).
 */
export type JobPhase = 'queued' | 'scripts' | 'video' | 'paused' | 'done' | 'error'

/** What of a job the list reads (usePostDownload's DownloadJob has these). */
export interface JobLike {
  phase: JobPhase
  /** The proxy is still putting an HLS stream together: no size to count towards yet. */
  packaging?: boolean
  /** Waiting its turn: its place in the queue, 1 first. */
  queuePosition?: number
  received: number
  total: number | null
  /** On disk, in order: where a resume goes on from. */
  written?: number
  /** Bytes a second, while it runs. */
  speed?: number
  resumable?: boolean
  startedAt: number
  endedAt?: number
}

export const isRunning = (j: Pick<JobLike, 'phase'>) => j.phase === 'scripts' || j.phase === 'video'
/** Running, or waiting its turn: not over, and not stopped. */
export const isActive = (j: Pick<JobLike, 'phase'>) => isRunning(j) || j.phase === 'queued'
/** Paused, or failed with what came kept: Resume goes on from there. */
export const canResume = (j: Pick<JobLike, 'phase' | 'resumable'>) => j.phase === 'paused' || (j.phase === 'error' && !!j.resumable)

/** How far one job is, 0 to 1, or null when that can't be told (packaging a stream, a size nobody gave). */
export function jobProgress(j: JobLike): number | null {
  if (j.phase === 'done')
    return 1
  if (!isRunning(j) || j.packaging || !j.total)
    return null
  return Math.min(1, j.received / j.total)
}

/** How far a paused or kept failed one got, on disk, 0 to 1; null when its size is unknown or nothing is kept. */
export function keptProgress(j: JobLike): number | null {
  if (!canResume(j) || !j.total || !j.written)
    return null
  return Math.min(1, j.written / j.total)
}

/** Time left at the speed it goes now, in seconds; null when it can't be told. */
export function jobEta(j: JobLike): number | null {
  if (!isRunning(j) || j.packaging || !j.total || !j.speed || j.speed < 1)
    return null
  return Math.max(0, (j.total - j.received) / j.speed)
}

const RANK: Record<JobPhase, number> = { scripts: 0, video: 0, queued: 1, paused: 2, error: 3, done: 4 }

/**
 * The list's order: running first, in the order they started; then those
 * waiting their turn, in the queue's order (which can be changed: Move to
 * top, dragging); then the paused, the failed and the finished ones, the
 * latest first, so what just happened is at the top of its group.
 */
export function listOrder<T extends JobLike>(jobs: Iterable<T>): T[] {
  const place = (j: T) => j.queuePosition ?? Number.MAX_SAFE_INTEGER
  return [...jobs].sort((a, b) => RANK[a.phase] - RANK[b.phase]
    || (a.phase === 'queued' ? place(a) - place(b) : 0)
    || (isActive(a) ? a.startedAt - b.startedAt : (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt)))
}

export interface DownloadsSummary {
  running: number
  queued: number
  paused: number
  failed: number
  done: number
  /**
   * Of the running downloads whose size is known, how much has arrived,
   * 0 to 1; null when none of them has a size to measure against.
   */
  progress: number | null
  /** All the running ones together, bytes a second. */
  speed: number
  /**
   * Bytes downloaded across the list: a finished one's size, what a running
   * one has received, what a paused or failed one keeps on disk.
   */
  downloaded: number
}

/** What the Downloads indicator shows: how many in each state, how far the running ones are together, and how fast. */
export function downloadsSummary(jobs: Iterable<JobLike>): DownloadsSummary {
  const out: DownloadsSummary = { running: 0, queued: 0, paused: 0, failed: 0, done: 0, progress: null, speed: 0, downloaded: 0 }
  let received = 0
  let total = 0
  for (const j of jobs) {
    out.downloaded += j.phase === 'done'
      ? (j.total ?? j.received)
      : isRunning(j) && !j.packaging
        ? (j.total ? Math.min(j.received, j.total) : j.received)
        : (j.written ?? 0)
    if (isRunning(j)) {
      out.running++
      out.speed += j.speed ?? 0
      if (j.total && !j.packaging) {
        received += Math.min(j.received, j.total)
        total += j.total
      }
    }
    else if (j.phase === 'queued') {
      out.queued++
    }
    else if (j.phase === 'paused') {
      out.paused++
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

/** The summary in words, for the indicator's tooltip and the screen reader: "2 downloading, 1 waiting, 1 failed". */
export function summaryText(s: DownloadsSummary): string {
  const parts: string[] = []
  if (s.running)
    parts.push(`${s.running} downloading`)
  if (s.queued)
    parts.push(`${s.queued} waiting`)
  if (s.paused)
    parts.push(`${s.paused} paused`)
  if (s.failed)
    parts.push(`${s.failed} failed`)
  if (!parts.length && s.done)
    parts.push(`${s.done} finished`)
  return parts.join(', ') || 'Nothing yet'
}

/** The short status beside "Downloads" in the nav: how far the running ones are, else what failed, else what waits. */
export function summaryShort(s: DownloadsSummary): string {
  if (s.running)
    return s.progress !== null ? `${Math.floor(s.progress * 100)}%` : `${s.running}`
  if (s.failed)
    return `${s.failed} failed`
  if (s.queued)
    return `${s.queued} waiting`
  if (s.paused)
    return `${s.paused} paused`
  return ''
}

/** A speed in words: "8.4 MB/s", "512 KB/s". */
export function formatSpeed(bps: number): string {
  if (!bps || bps < 1)
    return '0 KB/s'
  if (bps >= 1024 * 1024)
    return `${(bps / 1024 / 1024).toFixed(bps >= 100 * 1024 * 1024 ? 0 : 1)} MB/s`
  return `${Math.max(1, Math.round(bps / 1024))} KB/s`
}

/** Seconds as "1 h 4 min", "3 min 20 s", "12 s". */
export function formatEta(seconds: number): string {
  const s = Math.round(seconds)
  if (s < 60)
    return `${s} s`
  if (s < 3600)
    return `${Math.floor(s / 60)} min${s % 60 && s < 600 ? ` ${s % 60} s` : ''}`
  const m = Math.round((s % 3600) / 60)
  return `${Math.floor(s / 3600)} h${m ? ` ${m} min` : ''}`
}
