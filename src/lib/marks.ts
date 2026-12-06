/**
 * Finishes and edges as lists for the Bookmarks panel: every one marked,
 * across the library, newest first, each with where playing it back starts.
 *
 * Nothing is stored here. The marks are the ones the stats keep per video
 * (statsStore: `finishEvents` from C, `edgeEvents` from every edge called
 * while a video played), the same ones the timeline draws. Both have always
 * kept the place in the video; one without (an import, a hand-edited backup)
 * is listed but cannot be played, rather than guessed at.
 *
 * Vue-free so it is unit tested directly.
 */

export type MarkKind = 'finish' | 'edge'

/** A video's marks as the stats keep them (a VideoStat). */
export interface MarkSource {
  videoName: string
  finishEvents?: readonly RawMark[]
  edgeEvents?: readonly RawMark[]
}

interface RawMark {
  /** Seconds into the video. */
  at?: number | null
  /** Wall clock, ms. */
  ts: number
}

export interface Mark {
  /** Survives a rename (the stats move with the video): nobody marks two things in the same millisecond. */
  id: string
  kind: MarkKind
  videoName: string
  /** Wall clock, ms. */
  ts: number
  /** Seconds into the video; null when no place was kept. */
  at: number | null
}

/** How far before a mark playing starts, seconds: the choices the panel offers. */
export const MARK_LEADS = [10, 30, 60] as const
export const DEFAULT_LEAD = 30

export const markId = (kind: MarkKind, ts: number) => `${kind}:${ts}`

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Every finish or every edge across these videos, newest first. */
export function collectMarks(videos: Iterable<MarkSource>, kind: MarkKind): Mark[] {
  const out: Mark[] = []
  const seen = new Set<string>()
  for (const v of videos) {
    const events = kind === 'finish' ? v?.finishEvents : v?.edgeEvents
    if (!v?.videoName || !Array.isArray(events))
      continue
    for (const e of events) {
      // Without a time it cannot be dated, sorted or told apart.
      if (!e || !isNum(e.ts))
        continue
      const id = markId(kind, e.ts)
      if (seen.has(id))
        continue
      seen.add(id)
      out.push({ id, kind, videoName: v.videoName, ts: e.ts, at: isNum(e.at) && e.at >= 0 ? e.at : null })
    }
  }
  return out.sort((a, b) => b.ts - a.ts)
}

/** Where to start playing a mark at `at`: `lead` seconds before it, never before the start. */
export function leadStart(at: number | null, lead: number): number | null {
  if (at === null || !isNum(at))
    return null
  return Math.max(0, at - (isNum(lead) && lead > 0 ? lead : 0))
}

/** Whether a mark can be played: `missing` when its video is not in the library, `no-time` when no place was kept. */
export type MarkState = 'ready' | 'missing' | 'no-time'

export interface MarkRow<E> {
  mark: Mark
  /** Its library video, when it is still there. */
  entry: E | null
  state: MarkState
  /** Where playing it starts, seconds; null unless it is ready. */
  startAt: number | null
}

export interface MarkRowOptions<E> {
  /** The library video by name, or null when it is gone. */
  entryOf: (videoName: string) => E | null
  /** The video loaded now (it plays even when it is not in the library, a dropped file). */
  loaded?: string | null
  /** Seconds before the mark. */
  lead: number
}

export function markRows<E>(marks: readonly Mark[], opts: MarkRowOptions<E>): MarkRow<E>[] {
  return marks.map((mark) => {
    const entry = opts.entryOf(mark.videoName)
    const state: MarkState = mark.at === null
      ? 'no-time'
      : entry || (!!opts.loaded && opts.loaded === mark.videoName) ? 'ready' : 'missing'
    return { mark, entry, state, startAt: state === 'ready' ? leadStart(mark.at, opts.lead) : null }
  })
}

/** "Today, 21:14", "Yesterday, 21:14", "Dec 5, 21:14"; with the year once it is not this one. */
export function markWhen(ts: number, now = Date.now()): string {
  const d = new Date(ts)
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  const midnight = (t: number) => {
    const m = new Date(t)
    m.setHours(0, 0, 0, 0)
    return m.getTime()
  }
  // Rounded, so a day that is 23 or 25 hours long (clocks changing) still counts as one.
  const days = Math.round((midnight(now) - midnight(ts)) / 86_400_000)
  if (days === 0)
    return `Today, ${time}`
  if (days === 1)
    return `Yesterday, ${time}`
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  const date = d.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' })
  return `${date}, ${time}`
}
