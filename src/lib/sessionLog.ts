/**
 * A log of sessions: when each started and ended, what played, the edges
 * and finishes in it, and the heart rate and pace around them.
 *
 * Per-video totals (statsStore) cannot say how long a session ran before a
 * finish, whether edging made it longer, or what was on when it ended, so
 * this keeps one record per session. A session is everything from the first
 * video playing, edge or finish until nothing has played or happened for
 * SESSION_GAP_MS; a video that is playing keeps its session going however
 * long it runs. A paused one doesn't: before 2.4.5 an open video held the
 * session, so a video left paused ran a session on for hours, and its
 * length counted all of it. Now only the time something plays counts
 * (`played`, sessionLength).
 *
 * Logging started with storage schema 4 (see persist.ts), which stamped
 * `since`, so Stats can say which findings only cover sessions since then.
 *
 * Vue-free so it is unit tested directly; the stats store holds the state.
 */

export interface SessionPlay {
  video: string
  /** Wall clock, ms. */
  from: number
  /**
   * How long it played, ms, pauses left out; 0 until it first pauses or
   * closes. Before 2.4.5 how long it stayed open.
   */
  ms: number
}

export interface SessionEdge {
  ts: number
  video: string | null
  /** Seconds into the video, when one was playing. */
  at: number | null
  /** Heart rate at the moment, when a monitor was on. */
  bpm?: number
  /** Who called it: key, heart, programme, rule… */
  source?: string
}

export interface SessionFinish {
  ts: number
  /** '' for one added by hand. */
  video: string
  at: number
  /** The script's stroke rate right there, strokes a minute. */
  spm?: number
  /** How hard the script was going right there against the rest of it, 0–1. */
  moment?: number
  bpm?: number
  /** Highest heart rate over the two minutes before. */
  peakBpm?: number
  /** How long something had played in the session by then, ms (since 2.4.5). */
  played?: number
  /**
   * Added by hand afterwards, for one that happened away from the app (since
   * 2.4.9): no video, no figures, and it never counts in a video's own stats.
   */
  manual?: boolean
}

export interface SessionHeart {
  min: number
  max: number
  mean: number
  /** Readings, about one a second. */
  n: number
}

export interface SessionLog {
  start: number
  /** Last thing that happened; for an open video, when it was last written. */
  end: number
  plays: SessionPlay[]
  edges: SessionEdge[]
  finishes: SessionFinish[]
  heart?: SessionHeart
  /**
   * How long something played in it, ms, pauses left out; written when a
   * video pauses or closes (since 2.4.5, and only once something played).
   */
  played?: number
  /** What the user wrote about it (since 2.4.9). */
  note?: string
  /**
   * Only finishes added by hand (since 2.4.9): it never ran in the app, so
   * nothing that happens later joins it, and it has no length.
   */
  manual?: boolean
}

export interface SessionHistory {
  /** When logging began. */
  since: number
  sessions: SessionLog[]
  /** When each device was connected (since 2.4.8): a session's toys, and how long a device was on. */
  links?: DeviceLink[]
}

export type LinkKind = 'tcode' | 'tcode-net' | 'intiface' | 'handy' | 'coyote' | 'autoblow' | 'ossm' | 'heart'

/** A device that was connected from `from` to `to` (wall clock, ms). */
export interface DeviceLink {
  kind: LinkKind
  name: string
  from: number
  /** While still connected, when that was last written. */
  to: number
  /** Still connected when written. */
  open?: boolean
}

export const MAX_LINKS = 1000

const LINK_KINDS: readonly LinkKind[] = ['tcode', 'tcode-net', 'intiface', 'handy', 'coyote', 'autoblow', 'ossm', 'heart']

/** A quarter of an hour with nothing playing and nothing called ends a session. A paused video counts as nothing playing. */
export const SESSION_GAP_MS = 15 * 60_000
export const MAX_SESSIONS = 500
/** Per session, so one marathon cannot grow without bound. */
export const MAX_ITEMS = 300
/** A session's note, at most. */
export const NOTE_MAX = 2000

export function emptyHistory(now = Date.now()): SessionHistory {
  return { since: now, sessions: [] }
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function normaliseLinks(raw: unknown): DeviceLink[] {
  if (!Array.isArray(raw))
    return []
  return raw
    .filter((l): l is DeviceLink => !!l && LINK_KINDS.includes(l.kind) && typeof l.name === 'string' && isNum(l.from) && isNum(l.to) && l.to >= l.from)
    .slice(-MAX_LINKS)
}

/** Whatever storage holds, as a history that is safe to read. */
export function normaliseHistory(raw: unknown, now = Date.now()): SessionHistory {
  const r = raw as Partial<SessionHistory> | null
  if (!r || typeof r !== 'object' || !Array.isArray(r.sessions))
    return emptyHistory(now)
  const sessions = r.sessions.filter((s): s is SessionLog =>
    !!s && isNum(s.start) && isNum(s.end) && Array.isArray(s.plays) && Array.isArray(s.edges) && Array.isArray(s.finishes))
  for (const s of sessions) {
    if (s.note !== undefined && typeof s.note !== 'string')
      delete s.note
    else if (s.note !== undefined)
      s.note = s.note.slice(0, NOTE_MAX)
    if (s.manual !== undefined && s.manual !== true)
      delete s.manual
  }
  const links = normaliseLinks(r.links)
  return { since: isNum(r.since) ? r.since : now, sessions: sessions.slice(-MAX_SESSIONS), ...(links.length ? { links } : {}) }
}

/**
 * The session something happening at `now` belongs to: the last one, if it
 * is still going (a video open, or the last thing within the gap), else a
 * new one. Never one of finishes added by hand: those didn't run here, and
 * what plays next is a session of its own. Mutates `h`.
 */
export function sessionAt(h: SessionHistory, now: number, open: boolean): SessionLog {
  const last = h.sessions[h.sessions.length - 1]
  if (last && !last.manual && (open || now - last.end < SESSION_GAP_MS)) {
    last.end = Math.max(last.end, now)
    return last
  }
  const s: SessionLog = { start: now, end: now, plays: [], edges: [], finishes: [] }
  h.sessions.push(s)
  if (h.sessions.length > MAX_SESSIONS)
    h.sessions.splice(0, h.sessions.length - MAX_SESSIONS)
  return s
}

/** The running session's start, or null when there is none. */
export function currentSessionStart(h: SessionHistory, now: number, open: boolean): number | null {
  const last = h.sessions[h.sessions.length - 1]
  if (!last || last.manual)
    return null
  return open || now - last.end < SESSION_GAP_MS ? last.start : null
}

export function pushCapped<T>(list: T[], item: T) {
  list.push(item)
  if (list.length > MAX_ITEMS)
    list.splice(0, list.length - MAX_ITEMS)
}

/** Running heart-rate figures, folded into a session when it is written. */
export interface HeartAcc { sum: number, n: number, min: number, max: number }

export function emptyHeartAcc(): HeartAcc {
  return { sum: 0, n: 0, min: Number.POSITIVE_INFINITY, max: 0 }
}

export function addHeart(acc: HeartAcc, bpm: number) {
  acc.sum += bpm
  acc.n++
  acc.min = Math.min(acc.min, bpm)
  acc.max = Math.max(acc.max, bpm)
}

/** Fold readings into a session's heart summary, and empty the accumulator. */
export function foldHeart(s: SessionLog, acc: HeartAcc) {
  if (!acc.n)
    return
  const h = s.heart
  const n = (h?.n ?? 0) + acc.n
  const mean = ((h ? h.mean * h.n : 0) + acc.sum) / n
  s.heart = {
    min: Math.min(h?.min ?? Number.POSITIVE_INFINITY, acc.min),
    max: Math.max(h?.max ?? 0, acc.max),
    mean: Math.round(mean * 10) / 10,
    n,
  }
  Object.assign(acc, emptyHeartAcc())
}

/** How long a session ran, ms: the time something played in it, or for an older one (or one with only edges) start to end. */
export function sessionLength(s: SessionLog): number {
  return s.played ?? Math.max(0, s.end - s.start)
}

/**
 * How far into the session its first finish came, ms (playing time, as
 * sessionLength); null with none. One added by hand doesn't count: how long
 * anything had played by then isn't known.
 */
export function toFirstFinish(s: SessionLog): number | null {
  const marked = s.finishes.filter(f => !f.manual)
  if (!marked.length)
    return null
  const first = marked.reduce((a, f) => (f.ts < a.ts ? f : a))
  return first.played ?? Math.max(0, first.ts - s.start)
}

// ─── A finish marked late ─────────────────────────────────────────────────────

/** The setting's most, seconds. */
export const MAX_FINISH_BACK = 60

/**
 * When a finish marked now with the setting "Mark finishes this much
 * earlier" happened: `backSec` before now, but never before the running
 * session began (the graph would put it outside the session).
 */
export function finishMoment(now: number, backSec: number, sessionStart: number | null): number {
  const back = Math.max(0, Math.min(MAX_FINISH_BACK, isNum(backSec) ? backSec : 0))
  const ts = Math.round(now - back * 1000)
  return sessionStart !== null && sessionStart <= now ? Math.max(sessionStart, ts) : ts
}

/** A stretch of playing, wall clock ms. */
export interface PlayStretch { from: number, to: number }

/** How long something played between `from` and `to`, ms, from the stretches it played in. */
export function playedWithin(stretches: readonly PlayStretch[], from: number, to: number): number {
  let ms = 0
  for (const s of stretches)
    ms += Math.max(0, Math.min(to, s.to) - Math.max(from, s.from))
  return ms
}

/** A heart reading at a moment, wall clock ms. */
export interface HeartPoint { at: number, bpm: number }

/** The heart rate at `ts`: the last reading at or before it, when it is no older than `within` ms. */
export function heartAt(points: readonly HeartPoint[], ts: number, within = 5000): number | null {
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]
    if (p.at > ts)
      continue
    return ts - p.at <= within ? Math.round(p.bpm) : null
  }
  return null
}

/** The highest heart rate between `from` and `to`; null with no reading in it. */
export function heartPeak(points: readonly HeartPoint[], from: number, to: number): number | null {
  let top: number | null = null
  for (const p of points) {
    if (p.at >= from && p.at <= to)
      top = Math.max(top ?? 0, p.bpm)
  }
  return top === null ? null : Math.round(top)
}

// ─── Finishes added by hand ───────────────────────────────────────────────────

/** Where to put a finish at `ts` in a list kept in time order. */
function insertByTs<T extends { ts: number }>(list: T[], item: T) {
  let i = list.length
  while (i > 0 && list[i - 1].ts > item.ts)
    i--
  list.splice(i, 0, item)
  if (list.length > MAX_ITEMS)
    list.splice(0, list.length - MAX_ITEMS)
}

/**
 * A finish that happened away from the app, added afterwards so the calendar
 * keeps track. It goes into the session that was running then (the one
 * still going counts up to `now`), or one of finishes added by hand within
 * the gap before it, or else a new session of its own, marked as added by
 * hand, in its place by time: never after the running one, which `sessionAt`
 * goes on joining. `runningStart` is the running session's start, null with
 * none. Returns the session it went into. Mutates `h`.
 */
export function addManualFinish(h: SessionHistory, ts: number, now: number, runningStart: number | null): SessionLog {
  // Its time is also how it is found again (to take it back): one of its own.
  while (h.sessions.some(s => s.finishes.some(f => f.ts === ts)))
    ts++
  const f: SessionFinish = { ts, video: '', at: 0, manual: true }
  const ran = h.sessions.find(s => !s.manual && s.start <= ts && (ts <= s.end || (s.start === runningStart && ts <= now)))
  if (ran) {
    ran.end = Math.max(ran.end, ts)
    insertByTs(ran.finishes, f)
    return ran
  }
  // The one just before it, when that is one of finishes added by hand too.
  const byHand = h.sessions.findLast(s => s.start <= ts)
  if (byHand?.manual && ts - byHand.end < SESSION_GAP_MS) {
    byHand.end = Math.max(byHand.end, ts)
    insertByTs(byHand.finishes, f)
    return byHand
  }
  const s: SessionLog = { start: ts, end: ts, plays: [], edges: [], finishes: [f], played: 0, manual: true }
  let i = h.sessions.length
  while (i > 0 && h.sessions[i - 1].start > ts)
    i--
  h.sessions.splice(i, 0, s)
  if (h.sessions.length > MAX_SESSIONS)
    h.sessions.splice(0, h.sessions.length - MAX_SESSIONS)
  return s
}

/**
 * Take back a finish added by hand. A session of them with none left (and no
 * note) goes too. Returns whether there was one.
 */
export function removeManualFinish(h: SessionHistory, ts: number): boolean {
  for (let i = 0; i < h.sessions.length; i++) {
    const s = h.sessions[i]
    const k = s.finishes.findIndex(f => f.manual && f.ts === ts)
    if (k < 0)
      continue
    s.finishes.splice(k, 1)
    if (s.manual && !s.finishes.length && !s.note?.trim())
      h.sessions.splice(i, 1)
    return true
  }
  return false
}
