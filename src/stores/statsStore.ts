import type { LinkKind, PlayStretch, SessionFinish, SessionHistory, SessionLog } from '~/lib/sessionLog'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { countMoment } from '~/composables/achievementEvents'
import { heartRate, heartSparkline, heartTimeline } from '~/composables/useHeartRate'
import { traceDb } from '~/lib/idb'
import { KEYS } from '~/lib/persist'
import {
  addHeart,
  addManualFinish as addManual,
  currentSessionStart,
  emptyHeartAcc,
  emptyHistory,
  finishMoment,
  foldHeart,
  heartAt,
  heartPeak,
  MAX_LINKS,
  normaliseHistory,
  NOTE_MAX,
  playedWithin,
  pushCapped,
  removeManualFinish as removeManual,
  sessionAt,
} from '~/lib/sessionLog'
import { dayKey } from '~/lib/time'
import { useSessionControlStore } from './sessionControlStore'

export { dayKey }

export interface FinishEvent {
  at: number // seconds into video
  ts: number // unix timestamp
}

export interface VideoStat {
  videoName: string
  totalPlays: number
  totalWatchedMs: number
  finishEvents: FinishEvent[]
  /** Edges called while this video played; absent in older data. */
  edgeEvents?: FinishEvent[]
  lastPlayedAt: number
}

const STORAGE_KEY = KEYS.stats.key
const DAILY_KEY = KEYS.statsDaily.key
const SESSIONS_KEY = KEYS.statsSessions.key

/** Watch time and plays for one local calendar day, keyed `YYYY-MM-DD`. */
export interface DayStat {
  ms: number
  plays: number
}

/** What else is known about a finish at the moment it is marked. */
export interface FinishContext {
  spm?: number
  moment?: number
  /**
   * How long ago it happened, seconds ("Mark finishes this much earlier"):
   * its time, the session's playing time and the heart rate are taken from
   * then. `atSeconds` is already where the video was then.
   */
  back?: number
}

/** How far back the heart rate's peak before a finish is looked for. */
const PEAK_WINDOW_MS = 2 * 60_000

function load<T>(key: string): T {
  try { return JSON.parse(localStorage.getItem(key) ?? '{}') }
  catch { return {} as T }
}

export const useStatsStore = defineStore('stats', () => {
  const stats = ref<Record<string, VideoStat>>(load(STORAGE_KEY))
  // Per-video totals cannot say *when* anything was watched, so the dashboard's
  // per-day chart needs its own log. It starts empty for existing data.
  const daily = ref<Record<string, DayStat>>(load(DAILY_KEY))
  /** The open video, playing or not. */
  let sessionKey: string | null = null
  /** Since when it has been playing, ms; null while it is paused. Only this time counts. */
  let playingSince: number | null = null
  /** Its entry in the session log's plays: the session (by its start) and the entry's `from`. */
  let playRef: { start: number, from: number } | null = null
  /** What is playing now, since when: written to the totals when it pauses or closes. Null while paused. */
  const live = ref<{ videoName: string, since: number } | null>(null)
  /** The last few stretches something played, for how much of the last minute or so it played (a finish marked late). */
  let stretches: PlayStretch[] = []

  watch(stats, v => localStorage.setItem(STORAGE_KEY, JSON.stringify(v)), { deep: true })
  watch(daily, v => localStorage.setItem(DAILY_KEY, JSON.stringify(v)), { deep: true })

  // ─── Sessions ──────────────────────────────────────────────────────────────
  // One record per session (see lib/sessionLog). Written when something
  // happens in it, never per frame: heart readings gather in `heartAcc` and
  // are folded in with the next write.
  const storedHistory = localStorage.getItem(SESSIONS_KEY)
  const history = ref<SessionHistory>(normaliseHistory(storedHistory ? load(SESSIONS_KEY) : null))
  if (storedHistory === null)
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(history.value))
  watch(history, v => localStorage.setItem(SESSIONS_KEY, JSON.stringify(v)), { deep: true })
  // A device still connected when the app closed: it let go then, at the last
  // time it was written (linkTouch keeps that within a minute).
  for (const l of history.value.links ?? [])
    delete l.open
  const heartAcc = emptyHeartAcc()
  /** Bumped on every finish marked, for whoever wants to react (rules). */
  const finishSeq = ref(0)
  /** Goes up when a marked finish is taken back. */
  const finishUndoSeq = ref(0)

  /** The session something happening now belongs to, with heart readings folded in. */
  function sessionNow(now = Date.now()): SessionLog {
    const s = sessionAt(history.value, now, playingSince !== null)
    foldHeart(s, heartAcc)
    return s
  }

  /** When the running session started, ms; null when there is none. */
  function sessionStartedAt(now = Date.now()): number | null {
    return currentSessionStart(history.value, now, playingSince !== null)
  }

  /**
   * How far into the running session, minutes: the time something has
   * played in it, or start to now when nothing has (only edges, a
   * programme). Null with no session. What the rules' "minutes" go by.
   */
  function sessionMinutes(now = Date.now()): number | null {
    const start = sessionStartedAt(now)
    const last = history.value.sessions.at(-1)
    if (start === null || !last)
      return null
    const stretch = playingSince !== null ? Math.max(0, now - playingSince) : 0
    const ms = last.played !== undefined || playingSince !== null ? (last.played ?? 0) + stretch : now - start
    return ms / 60_000
  }

  watch(() => heartRate.bpm, (bpm) => {
    if (bpm && sessionStartedAt() !== null)
      addHeart(heartAcc, bpm)
  })

  function ensureDay(key: string): DayStat {
    return (daily.value[key] ??= { ms: 0, plays: 0 })
  }

  /** Split a session across the days it spans, so one late night is not all "today". */
  function logWatched(from: number, to: number) {
    let t = from
    while (t < to) {
      const d = new Date(t)
      const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
      const end = Math.min(to, midnight)
      ensureDay(dayKey(t)).ms += end - t
      t = end
    }
  }

  function ensureEntry(videoName: string): VideoStat {
    if (!stats.value[videoName]) {
      stats.value[videoName] = {
        videoName,
        totalPlays: 0,
        totalWatchedMs: 0,
        finishEvents: [],
        lastPlayedAt: 0,
      }
    }
    return stats.value[videoName]
  }

  /** A video opened (a play), playing already or not; its time counts from when it plays (setPlaying). */
  function startSession(videoName: string, playing = false) {
    endSession()
    const now = Date.now()
    sessionKey = videoName
    const entry = ensureEntry(videoName)
    entry.totalPlays++
    entry.lastPlayedAt = now
    ensureDay(dayKey(now)).plays++
    if (playing)
      setPlaying(true, now)
  }

  /**
   * The open video started or stopped playing. Only the time between
   * counts, as watched and in the session; a paused video doesn't hold the
   * session either, so one left paused ends it after the gap.
   */
  function setPlaying(on: boolean, now = Date.now()) {
    if (!sessionKey || on === (playingSince !== null))
      return
    if (!on)
      return flushPlay(now)
    // Before it counts as playing, or it would always join the last session.
    const s = sessionNow(now)
    // Its first play, or the session it was in ended while it was paused.
    if (playRef?.start !== s.start) {
      pushCapped(s.plays, { video: sessionKey, from: now, ms: 0 })
      playRef = { start: s.start, from: now }
    }
    playingSince = now
    live.value = { videoName: sessionKey, since: now }
  }

  /** The playing stretch so far into the totals, the day and the session; then paused. */
  function flushPlay(now = Date.now()) {
    if (playingSince === null || !sessionKey)
      return
    const from = playingSince
    const ms = Math.max(0, now - from)
    stretches = [...stretches.filter(x => now - x.to < 5 * 60_000).slice(-9), { from, to: now }]
    ensureEntry(sessionKey).totalWatchedMs += ms
    logWatched(from, now)
    // Still playing here, so it joins the session it played in.
    const s = sessionNow(now)
    s.played = (s.played ?? 0) + ms
    const ref = playRef
    const play = ref?.start === s.start ? s.plays.findLast(p => p.video === sessionKey && p.from === ref.from) : undefined
    if (play)
      play.ms += ms
    playingSince = null
    live.value = null
  }

  function endSession() {
    flushPlay()
    sessionKey = null
    playRef = null
  }

  function recordFinish(videoName: string, atSeconds: number, ctx: FinishContext = {}): FinishEvent {
    const now = Date.now()
    const back = ctx.back ?? 0
    // Marked late: when it happened, though not before the session began.
    const ts = back > 0 ? finishMoment(now, back, sessionStartedAt(now)) : now
    if (back > 0)
      countMoment('finish-back')
    const entry = ensureEntry(videoName)
    const event = { at: atSeconds, ts }
    entry.finishEvents.push(event)

    const f: SessionFinish = { ts, video: videoName, at: atSeconds }
    if (ctx.spm !== undefined && Number.isFinite(ctx.spm))
      f.spm = Math.round(ctx.spm)
    if (ctx.moment !== undefined && Number.isFinite(ctx.moment))
      f.moment = Math.round(ctx.moment * 100) / 100
    const heart = heartThen(ts, now)
    if (heart.bpm) {
      f.bpm = heart.bpm
      if (heart.peak)
        f.peakBpm = heart.peak
    }
    const s = sessionNow(ts)
    // Into the session by playing time, as its length (sessionLength), less
    // what played after it happened.
    if (s.played !== undefined || playingSince !== null) {
      const sofar = (s.played ?? 0) + (playingSince !== null ? Math.max(0, now - playingSince) : 0)
      const since = ts < now ? playedWithin([...stretches, ...(playingSince !== null ? [{ from: playingSince, to: now }] : [])], ts, now) : 0
      f.played = Math.max(0, sofar - since)
    }
    pushCapped(s.finishes, f)
    finishSeq.value++
    return event
  }

  /**
   * The heart rate at `ts` and its peak over the two minutes before: from the
   * readings kept a second apart, for a finish marked late; as it is now
   * when those don't reach back that far, or for one marked now.
   */
  function heartThen(ts: number, now: number): { bpm: number | null, peak: number | null } {
    const recent = heartSparkline.value
    const peakNow = recent.length ? Math.round(Math.max(...recent)) : null
    if (now - ts < 1000)
      return { bpm: heartRate.bpm, peak: peakNow }
    const points = heartTimeline.value
    const bpm = heartAt(points, ts)
    if (bpm !== null)
      return { bpm, peak: heartPeak(points, ts - PEAK_WINDOW_MS, ts) ?? bpm }
    // The sparkline has one a second, the newest last.
    const back = Math.round((now - ts) / 1000)
    const then = recent.length > back ? recent.slice(0, recent.length - back) : []
    if (then.length)
      return { bpm: Math.round(then[then.length - 1]), peak: Math.round(Math.max(...then)) }
    return { bpm: heartRate.bpm, peak: peakNow }
  }

  /** Take back a finish marked by mistake. */
  function removeFinish(videoName: string, ts: number) {
    finishUndoSeq.value++
    const entry = stats.value[videoName]
    if (entry)
      entry.finishEvents = entry.finishEvents.filter(f => f.ts !== ts)
    for (const s of history.value.sessions) {
      if (s.finishes.some(f => f.ts === ts && f.video === videoName))
        s.finishes = s.finishes.filter(f => !(f.ts === ts && f.video === videoName))
    }
  }

  // ─── By hand ───────────────────────────────────────────────────────────────
  // Finishes added afterwards (Stats → History), for ones away from the app,
  // and a note on each session. Only in the session log: a video's own stats
  // and the rules don't hear of a finish added by hand.

  /** A finish at `ts` (wall clock, ms; not later than now), added by hand. Returns the session it went into. */
  function addManualFinish(ts: number, now = Date.now()): SessionLog {
    return addManual(history.value, Math.min(Math.round(ts), now), now, sessionStartedAt(now))
  }

  /** Take back a finish added by hand; a session of those with nothing left goes too. */
  function removeManualFinish(ts: number): boolean {
    return removeManual(history.value, ts)
  }

  /** What the user wrote about a session. */
  function setNote(start: number, text: string) {
    const s = history.value.sessions.find(x => x.start === start)
    if (!s)
      return
    const note = text.slice(0, NOTE_MAX)
    if (note.trim())
      s.note = note
    else
      delete s.note
  }

  // ─── Device links ──────────────────────────────────────────────────────────
  // When each device was connected, for the History tab (a session's toys,
  // how long a device was on). useSessionHistory follows the devices.

  /** A device connected. */
  function linkUp(kind: LinkKind, name: string, now = Date.now()) {
    const links = (history.value.links ??= [])
    if (links.some(l => l.open && l.kind === kind && l.name === name))
      return
    links.push({ kind, name, from: now, to: now, open: true })
    if (links.length > MAX_LINKS)
      links.splice(0, links.length - MAX_LINKS)
  }

  /** A device let go; without a name, every one of that kind. */
  function linkDown(kind: LinkKind, name?: string, now = Date.now()) {
    for (const l of history.value.links ?? []) {
      if (l.open && l.kind === kind && (name === undefined || l.name === name)) {
        l.to = Math.max(l.from, now)
        delete l.open
      }
    }
  }

  /** Still connected: written now, so a crash loses at most the time since. */
  function linkTouch(now = Date.now()) {
    for (const l of history.value.links ?? []) {
      if (l.open)
        l.to = Math.max(l.from, now)
    }
  }

  /**
   * Take a session out of the history (one logged by mistake), with its
   * graph. Not the one still going: what happens next would join the one
   * before it.
   */
  function deleteSession(start: number, now = Date.now()): boolean {
    if (sessionStartedAt(now) === start)
      return false
    const i = history.value.sessions.findIndex(x => x.start === start)
    if (i < 0)
      return false
    history.value.sessions.splice(i, 1)
    void traceDb.del(start).catch(() => {})
    return true
  }

  // ─── Edges ─────────────────────────────────────────────────────────────────
  // Whoever calls an edge — a key, the phone, a heart-rate guard, a programme
  // — goes through the session control log, so follow that rather than ask
  // every caller to report here too.
  const control = useSessionControlStore()
  let edgesSeen = control.edges.length
  watch(() => control.edges.length, (n) => {
    if (n < edgesSeen)
      edgesSeen = 0 // the log was cleared
    for (const e of control.edges.slice(edgesSeen, n)) {
      if (e.videoName && e.videoTime !== null)
        (ensureEntry(e.videoName).edgeEvents ??= []).push({ at: e.videoTime, ts: e.at })
      pushCapped(sessionNow(e.at).edges, {
        ts: e.at,
        video: e.videoName,
        at: e.videoTime,
        source: e.source,
        ...(heartRate.bpm ? { bpm: heartRate.bpm } : {}),
      })
    }
    edgesSeen = n
  })

  /** Edges called since the app started (or the log was cleared). */
  const sessionEdges = computed(() => control.edges.length)

  /**
   * Edges in the running session, as its log has them (0 with none): what
   * rules count, and what heart lines that come down after each edge go by.
   * A new session starts again from 0.
   */
  function edgesThisSession(now = Date.now()): number {
    const start = sessionStartedAt(now)
    const last = history.value.sessions.at(-1)
    return start !== null && last?.start === start ? last.edges.length : 0
  }

  /** Every edge ever logged on a video, for timeline markers and the stats view. */
  function edgesFor(videoName: string | null | undefined): FinishEvent[] {
    return videoName ? stats.value[videoName]?.edgeEvents ?? [] : []
  }

  function allStats(): VideoStat[] {
    return Object.values(stats.value).sort((a, b) => b.lastPlayedAt - a.lastPlayedAt)
  }

  function clearAll() {
    stats.value = {}
    daily.value = {}
    // Devices connected now stay in the log from here on.
    const open = (history.value.links ?? []).filter(l => l.open).map(l => ({ ...l, from: Date.now(), to: Date.now() }))
    history.value = emptyHistory()
    if (open.length)
      history.value.links = open
    void traceDb.clear().catch(() => {})
  }

  // Closing the app with a video playing would lose its watch time, and
  // leave its session looking as if it ended when the video began. Writes
  // from watchers would not get out in time, so write directly. (A paused
  // one has nothing unwritten.)
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => {
      const key = sessionKey
      if (key === null || playingSince === null)
        return
      flushPlay()
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stats.value))
      localStorage.setItem(DAILY_KEY, JSON.stringify(daily.value))
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(history.value))
      // A page restored from the back-forward cache still plays: carry on
      // counting it, into the same entry, without calling it another play.
      playingSince = Date.now()
      live.value = { videoName: key, since: playingSince }
    })
  }

  return {
    stats,
    daily,
    live,
    history,
    finishSeq,
    finishUndoSeq,
    sessionEdges,
    edgesThisSession,
    startSession,
    setPlaying,
    endSession,
    recordFinish,
    removeFinish,
    addManualFinish,
    removeManualFinish,
    setNote,
    linkUp,
    linkDown,
    linkTouch,
    deleteSession,
    edgesFor,
    allStats,
    sessionStartedAt,
    sessionMinutes,
    clearAll,
  }
})
