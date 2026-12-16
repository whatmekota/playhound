/**
 * Session history: what a session looked like over time, for the History
 * tab in Stats (a calendar of days, then a day's sessions as a graph).
 *
 * The session log (./sessionLog) keeps one small record per session: its
 * plays, edges and finishes. A graph needs what happened in between too, so
 * while a session runs a sample is taken every few seconds: the heart rate,
 * the intensity knob and how far an edge held it back, what played and where,
 * and how fast the stroke moved. Those samples live apart from the log, in
 * IndexedDB (one record per session, keyed by its start): the log is written
 * whole on every change, and a long session's samples would slow every write.
 *
 * Also here: when each device was connected (device links), the month grid
 * and the marks on its days, and a session's figures set against the rest.
 * Vue-free so it is unit tested directly.
 */

import type { DeviceLink, SessionHistory, SessionLog } from './sessionLog'
import { sessionLength, toFirstFinish } from './sessionLog'
import { dayKey } from './time'

export type { DeviceLink, LinkKind } from './sessionLog'

// ─── Samples ──────────────────────────────────────────────────────────────────

/** One sample this often while a session runs. */
export const TRACE_STEP_MS = 5000
/**
 * After the last thing in a session (a pause, an edge, a finish), samples go
 * on this long, so the heart rate coming down after a finish shows.
 */
export const TRACE_TAIL_MS = 3 * 60_000
/** Six hours of samples; past that a session keeps its latest six. */
export const TRACE_MAX = (6 * 3600_000) / TRACE_STEP_MS

/**
 * A session's samples, one column per figure (compact in storage, and each
 * line on the graph reads one column).
 */
export interface SessionTrace {
  /** The session's start, wall clock ms: also its key. */
  start: number
  /** Seconds from the start, one per sample. */
  t: number[]
  /** Heart rate, bpm; null with no reading. */
  bpm: (number | null)[]
  /** The intensity knob, percent (10–200). */
  knob: number[]
  /** How far an edge held things back, percent; 0 with none. */
  hold: number[]
  /** What played: an index into `videos`, -1 with nothing playing. */
  vid: number[]
  /** Seconds into it; null with nothing playing. */
  pos: (number | null)[]
  /** Strokes a minute. */
  spm: number[]
  /** How fast the stroke moved, funscript units a second (a full stroke each way every second is 200). */
  speed: number[]
  videos: string[]
}

export interface TraceSample {
  /** Wall clock, ms. */
  at: number
  bpm: number | null
  /** The knob, 0.1–2. */
  knob: number
  /** 0–1. */
  hold: number
  video: string | null
  /** Seconds into the video. */
  pos: number | null
  spm: number
  speed: number
}

export function emptyTrace(start: number): SessionTrace {
  return { start, t: [], bpm: [], knob: [], hold: [], vid: [], pos: [], spm: [], speed: [], videos: [] }
}

const COLUMNS = ['t', 'bpm', 'knob', 'hold', 'vid', 'pos', 'spm', 'speed'] as const

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const round1 = (v: number) => Math.round(v * 10) / 10

/** Add a sample (rounded to what a graph can show). Mutates `tr`. */
export function addSample(tr: SessionTrace, s: TraceSample) {
  let vid = -1
  if (s.video !== null) {
    vid = tr.videos.indexOf(s.video)
    if (vid < 0)
      vid = tr.videos.push(s.video) - 1
  }
  tr.t.push(Math.max(0, Math.round((s.at - tr.start) / 1000)))
  tr.bpm.push(s.bpm !== null && finite(s.bpm) && s.bpm > 0 ? Math.round(s.bpm) : null)
  tr.knob.push(Math.round((finite(s.knob) ? s.knob : 1) * 100))
  tr.hold.push(Math.round(Math.min(1, Math.max(0, finite(s.hold) ? s.hold : 0)) * 100))
  tr.vid.push(vid)
  tr.pos.push(vid >= 0 && s.pos !== null && finite(s.pos) ? round1(Math.max(0, s.pos)) : null)
  tr.spm.push(finite(s.spm) ? Math.max(0, Math.round(s.spm)) : 0)
  tr.speed.push(finite(s.speed) ? Math.max(0, Math.round(s.speed)) : 0)
  const excess = tr.t.length - TRACE_MAX
  if (excess > 0) {
    for (const c of COLUMNS)
      tr[c].splice(0, excess)
  }
}

/** A stored trace that is safe to read, or null when it is not one. */
export function normaliseTrace(raw: unknown): SessionTrace | null {
  const r = raw as Partial<SessionTrace> | null
  if (!r || typeof r !== 'object' || !finite(r.start) || !Array.isArray(r.t))
    return null
  const n = r.t.length
  if (!COLUMNS.every(c => Array.isArray(r[c]) && (r[c] as unknown[]).length === n))
    return null
  const videos = Array.isArray(r.videos) ? r.videos.map(v => (typeof v === 'string' ? v : '')) : []
  return {
    start: r.start,
    t: r.t.map(v => (finite(v) ? v : 0)),
    bpm: r.bpm!.map(v => (finite(v) ? v : null)),
    knob: r.knob!.map(v => (finite(v) ? v : 100)),
    hold: r.hold!.map(v => (finite(v) ? v : 0)),
    vid: r.vid!.map(v => (finite(v) && v < videos.length ? v : -1)),
    pos: r.pos!.map(v => (finite(v) ? v : null)),
    spm: r.spm!.map(v => (finite(v) ? v : 0)),
    speed: r.speed!.map(v => (finite(v) ? v : 0)),
    videos,
  }
}

// ─── How the stroke moved ─────────────────────────────────────────────────────

/** A turn smaller than this is wobble, not a stroke. */
const TURN = 0.05

/**
 * Follows the stroke axis between two samples: how far it travelled and how
 * often it turned. Fed every position sent (the script, the generator, a
 * plugin), so it measures what the device was asked to do, whatever drove it.
 */
export interface MotionMeter {
  travel: number
  turns: number
  last: number | null
  /** Which way it is going: 1 up, -1 down, 0 not yet known. */
  dir: -1 | 0 | 1
  /** The furthest point in that direction so far (or where it started). */
  ext: number
}

export function createMotionMeter(): MotionMeter {
  return { travel: 0, turns: 0, last: null, dir: 0, ext: 0 }
}

/** A position, 0–1. */
export function meterAdd(m: MotionMeter, p: number) {
  if (!finite(p))
    return
  if (m.last === null) {
    m.last = p
    m.ext = p
    return
  }
  m.travel += Math.abs(p - m.last)
  m.last = p
  if (m.dir === 0) {
    if (Math.abs(p - m.ext) > TURN) {
      m.dir = p > m.ext ? 1 : -1
      m.ext = p
    }
  }
  else if (m.dir === 1) {
    if (p > m.ext) {
      m.ext = p
    }
    else if (m.ext - p > TURN) {
      m.dir = -1
      m.ext = p
      m.turns++
    }
  }
  else if (p < m.ext) {
    m.ext = p
  }
  else if (p - m.ext > TURN) {
    m.dir = 1
    m.ext = p
    m.turns++
  }
}

/** Strokes a minute and speed over the last `ms`, and start counting again. */
export function meterRead(m: MotionMeter, ms: number): { spm: number, speed: number, moved: boolean } {
  const moved = m.travel > 0.001
  const out = ms > 0
    ? { spm: (m.turns / 2) * (60_000 / ms), speed: (m.travel * 100) / (ms / 1000), moved }
    : { spm: 0, speed: 0, moved }
  m.travel = 0
  m.turns = 0
  return out
}

// ─── Device links ─────────────────────────────────────────────────────────────

/** A toy, as opposed to the heart-rate monitor. */
export const isToy = (l: DeviceLink) => l.kind !== 'heart'

/** Links that were up at some point in [from, to]. */
export function linksDuring(links: readonly DeviceLink[], from: number, to: number): DeviceLink[] {
  return links.filter(l => l.from <= to && l.to >= from)
}

/**
 * How long any toy was connected in [from, to], ms (two at once count once),
 * and the first and last moment one was.
 */
export function toyTime(links: readonly DeviceLink[], from: number, to: number): { ms: number, first: number, last: number } | null {
  const spans = links
    .filter(l => isToy(l) && l.from <= to && l.to >= from)
    .map(l => [Math.max(from, l.from), Math.min(to, l.to)] as const)
    .sort((a, b) => a[0] - b[0])
  if (!spans.length)
    return null
  let ms = 0
  let [a, b] = spans[0]
  for (const [x, y] of spans.slice(1)) {
    if (x > b) {
      ms += b - a
      a = x
      b = y
    }
    else {
      b = Math.max(b, y)
    }
  }
  ms += b - a
  return { ms, first: spans[0][0], last: Math.max(...spans.map(s => s[1])) }
}

/** The different toys connected during [from, to]. */
export function toysDuring(links: readonly DeviceLink[], from: number, to: number): string[] {
  return [...new Set(linksDuring(links, from, to).filter(isToy).map(l => l.name))]
}

// ─── What played, on the session's own clock ─────────────────────────────────

export interface Span {
  video: string
  /** Seconds from the session's start. */
  from: number
  to: number
  /** Seconds into the video where it began, when known. */
  pos: number | null
}

/** What played when, from the samples: runs of one video, each sample counting for a step. */
export function traceSpans(tr: SessionTrace): Span[] {
  const step = TRACE_STEP_MS / 1000
  const out: Span[] = []
  let cur: Span | null = null
  for (let i = 0; i < tr.t.length; i++) {
    const v = tr.vid[i]
    const t = tr.t[i]
    const video = v >= 0 ? tr.videos[v] : null
    // The same video, carrying on (not after a gap in the samples).
    if (cur && video === cur.video && t - cur.to <= step * 1.5) {
      cur.to = t + step
      continue
    }
    cur = null
    if (video) {
      cur = { video, from: t, to: t + step, pos: tr.pos[i] }
      out.push(cur)
    }
  }
  return out
}

/** What played when, for a session with no samples (logged before 2.4.8): from its plays, roughly. */
export function playSpans(s: SessionLog): Span[] {
  return s.plays.map((p) => {
    const from = Math.max(0, (p.from - s.start) / 1000)
    return { video: p.video, from, to: from + Math.max(p.ms, TRACE_STEP_MS) / 1000, pos: null }
  })
}

/** How long the graph runs, seconds: to the session's end or its last sample. */
export function sessionSpan(s: SessionLog, tr: SessionTrace | null): number {
  const last = tr?.t.length ? tr.t[tr.t.length - 1] + TRACE_STEP_MS / 1000 : 0
  return Math.max(1, (s.end - s.start) / 1000, last)
}

// ─── The calendar ─────────────────────────────────────────────────────────────

export interface DaySummary {
  key: string
  /** Time something played, ms. */
  ms: number
  sessions: number
  finishes: number
  edges: number
  /** Most finishes in one session. */
  mostFinishes: number
  /** Most toys connected in one session. */
  mostToys: number
  /** Most edges in one session. */
  mostEdges: number
  heart: boolean
  /** The longest session, ms. */
  longest: number
}

/** Each day with a session, by the day its sessions started. */
export function daySummaries(h: SessionHistory): Map<string, DaySummary> {
  const out = new Map<string, DaySummary>()
  const links = h.links ?? []
  for (const s of h.sessions) {
    const key = dayKey(s.start)
    let d = out.get(key)
    if (!d) {
      d = { key, ms: 0, sessions: 0, finishes: 0, edges: 0, mostFinishes: 0, mostToys: 0, mostEdges: 0, heart: false, longest: 0 }
      out.set(key, d)
    }
    const len = sessionLength(s)
    d.ms += len
    d.sessions++
    d.finishes += s.finishes.length
    d.edges += s.edges.length
    d.mostFinishes = Math.max(d.mostFinishes, s.finishes.length)
    d.mostEdges = Math.max(d.mostEdges, s.edges.length)
    d.mostToys = Math.max(d.mostToys, toysDuring(links, s.start, s.end).length)
    d.heart ||= !!s.heart
    d.longest = Math.max(d.longest, len)
  }
  return out
}

/** A session this long, or a day's edges this many, gets a mark. */
export const EDGE_MARK = 5

export type DayMark = 'double' | 'toys' | 'edges' | 'best'

/** The marks a day gets: two finishes in one session, several toys, a long edging run, the month's longest session. */
export function dayMarks(d: DaySummary, monthLongest: number): DayMark[] {
  const marks: DayMark[] = []
  if (d.mostFinishes >= 2)
    marks.push('double')
  if (d.mostToys >= 2)
    marks.push('toys')
  if (d.mostEdges >= EDGE_MARK)
    marks.push('edges')
  if (monthLongest > 0 && d.longest === monthLongest)
    marks.push('best')
  return marks
}

/**
 * How dark a day is, 0 (nothing) to 4, by time played against the user's own
 * days: the quartiles of every day with something in it, so "darker" means
 * more than usual for them, however much that is.
 */
export function shadeScale(days: Iterable<DaySummary>): number[] {
  const ms = [...days].map(d => d.ms).filter(v => v > 0).sort((a, b) => a - b)
  if (ms.length < 4)
    return [15 * 60_000, 45 * 60_000, 90 * 60_000]
  const q = (f: number) => ms[Math.min(ms.length - 1, Math.floor(f * ms.length))]
  return [q(0.25), q(0.5), q(0.75)]
}

export function shadeLevel(ms: number, scale: number[]): number {
  if (ms <= 0)
    return 0
  let level = 1
  for (const cut of scale) {
    if (ms >= cut)
      level++
  }
  return Math.min(4, level)
}

export interface MonthCell {
  key: string
  /** Local midnight, ms. */
  ts: number
  day: number
}

/**
 * The weeks of a month, each seven cells, null before the first day and after
 * the last. `weekStart` 1 is Monday, 0 Sunday.
 */
export function monthWeeks(year: number, month: number, weekStart: 0 | 1 = 1): (MonthCell | null)[][] {
  const first = new Date(year, month, 1)
  const days = new Date(year, month + 1, 0).getDate()
  const lead = (first.getDay() - weekStart + 7) % 7
  const cells: (MonthCell | null)[] = Array.from({ length: lead }, () => null)
  for (let d = 1; d <= days; d++) {
    const ts = new Date(year, month, d).getTime()
    cells.push({ key: dayKey(ts), ts, day: d })
  }
  while (cells.length % 7)
    cells.push(null)
  const weeks: (MonthCell | null)[][] = []
  for (let i = 0; i < cells.length; i += 7)
    weeks.push(cells.slice(i, i + 7))
  return weeks
}

// ─── A session against the rest ───────────────────────────────────────────────

function median(v: number[]): number | null {
  if (!v.length)
    return null
  const s = [...v].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Others to compare with before a comparison means anything. */
export const COMPARE_MIN = 3

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000))
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * A few plain sentences on how this session stood against the others: its
 * length, how soon the first finish came, edges, and the heart's peak.
 * Nothing until there are enough others to go by.
 */
export function compareSession(s: SessionLog, all: readonly SessionLog[]): string[] {
  const others = all.filter(o => o !== s && o.start !== s.start)
  if (others.length < COMPARE_MIN)
    return []
  const out: string[] = []
  const len = sessionLength(s)

  const lengths = others.map(sessionLength).filter(v => v > 0)
  const usual = median(lengths)
  const sameMonth = (o: SessionLog) => {
    const a = new Date(o.start)
    const b = new Date(s.start)
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()
  }
  if (lengths.length >= COMPARE_MIN && len > Math.max(...lengths))
    out.push('Your longest session yet.')
  else if (others.filter(sameMonth).length >= 2 && len > Math.max(...others.filter(sameMonth).map(sessionLength)))
    out.push('Your longest session this month.')
  if (usual !== null && len > 0 && Math.abs(len - usual) >= 5 * 60_000)
    out.push(`${minutes(Math.abs(len - usual))} min ${len > usual ? 'longer' : 'shorter'} than your usual session (${minutes(usual)} min).`)

  const first = toFirstFinish(s)
  const firsts = others.map(toFirstFinish).filter((v): v is number => v !== null)
  const usualFirst = firsts.length >= COMPARE_MIN ? median(firsts) : null
  if (first !== null && usualFirst !== null && Math.abs(first - usualFirst) >= 3 * 60_000)
    out.push(`The first finish came ${minutes(Math.abs(first - usualFirst))} min ${first < usualFirst ? 'sooner' : 'later'} than usual.`)

  const edgeCounts = others.map(o => o.edges.length)
  if (s.edges.length >= 2 && s.edges.length > Math.max(...edgeCounts)) {
    out.push(`${plural(s.edges.length, 'edge')}, your most in one session.`)
  }
  else if (s.edges.length >= 2) {
    const usualEdges = median(edgeCounts.filter(n => n > 0))
    if (usualEdges !== null && s.edges.length >= usualEdges * 2)
      out.push(`${plural(s.edges.length, 'edge')}, about ${Math.round(s.edges.length / usualEdges)} times your usual.`)
  }

  const peaks = others.map(o => o.heart?.max).filter((v): v is number => finite(v) && v > 0)
  const usualPeak = peaks.length >= COMPARE_MIN ? median(peaks) : null
  if (s.heart && usualPeak !== null && Math.abs(s.heart.max - usualPeak) >= 5)
    out.push(`The heart rate peaked at ${s.heart.max} bpm, ${Math.round(Math.abs(s.heart.max - usualPeak))} ${s.heart.max > usualPeak ? 'above' : 'below'} your usual peak.`)

  if (s.finishes.length >= 2)
    out.push(`${s.finishes.length} finishes in one session.`)
  return out
}

/** Figures from the samples: pace, intensity and heart over the session. */
export interface TraceFigures {
  /** Strokes a minute while something moved. */
  meanSpm: number | null
  peakSpm: number | null
  /** The knob's average and highest, percent. */
  meanKnob: number | null
  maxKnob: number | null
  minBpm: number | null
  meanBpm: number | null
  maxBpm: number | null
}

export function traceFigures(tr: SessionTrace | null): TraceFigures {
  const none: TraceFigures = { meanSpm: null, peakSpm: null, meanKnob: null, maxKnob: null, minBpm: null, meanBpm: null, maxBpm: null }
  if (!tr || !tr.t.length)
    return none
  const moving = tr.spm.filter(v => v > 0)
  const playing = tr.knob.filter((_, i) => tr.vid[i] >= 0 || tr.spm[i] > 0)
  const knobs = playing.length ? playing : tr.knob
  const bpms = tr.bpm.filter((v): v is number => v !== null)
  const mean = (v: number[]) => Math.round(v.reduce((a, b) => a + b, 0) / v.length)
  return {
    meanSpm: moving.length ? mean(moving) : null,
    peakSpm: moving.length ? Math.max(...moving) : null,
    meanKnob: mean(knobs),
    maxKnob: Math.max(...knobs),
    minBpm: bpms.length ? Math.min(...bpms) : null,
    meanBpm: bpms.length ? mean(bpms) : null,
    maxBpm: bpms.length ? Math.max(...bpms) : null,
  }
}
