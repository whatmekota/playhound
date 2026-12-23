/**
 * Highlight reels: a programme played as a run of chapters from many videos,
 * picked so their intensity follows the programme's arc — gentle sections
 * while it warms up, the hardest ones at the peak — rather than whole videos
 * chosen once per phase.
 *
 * Planning walks programme time from the start. At each step it asks what the
 * arc wants over the next slot, scores every unused chapter in the pool
 * against that, and takes the best (with a seeded jitter so a reshuffle gives
 * a different but equally fitting reel). Then:
 *
 * - **Length.** A slot runs to the next change in the arc (a phase or an edge
 *   pass boundary), within the clip bounds. A chapter that fits plays whole;
 *   a longer one is trimmed to the window that best matches the target,
 *   which for a peak is its densest stretch.
 * - **Clean cuts.** Both ends snap to the script's stroke bottoms or pauses,
 *   so a switch never happens mid-stroke and both sides of it are low: the
 *   device makes a short move instead of a lurch.
 * - **Variety.** No chapter twice, no video again within `spacing` clips, and
 *   a nudge away from the creator and tags that just played.
 * - **Locks.** Clips the user locked stay, in order, re-timed to wherever the
 *   plan has got to; everything around them is planned fresh.
 *
 * - **Short videos.** One shorter than the shortest clip plays whole, as a
 *   single clip, rather than not at all: the lot of short loops a library
 *   can hold would otherwise never come up.
 * - **Pools.** `poolAt` can narrow what a stretch of the programme picks
 *   from (a phase's own playlists); a stretch whose pool runs dry repeats
 *   from it before it borrows from the rest.
 *
 * Or **shuffled** (`shuffle`): any video, any order, each clip a random length
 * between the shortest and the longest and a random stretch of its chapter,
 * the arc and its breaks left out. The variety rules still hold.
 *
 * **Your own clips** (`withOwnClips`): the A–B loops saved in Clips go into
 * the pool as chapters of their videos, rated from the script's speed curve
 * over just their stretch, as the index rates a chapter. Instead of the
 * chapters, or as well as them (then a chapter mostly covered by one of
 * your clips gives way to it). One of yours plays as saved: never stretched
 * to the shortest length, its ends moved only a little onto a stroke
 * bottom, trimmed only when longer than the slot; and it wins a near tie.
 *
 * Pure and deterministic for a given seed, so it can be tested and replanned
 * freely (an edge, a skip, "keep this longer" all just replan the rest).
 */
import type { ChapterIndexRecord, IndexedChapter } from './chapterIndex'
import type { ClipSource } from './programme'
import { CURVE_MS } from './chapterIndex'
import { meanSpeedToIntensity } from './scriptIntensity'

/** A stretch the reel may play: a chapter from the index, or one of the user's own clips (`mine`). */
export interface ReelChapter extends Omit<IndexedChapter, 'source'> {
  source: IndexedChapter['source'] | 'mine'
  /** What "no clip twice" compares, for one of the user's clips: by its own id rather than its place in the video. */
  key?: string
  /** All that moves of a video shorter than the shortest clip, to play as it is (see `candidates`). */
  whole?: boolean
}

/** One video the reel may draw from: an index record plus who made it. */
export interface ReelSource extends Pick<ChapterIndexRecord, 'durationMs' | 'cuts' | 'curve' | 'tags'> {
  video: string
  chapters: ReelChapter[]
  creator: string | null
  /**
   * Stretches of it never to play (lib/programmeBans), ms, sorted and not
   * overlapping. Its chapters are cut clear of them already; this keeps a
   * window from growing back into one.
   */
  banned?: [number, number][]
}

export interface ReelClip {
  /** Unique within a reel. */
  id: string
  video: string
  /** Index of the chapter in its source. */
  chapter: number
  /** `${video}#${chapter}`, or for one of the user's clips `${video}~${clip id}`: what "no clip twice" compares. */
  key: string
  name: string
  source: ReelChapter['source']
  /** Video seconds. */
  start: number
  end: number
  /** Programme seconds it is due to start at. */
  at: number
  /** How hard this window goes, 0–1. */
  intensity: number
  /** What the arc asked for over its slot. */
  target: number
  creator: string | null
  locked: boolean
}

export interface ReelRequest {
  /** Programme seconds to plan from. */
  from: number
  /** Programme seconds to plan to (the end). */
  to: number
  /** Target intensity at programme time t. */
  target: (t: number) => number
  /** Programme times where the arc changes character; a clip tries not to straddle one. */
  breaks?: number[]
}

export interface ReelOptions {
  seed: number
  /** Shortest clip, seconds. */
  minSec?: number
  /** Longest clip, seconds. */
  maxSec?: number
  /** What a long chapter is trimmed to, seconds (within min–max). */
  prefSec?: number
  /** No video twice within this many clips. */
  spacing?: number
  /** Chapter keys not to use: played already, or skipped by hand. */
  exclude?: Iterable<string>
  /** Locked clips still to come, in order. Kept and re-timed. */
  fixed?: ReelClip[]
  /** Clips already played (latest last), so variety carries over a replan. */
  history?: ReelClip[]
  /** Any clip in any order, each a random length (see the file comment), rather than what fits the arc. */
  shuffle?: boolean
  /**
   * The videos a clip starting at programme time `t` may come from (a
   * phase's playlists); null or absent: the whole pool. Asked about the
   * middle of each slot, so a clip that starts just before a phase does
   * comes from that phase's.
   */
  poolAt?: (t: number) => ReadonlySet<string> | null
}

export interface ReelPlan {
  clips: ReelClip[]
  /** True when the pool ran dry and the plan had to repeat itself or leave a gap. */
  shortfall: boolean
}

export const DEFAULT_MIN_SEC = 20
export const DEFAULT_MAX_SEC = 180
export const DEFAULT_PREF_SEC = 90
export const DEFAULT_SPACING = 6

/** How far a cut may move to land on a stroke bottom, seconds: back / forward. */
const SNAP_BACK = 3
const SNAP_FORWARD = 6
/** Never cut this close to a video's end: its `ended` would race the switch. */
const END_GUARD_MS = 1500
/** …but a short video keeps more of itself: a twentieth of it, not less than this. */
const SHORT_END_GUARD_MS = 300
/** A video shorter than the shortest clip plays whole if this much of it moves. */
const WHOLE_MIN_MS = 2500
/** How many candidates get the (costlier) window search after a rough sort. */
const SHORTLIST = 40
/** How far either end of one of the user's clips may move to land on a stroke bottom, ms. */
const OWN_SNAP = 1500

// ─── Small helpers ────────────────────────────────────────────────────────────

/** Mulberry32: tiny, fast, good enough to shuffle a reel. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Who made a video, from its file name when nothing better is known: this
 * kind of library is usually named "(Creator) Title" or "[Creator] Title".
 */
export function guessCreator(name: string): string | null {
  const m = /^\s*[([]([^)\]]{2,60})[)\]]/.exec(name)
  return m ? m[1].trim().toLowerCase() : null
}

/**
 * How far from a video's end a clip of it must stop: 1.5 s, or for a short
 * one a twentieth of it, so a 9 s loop doesn't lose a sixth of itself. The
 * cut is timed to land first either way; should `ended` win, it moves the
 * reel on just the same.
 */
export function endGuardMs(durationMs: number): number {
  return Math.min(END_GUARD_MS, Math.max(SHORT_END_GUARD_MS, durationMs / 20))
}

function lowerBound(sorted: number[], v: number): number {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid] < v)
      lo = mid + 1
    else
      hi = mid
  }
  return lo
}

/**
 * The cut point nearest `ms` within [ms − back, ms + forward], or `ms` itself
 * when there is none. Ties go forward: a little longer is better than a stub.
 */
export function snapCut(cuts: number[], ms: number, back = SNAP_BACK * 1000, forward = SNAP_FORWARD * 1000): number {
  if (!cuts.length)
    return ms
  const i = lowerBound(cuts, ms - back)
  let best = ms
  let bestD = Number.POSITIVE_INFINITY
  for (let j = i; j < cuts.length && cuts[j] <= ms + forward; j++) {
    const d = Math.abs(cuts[j] - ms) - (cuts[j] >= ms ? 1 : 0)
    if (d < bestD) {
      bestD = d
      best = cuts[j]
    }
  }
  return best
}

/** Mean movement per second of a source between two video times, from its speed curve: a chapter's `speed`. */
export function windowSpeed(src: Pick<ReelSource, 'curve'>, startMs: number, endMs: number): number {
  const c = src.curve
  if (!c.length || endMs <= startMs)
    return 0
  let sum = 0
  let w = 0
  const k0 = Math.max(0, Math.floor(startMs / CURVE_MS))
  const k1 = Math.min(c.length - 1, Math.floor((endMs - 1) / CURVE_MS))
  for (let k = k0; k <= k1; k++) {
    const s = Math.max(startMs, k * CURVE_MS)
    const e = Math.min(endMs, (k + 1) * CURVE_MS)
    if (e > s) {
      sum += c[k] * (e - s)
      w += e - s
    }
  }
  return w ? sum / w : 0
}

/** Mean intensity of a source between two video times, from its speed curve. */
export function windowIntensity(src: Pick<ReelSource, 'curve'>, startMs: number, endMs: number): number {
  return endMs > startMs && src.curve.length ? meanSpeedToIntensity(windowSpeed(src, startMs, endMs)) : 0
}

/** A window may overlap a banned stretch by this much, ms: a cut snapped a little past its edge. */
export const BAN_SLACK_MS = 500

/** How much of [a, b] (ms) lies in a source's banned stretches. */
export function bannedIn(a: number, b: number, banned: readonly (readonly [number, number])[] | undefined): number {
  let n = 0
  for (const [x, y] of banned ?? [])
    n += Math.max(0, Math.min(b, y) - Math.max(a, x))
  return n
}

/** Mean of `f` over [a, b], by a few samples; plenty for a smooth arc. */
function meanOver(f: (t: number) => number, a: number, b: number, n = 6): number {
  if (b <= a)
    return f(a)
  let s = 0
  for (let i = 0; i < n; i++)
    s += f(a + ((i + 0.5) / n) * (b - a))
  return s / n
}

// ─── Windows ──────────────────────────────────────────────────────────────────

interface Window {
  startMs: number
  endMs: number
  intensity: number
}

/**
 * Where to cut a chapter for a slot of up to `capMs` aiming at `target`: the
 * whole chapter when it fits; a short one stretched into what follows up to
 * the minimum; a longer one trimmed to its best-matching `trimMs` stretch.
 * Ends snapped.
 */
export function chooseWindow(
  src: ReelSource,
  ch: ReelChapter,
  capMs: number,
  minMs: number,
  target: number,
  trimMs = capMs,
  /** Given, a long chapter is trimmed to a random stretch rather than the best-matching one. */
  random?: () => number,
): Window | null {
  const limit = Math.max(0, src.durationMs - endGuardMs(src.durationMs))
  const own = ch.source === 'mine'
  const whole = !!ch.whole
  let a = ch.start
  let b = Math.min(ch.end, limit)
  const lenMs = Math.min(capMs, Math.max(minMs, trimMs))
  if (b - a > capMs && random) {
    const steps = Math.max(0, Math.floor((b - lenMs - a) / CURVE_MS))
    a += Math.floor(random() * (steps + 1)) * CURVE_MS
    b = a + lenMs
  }
  else if (b - a > capMs) {
    // Slide a slot-long window across the chapter a curve step at a time.
    let bestA = a
    let bestScore = Number.POSITIVE_INFINITY
    for (let s = a; s + lenMs <= b + 1; s += CURVE_MS) {
      const v = windowIntensity(src, s, s + lenMs)
      // Equal fit: the busier one, since a peak is what a highlight is.
      const score = Math.abs(v - target) - v * 0.01
      if (score < bestScore) {
        bestScore = score
        bestA = s
      }
    }
    a = bestA
    b = a + lenMs
  }
  else if (b - a < minMs && !own && !whole) {
    b = Math.min(limit, a + minMs)
    if (b - a < minMs)
      a = Math.max(0, b - minMs)
  }
  // Snap the start back towards the chapter's own boundary rather than past it,
  // and keep whatever we snap to inside the video. One of the user's clips
  // keeps close to where they put A and B; a short video played whole loses
  // no more than a sliver of either end.
  const reach = whole ? Math.min(OWN_SNAP, (b - a) * 0.15) : OWN_SNAP
  let sa = own || whole ? snapCut(src.cuts, a, reach, reach) : a === ch.start ? snapCut(src.cuts, a, 1500, SNAP_FORWARD * 1000) : snapCut(src.cuts, a)
  let sb = own || whole ? snapCut(src.cuts, b, reach, reach) : snapCut(src.cuts, b)
  if (sb > limit)
    sb = snapCut(src.cuts, limit, whole ? reach : SNAP_BACK * 1000 * 2, 0)
  if (sb > limit)
    sb = limit
  // A stretch never to play: an end that snapped or stretched into one comes
  // back out of it, and a window that still holds one is no window. One of
  // the user's own clips plays as saved (lib/programmeBans leaves it out
  // when much of it is banned).
  if (!own && src.banned?.length) {
    for (const [x, y] of src.banned) {
      if (sa >= x && sa < y)
        sa = Math.max(y, snapCut(src.cuts, y, 0, SNAP_FORWARD * 1000))
      if (sb > x && sb <= y)
        sb = Math.min(x, snapCut(src.cuts, x, SNAP_BACK * 1000, 0))
    }
    if (bannedIn(sa, sb, src.banned) > BAN_SLACK_MS)
      return null
  }
  if (sb - sa < Math.min(minMs, ch.end - ch.start) * 0.75)
    return null
  return { startMs: sa, endMs: sb, intensity: windowIntensity(src, sa, sb) }
}

// ─── Planning ────────────────────────────────────────────────────────────────

interface Candidate {
  src: ReelSource
  ci: number
  ch: ReelChapter
  key: string
}

/**
 * Every chapter worth playing on its own. Breaks and stubs (shorter than
 * half the shortest clip) are not. A video shorter than the shortest clip
 * plays whole instead: its chapters, bar the breaks at either end, become
 * one, so a library of short loops still has something to give. One of the
 * user's own clips of such a video still plays as they saved it.
 */
export function candidates(pool: ReelSource[], minSec = DEFAULT_MIN_SEC): Candidate[] {
  const out: Candidate[] = []
  for (const src of pool) {
    const short = src.durationMs < minSec * 1000
    src.chapters.forEach((ch, ci) => {
      if (ch.kind === 'break' || (short && ch.source !== 'mine') || ch.end - ch.start < minSec * 500)
        return
      out.push({ src, ci, ch, key: ch.key ?? `${src.video}#${ci}` })
    })
    const whole = short ? wholeOf(src) : null
    if (whole)
      out.push({ src, ci: whole.ci, ch: whole.ch, key: `${src.video}#whole` })
  }
  return out
}

/** A short video's chapters (not its breaks, not the user's own clips) as one, rated over all of it. */
function wholeOf(src: ReelSource): { ci: number, ch: ReelChapter } | null {
  const parts = src.chapters
    .map((ch, ci) => ({ ch, ci }))
    .filter(({ ch }) => ch.kind !== 'break' && ch.source !== 'mine' && ch.end > ch.start)
  if (!parts.length)
    return null
  const first = parts[0]
  const start = first.ch.start
  const end = Math.min(src.durationMs, parts[parts.length - 1].ch.end)
  if (end - start < WHOLE_MIN_MS)
    return null
  // By time, as one chapter's own rating would be; most chapters of a loop this short are one anyway.
  const span = parts.reduce((n, { ch }) => n + (ch.end - ch.start), 0)
  const mean = (f: (ch: ReelChapter) => number) => parts.reduce((n, { ch }) => n + f(ch) * (ch.end - ch.start), 0) / span
  const busiest = parts.reduce((x, y) => (y.ch.intensity > x.ch.intensity ? y : x))
  return {
    ci: first.ci,
    ch: {
      ...first.ch,
      start,
      end,
      intensity: mean(ch => ch.intensity),
      speed: mean(ch => ch.speed),
      spm: Math.round(mean(ch => ch.spm)),
      kind: busiest.ch.kind,
      // A name its author gave it stays; a detected "Steady" would only puzzle next to a clip this short.
      name: parts.length === 1 && first.ch.source === 'author' && first.ch.name ? first.ch.name : 'Whole video',
      whole: true,
    },
  }
}

/** How many usable chapters and videos a pool holds. */
export function poolSize(pool: ReelSource[], minSec = DEFAULT_MIN_SEC): { chapters: number, videos: number } {
  const c = candidates(pool, minSec)
  return { chapters: c.length, videos: new Set(c.map(x => x.src.video)).size }
}

// ─── The user's own clips ─────────────────────────────────────────────────────

/** One of the user's saved clips (lib/clips), as the reel needs it. */
export interface OwnClip {
  id: string
  /** The video's file name, the library's key for it. */
  videoName: string
  /** Video seconds. */
  start: number
  end: number
  label: string
}

/** How many of the user's clips a reel can play, and why the rest can't. */
export interface OwnClipUse {
  usable: number
  /** Their video isn't in the library, or has no script (read by the index yet) to rate them from. */
  noVideo: number
  /** Shorter than half the shortest clip, or (nearly) nothing of it is inside its video. */
  short: number
}

/** Share of a chapter one of the user's clips must cover for the chapter to give way to it (`both`). */
const COVERED = 0.5

/**
 * The pool a reel draws from, for where its clips come from: the index's
 * chapters as they are; the user's clips instead, each a chapter of its
 * video (videos without one drop out); or both, the user's clips added and
 * any chapter mostly covered by one of them left out, so a stretch doesn't
 * play twice. A clip is rated as the index rates a chapter, from the
 * script's speed curve over its stretch, and keyed by its own id, so the
 * reel's "no clip twice" holds through edits and replans. Clips whose video
 * isn't in `pool` (not in the library, no script, not indexed yet) and
 * stubs are left out and counted.
 */
export function withOwnClips(pool: ReelSource[], clips: readonly OwnClip[], from: ClipSource, minSec = DEFAULT_MIN_SEC): { pool: ReelSource[], own: OwnClipUse } {
  const own: OwnClipUse = { usable: 0, noVideo: 0, short: 0 }
  const byVideo = new Map(pool.map(s => [s.video, s]))
  const mine = new Map<string, ReelChapter[]>()
  for (const c of clips) {
    const src = byVideo.get(c.videoName)
    if (!src) {
      own.noVideo++
      continue
    }
    const start = Math.max(0, Math.round(Math.min(c.start, c.end) * 1000))
    const end = Math.min(src.durationMs, Math.round(Math.max(c.start, c.end) * 1000))
    if (!(end - start >= minSec * 500)) {
      own.short++
      continue
    }
    const speed = windowSpeed(src, start, end)
    // Rate and kind from the chapters it overlaps, the most of it; never a break, it was picked.
    let spm = 0
    let span = 0
    let kind: ReelChapter['kind'] = 'medium'
    let most = 0
    for (const ch of src.chapters) {
      const o = Math.min(end, ch.end) - Math.max(start, ch.start)
      if (o <= 0)
        continue
      spm += ch.spm * o
      span += o
      if (o > most) {
        most = o
        kind = ch.kind === 'break' ? 'slow' : ch.kind
      }
    }
    const list = mine.get(src.video) ?? []
    list.push({
      start,
      end,
      intensity: meanSpeedToIntensity(speed),
      speed,
      spm: span ? Math.round(spm / span) : 0,
      kind,
      name: c.label,
      source: 'mine',
      key: `${src.video}~${c.id}`,
    })
    mine.set(src.video, list)
    own.usable++
  }
  if (from === 'chapters')
    return { pool, own }
  const out: ReelSource[] = []
  for (const src of pool) {
    const ours = mine.get(src.video) ?? []
    if (from === 'mine') {
      if (ours.length)
        out.push({ ...src, chapters: ours.sort((a, b) => a.start - b.start) })
      continue
    }
    if (!ours.length) {
      out.push(src)
      continue
    }
    // The chapters keep the keys their places gave them, so adding a clip
    // doesn't make one already played look new.
    const kept = src.chapters
      .map((ch, ci) => ({ ...ch, key: ch.key ?? `${src.video}#${ci}` }))
      .filter(ch => !ours.some(o => Math.min(o.end, ch.end) - Math.max(o.start, ch.start) >= (ch.end - ch.start) * COVERED))
    out.push({ ...src, chapters: [...kept, ...ours].sort((a, b) => a.start - b.start) })
  }
  return { pool: out, own }
}

let clipSeq = 0

function makeClip(c: Candidate, w: Window, at: number, target: number): ReelClip {
  clipSeq = (clipSeq + 1) % 1e9
  return {
    id: `${c.key}@${Math.round(w.startMs)}~${clipSeq.toString(36)}`,
    video: c.src.video,
    chapter: c.ci,
    key: c.key,
    name: c.ch.name,
    source: c.ch.source,
    start: w.startMs / 1000,
    end: w.endMs / 1000,
    at,
    intensity: w.intensity,
    target,
    creator: c.src.creator,
    locked: false,
  }
}

export function clipSeconds(c: Pick<ReelClip, 'start' | 'end'>): number {
  return Math.max(0, c.end - c.start)
}

/**
 * Plan clips from `req.from` to `req.to`. See the file comment for how.
 * Returns fewer clips than would fill the time only when the pool is empty.
 */
export function planReel(pool: ReelSource[], req: ReelRequest, opts: ReelOptions): ReelPlan {
  const minSec = Math.max(5, opts.minSec ?? DEFAULT_MIN_SEC)
  const maxSec = Math.max(minSec, opts.maxSec ?? DEFAULT_MAX_SEC)
  const prefSec = Math.min(maxSec, Math.max(minSec, opts.prefSec ?? DEFAULT_PREF_SEC))
  const spacing = Math.max(0, opts.spacing ?? DEFAULT_SPACING)
  const random = rng(opts.seed)
  const all = candidates(pool, minSec)
  const tags = new Map(pool.map(s => [s.video, s.tags]))
  const tagsOf = (video: string) => tags.get(video) ?? []
  // Each pool's share of the candidates, worked out once per pool rather than per clip.
  const narrowed = new Map<ReadonlySet<string>, Candidate[]>()
  const within = (names: ReadonlySet<string>) => {
    let list = narrowed.get(names)
    if (!list) {
      list = all.filter(c => names.has(c.src.video))
      narrowed.set(names, list)
    }
    return list
  }
  const breaks = [...(req.breaks ?? [])].sort((a, b) => a - b)
  const fixed = [...(opts.fixed ?? [])]
  const history = [...(opts.history ?? [])]
  const used = new Set<string>(opts.exclude ?? [])
  for (const c of [...history, ...fixed])
    used.add(c.key)

  const clips: ReelClip[] = []
  let shortfall = false
  let t = req.from
  // A sliver left at the end is not worth a clip; the stop eases down over it.
  const tail = Math.min(minSec * 0.5, 10)

  while (req.to - t > tail) {
    const recent = [...history, ...clips].slice(-Math.max(1, spacing))
    const last = recent[recent.length - 1]

    // A locked clip due now (or that would be squeezed out) goes in here.
    if (fixed.length && fixed[0].at <= t + minSec * 0.5) {
      const f = fixed.shift()!
      const clip = { ...f, at: t, target: meanOver(req.target, t, t + clipSeconds(f)) }
      clips.push(clip)
      t += Math.max(1, clipSeconds(f))
      continue
    }

    // The slot: up to the next change in the arc, within bounds; shuffled, any length within them.
    const nextBreak = breaks.find(b => b > t + minSec * 0.75) ?? req.to
    let slot = opts.shuffle
      ? minSec + random() * (maxSec - minSec)
      : Math.min(maxSec, Math.max(minSec, nextBreak - t))
    if (fixed.length)
      slot = Math.min(slot, Math.max(minSec, fixed[0].at - t))
    slot = Math.min(slot, Math.max(minSec, req.to - t))
    const target = meanOver(req.target, t, t + slot)

    const names = opts.poolAt?.(t + slot / 2) ?? null
    const from = names ? within(names) : all
    const ctx: ChooseCtx = { used, recent, last, spacing, slot, prefSec, minSec, target, random, shuffle: !!opts.shuffle, tagsOf }
    // Ran dry: let videos come round again sooner, then let chapters repeat.
    const relaxed = (list: Candidate[]) => choose(list, { ...ctx, recent: [], spacing: 0 })
      ?? choose(list, { ...ctx, used: new Set(), recent: last ? [last] : [], spacing: 1 })
    const pick = choose(from, ctx)
      ?? (() => {
        shortfall = true
        if (!names)
          return relaxed(all)
        // A small pool keeps to itself, even back to back (a one-video
        // playlist plays that video), before the rest of the pool stands in.
        return relaxed(from)
          ?? choose(from, { ...ctx, used: new Set(), recent: [], spacing: 0 })
          ?? choose(all, ctx)
          ?? relaxed(all)
      })()
    if (!pick)
      break
    const clip = makeClip(pick.c, pick.w, t, target)
    clips.push(clip)
    used.add(clip.key)
    t += clipSeconds(clip)
  }
  // Locked clips past the end still play: they were asked for.
  for (const f of fixed) {
    clips.push({ ...f, at: t })
    t += clipSeconds(f)
  }
  return { clips, shortfall }
}

interface ChooseCtx {
  used: Set<string>
  recent: ReelClip[]
  last: ReelClip | undefined
  spacing: number
  slot: number
  prefSec: number
  minSec: number
  target: number
  random: () => number
  shuffle: boolean
  /** A video's tags, wherever in the pool it is. */
  tagsOf: (video: string) => string[]
}

function choose(all: Candidate[], x: ChooseCtx): { c: Candidate, w: Window } | null {
  const recentVideos = new Set(x.recent.slice(-x.spacing).map(c => c.video))
  const recentCreators = x.recent.slice(-3).map(c => c.creator).filter(Boolean)
  const lastTags = new Set(x.last ? x.tagsOf(x.last.video) : [])

  // Rough pass on the chapter's own rating, then the real window for the best few.
  const open = all.filter(c => !x.used.has(c.key) && !recentVideos.has(c.src.video))
  if (!open.length)
    return null
  if (x.shuffle)
    return chooseAny(open, x)
  const rough = open
    .map(c => ({ c, d: Math.abs(c.ch.intensity - x.target) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, SHORTLIST)

  let best: { c: Candidate, w: Window } | null = null
  let bestScore = Number.POSITIVE_INFINITY
  const slotMs = x.slot * 1000
  const wantMs = Math.min(slotMs, x.prefSec * 1000)
  for (const { c } of rough) {
    const w = chooseWindow(c.src, c.ch, slotMs, x.minSec * 1000, x.target, wantMs)
    if (!w)
      continue
    const len = w.endMs - w.startMs
    let score = Math.abs(w.intensity - x.target)
    // Near the preferred length beats a stub that leaves the next pick to cover it.
    score += Math.min(1, Math.abs(len - wantMs) / wantMs) * 0.05
    if (c.src.creator) {
      if (x.last?.creator === c.src.creator)
        score += 0.08
      score += recentCreators.filter(r => r === c.src.creator).length * 0.03
    }
    if (lastTags.size && c.src.tags.length) {
      const shared = c.src.tags.filter(tag => lastTags.has(tag)).length
      score += (shared / Math.max(lastTags.size, c.src.tags.length)) * 0.03
    }
    // Someone who watched the video drew these; a speed curve guessed the others.
    // The user's own picks count for a little more again.
    if (c.ch.source === 'author')
      score -= 0.02
    else if (c.ch.source === 'mine')
      score -= 0.03
    score += x.random() * 0.04
    if (score < bestScore) {
      bestScore = score
      best = { c, w }
    }
  }
  return best
}

/**
 * Shuffled: a video at random (each as likely, however many chapters it
 * has), then one of its chapters, a random stretch of it as long as the
 * slot. Not by the creator just played while there's another.
 */
function chooseAny(open: Candidate[], x: ChooseCtx): { c: Candidate, w: Window } | null {
  const byVideo = new Map<string, Candidate[]>()
  for (const c of open) {
    const list = byVideo.get(c.src.video)
    if (list)
      list.push(c)
    else
      byVideo.set(c.src.video, [c])
  }
  const videos = [...byVideo.values()]
  for (let i = videos.length - 1; i > 0; i--) {
    const j = Math.floor(x.random() * (i + 1))
    ;[videos[i], videos[j]] = [videos[j], videos[i]]
  }
  const slotMs = x.slot * 1000
  let sameCreator: { c: Candidate, w: Window } | null = null
  for (const list of videos.slice(0, SHORTLIST)) {
    const c = list[Math.floor(x.random() * list.length)]
    const w = chooseWindow(c.src, c.ch, slotMs, x.minSec * 1000, c.ch.intensity, slotMs, x.random)
    if (!w)
      continue
    if (c.src.creator && c.src.creator === x.last?.creator) {
      sameCreator ??= { c, w }
      continue
    }
    return { c, w }
  }
  return sameCreator
}

/**
 * Move clips from index `from` on so the first starts at `at`, keeping their
 * gaps. Used when a switch lands a little early or late.
 */
export function retime(clips: ReelClip[], from: number, at: number): ReelClip[] {
  if (from >= clips.length)
    return clips
  const shift = at - clips[from].at
  if (!shift)
    return clips
  return clips.map((c, i) => (i >= from ? { ...c, at: c.at + shift } : c))
}

/**
 * Stretch a clip by `seconds`, snapped to a clean cut and kept inside the
 * video, and short of the next stretch never to play (`banned`). Returns
 * the clip unchanged if there is no room.
 */
export function lengthen(clip: ReelClip, src: Pick<ReelSource, 'cuts' | 'durationMs' | 'curve' | 'banned'>, seconds: number): ReelClip {
  let limit = Math.max(0, src.durationMs - endGuardMs(src.durationMs))
  // The first banned stretch that starts at or after where the clip ends now.
  const wall = src.banned?.find(([x]) => x >= clip.end * 1000 - BAN_SLACK_MS)
  let end = snapCut(src.cuts, Math.min(limit, wall ? wall[0] : limit, (clip.end + seconds) * 1000))
  if (wall && end > wall[0]) {
    limit = Math.min(limit, wall[0])
    end = snapCut(src.cuts, limit, SNAP_BACK * 1000, 0)
  }
  if (end > limit)
    end = limit
  if (end <= clip.end * 1000 + 500)
    return clip
  return { ...clip, end: end / 1000, intensity: windowIntensity(src, clip.start * 1000, end) }
}

/**
 * Where to end a clip early (an edge, a phase skipped): the first clean cut
 * from `nowSec` on, within `withinSec`, or now.
 */
export function cutSoon(src: Pick<ReelSource, 'cuts'>, nowSec: number, withinSec = 4): number {
  const ms = nowSec * 1000
  const i = lowerBound(src.cuts, ms + 300)
  const c = src.cuts[i]
  return c !== undefined && c <= ms + withinSec * 1000 ? c / 1000 : nowSec
}
