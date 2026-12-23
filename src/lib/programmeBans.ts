/**
 * "Never use": videos, and stretches of videos, that no programme plays.
 *
 * One list for every programme: an intro or the credits are worthless in
 * all of them. A stretch is kept as a time range in the video (seconds), not
 * as a chapter, because chapters are places in the index and move when a
 * script is edited or indexed again; the range is what was on screen when it
 * was banned.
 *
 * A banned video is left out of highlight reels and of whole-video
 * programmes. A banned stretch only matters to a reel (whole videos play
 * whole): `applyBans` cuts it out of the pool the reel plans from.
 *
 * Pure: the store (stores/programmeBanStore) keeps the list, the programme
 * store applies it.
 */
import type { ReelChapter, ReelSource } from './reel'
import { BAN_SLACK_MS, bannedIn, windowSpeed } from './reel'
import { meanSpeedToIntensity } from './scriptIntensity'

export interface BannedVideo {
  /** The video's file name, the library's key for it. */
  video: string
  /** When it was added (Date.now()). */
  at: number
}

export interface BannedRange {
  id: string
  video: string
  /** Video seconds. */
  start: number
  end: number
  /** What it was called when it was banned (the chapter's or clip's name). */
  label: string
  at: number
}

export interface ProgrammeBans {
  version: 1
  videos: BannedVideo[]
  ranges: BannedRange[]
}

export const EMPTY_BANS: ProgrammeBans = { version: 1, videos: [], ranges: [] }

/** Enough for any library; a broken copy can't grow without end. The newest are kept. */
export const MAX_BANNED_VIDEOS = 2000
export const MAX_BANNED_RANGES = 5000
/** Ranges this close (seconds) count as touching and become one. */
const TOUCH_SEC = 0.5
/** Share of one of the user's own clips a ban must cover for the clip to be left out. */
const COVERED = 0.5

let idSeq = 0
function rangeId(now: number): string {
  idSeq = (idSeq + 1) % 1e6
  return `b${now.toString(36)}${idSeq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
}

const isName = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 1000
const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** What was kept, made safe to use. Never throws. */
export function normaliseBans(raw: unknown): ProgrammeBans {
  if (!raw || typeof raw !== 'object')
    return { version: 1, videos: [], ranges: [] }
  const r = raw as { videos?: unknown, ranges?: unknown }
  const videos: BannedVideo[] = []
  const seen = new Set<string>()
  for (const v of Array.isArray(r.videos) ? r.videos : []) {
    const name = (v as BannedVideo | null)?.video
    if (!isName(name) || seen.has(name))
      continue
    seen.add(name)
    videos.push({ video: name, at: time((v as BannedVideo).at) })
  }
  const ranges: BannedRange[] = []
  const ids = new Set<string>()
  for (const x of Array.isArray(r.ranges) ? r.ranges : []) {
    const g = x as Partial<BannedRange> | null
    if (!g || !isName(g.video) || seen.has(g.video))
      continue
    const start = Math.max(0, time(g.start))
    const end = time(g.end)
    if (!(end > start))
      continue
    let id = isName(g.id) ? g.id : rangeId(time(g.at))
    while (ids.has(id))
      id = rangeId(time(g.at))
    ids.add(id)
    ranges.push({ id, video: g.video, start, end, label: typeof g.label === 'string' ? g.label.slice(0, 200) : '', at: time(g.at) })
  }
  return { version: 1, videos: videos.slice(-MAX_BANNED_VIDEOS), ranges: ranges.slice(-MAX_BANNED_RANGES) }
}

export function isBannedVideo(b: ProgrammeBans, video: string): boolean {
  return b.videos.some(v => v.video === video)
}

/** Never use this video. Its ranges go: the video covers them. Does nothing when it is banned already. */
export function banVideo(b: ProgrammeBans, video: string, now: number): ProgrammeBans {
  if (!video || isBannedVideo(b, video))
    return b
  return {
    version: 1,
    videos: [...b.videos, { video, at: now }].slice(-MAX_BANNED_VIDEOS),
    ranges: b.ranges.filter(r => r.video !== video),
  }
}

/**
 * Never use this stretch of a video. Ranges of the video it overlaps or
 * touches become one with it (`absorbed`: what they were, for an undo).
 * `id` is empty and nothing changes when the video is banned whole, the
 * stretch is empty, or a range already there covers it.
 */
export function banRange(b: ProgrammeBans, video: string, start: number, end: number, label: string, now: number): { bans: ProgrammeBans, id: string, absorbed: BannedRange[] } {
  const a = Math.max(0, Math.min(start, end))
  const z = Math.max(start, end)
  const none = { bans: b, id: '', absorbed: [] }
  if (!video || !(z > a) || !Number.isFinite(a) || !Number.isFinite(z) || isBannedVideo(b, video))
    return none
  const absorbed = b.ranges.filter(r => r.video === video && r.start <= z + TOUCH_SEC && r.end >= a - TOUCH_SEC)
  if (absorbed.some(r => r.start <= a && r.end >= z))
    return none
  const gone = new Set(absorbed.map(r => r.id))
  const id = rangeId(now)
  const merged: BannedRange = {
    id,
    video,
    start: Math.min(a, ...absorbed.map(r => r.start)),
    end: Math.max(z, ...absorbed.map(r => r.end)),
    label: label.slice(0, 200),
    at: now,
  }
  return {
    bans: { version: 1, videos: b.videos, ranges: [...b.ranges.filter(r => !gone.has(r.id)), merged].slice(-MAX_BANNED_RANGES) },
    id,
    absorbed,
  }
}

export function unbanVideo(b: ProgrammeBans, video: string): ProgrammeBans {
  return isBannedVideo(b, video) ? { ...b, videos: b.videos.filter(v => v.video !== video) } : b
}

export function unbanRange(b: ProgrammeBans, id: string): ProgrammeBans {
  return b.ranges.some(r => r.id === id) ? { ...b, ranges: b.ranges.filter(r => r.id !== id) } : b
}

/** Put ranges back as they were (an undo). Ones still there, or of a video banned whole since, are left. */
export function restoreRanges(b: ProgrammeBans, ranges: readonly BannedRange[]): ProgrammeBans {
  const have = new Set(b.ranges.map(r => r.id))
  const back = ranges.filter(r => !have.has(r.id) && !isBannedVideo(b, r.video))
  return back.length ? { ...b, ranges: [...b.ranges, ...back].slice(-MAX_BANNED_RANGES) } : b
}

/** A video renamed on disk: its bans go with it. */
export function renameBanned(b: ProgrammeBans, oldName: string, newName: string): ProgrammeBans {
  if (!oldName || !newName || oldName === newName)
    return b
  if (!isBannedVideo(b, oldName) && !b.ranges.some(r => r.video === oldName))
    return b
  const videos: BannedVideo[] = []
  for (const v of b.videos) {
    const video = v.video === oldName ? newName : v.video
    if (!videos.some(x => x.video === video))
      videos.push({ ...v, video })
  }
  const whole = videos.some(v => v.video === newName)
  const ranges = b.ranges
    .map(r => (r.video === oldName ? { ...r, video: newName } : r))
    .filter(r => !(whole && r.video === newName))
  return { version: 1, videos, ranges }
}

/** A video's banned stretches in ms, sorted, overlapping ones as one. */
export function bannedMs(b: ProgrammeBans, video: string): [number, number][] {
  const list = b.ranges
    .filter(r => r.video === video)
    .map((r): [number, number] => [Math.round(r.start * 1000), Math.round(r.end * 1000)])
    .sort((x, y) => x[0] - y[0])
  const out: [number, number][] = []
  for (const r of list) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1])
      last[1] = Math.max(last[1], r[1])
    else
      out.push([r[0], r[1]])
  }
  return out
}

/** The longest stretch of [a, b] (ms) outside the banned ones (sorted, merged), or null when there is none. */
function longestFree(a: number, b: number, banned: readonly [number, number][]): [number, number] | null {
  let best: [number, number] | null = null
  let at = a
  const take = (x: number, y: number) => {
    if (y > x && (!best || y - x > best[1] - best[0]))
      best = [x, y]
  }
  for (const [x, y] of banned) {
    if (y <= at)
      continue
    if (x >= b)
      break
    take(at, Math.min(x, b))
    at = Math.max(at, y)
  }
  take(at, b)
  return best
}

/**
 * A planned or playing clip that a ban now hits: its video is banned, or
 * (a chapter's) it overlaps a banned stretch by more than a snapped cut, or
 * (one of the user's own) half of it or more is banned.
 */
export function clipBanned(b: ProgrammeBans, clip: { video: string, start: number, end: number, source?: ReelChapter['source'] }): boolean {
  if (isBannedVideo(b, clip.video))
    return true
  const banned = bannedMs(b, clip.video)
  if (!banned.length)
    return false
  const a = clip.start * 1000
  const z = clip.end * 1000
  const over = bannedIn(a, z, banned)
  return clip.source === 'mine' ? over >= (z - a) * COVERED : over > BAN_SLACK_MS
}

/**
 * The pool a reel may plan from, with the bans taken out:
 *
 * - a banned video is not in it;
 * - a chapter with a banned stretch in it is cut down to its longest piece
 *   outside them, and rated again over that piece. One chapter stays one
 *   chapter, under the key its place gave it, so "no clip twice" still
 *   knows it; a piece too short to play drops out as any stub does
 *   (`candidates`);
 * - one of the user's own clips is left out when half of it or more is
 *   banned, and otherwise plays exactly as saved;
 * - a video shorter than the shortest clip (`minSec`), which plays whole,
 *   keeps only its longest piece clear of the bans;
 * - the source carries its banned stretches (`banned`), so a window can't
 *   grow back into one (`chooseWindow`, `lengthen`).
 *
 * Sources no ban touches are passed through as they are.
 */
export function applyBans(pool: ReelSource[], b: ProgrammeBans, minSec: number): ReelSource[] {
  if (!b.videos.length && !b.ranges.length)
    return pool
  const whole = new Set(b.videos.map(v => v.video))
  const ranged = new Set(b.ranges.map(r => r.video))
  let changed = false
  const out: ReelSource[] = []
  for (const src of pool) {
    if (whole.has(src.video)) {
      changed = true
      continue
    }
    if (!ranged.has(src.video)) {
      out.push(src)
      continue
    }
    const banned = bannedMs(b, src.video)
    changed = true
    const rate = (ch: ReelChapter, start: number, end: number): ReelChapter => {
      if (start === ch.start && end === ch.end)
        return ch
      if (!src.curve.length)
        return { ...ch, start, end }
      const speed = windowSpeed(src, start, end)
      return { ...ch, start, end, speed, intensity: meanSpeedToIntensity(speed) }
    }
    const keyed = src.chapters.map((ch, ci): ReelChapter => ({ ...ch, key: ch.key ?? `${src.video}#${ci}` }))
    // A short video plays whole, from its first chapter to its last: all of
    // them keep to the one piece of that span the bans leave.
    let span: [number, number] | null = null
    const short = src.durationMs < minSec * 1000
    if (short) {
      const parts = keyed.filter(ch => ch.kind !== 'break' && ch.source !== 'mine' && ch.end > ch.start)
      span = parts.length ? longestFree(parts[0].start, Math.min(src.durationMs, parts[parts.length - 1].end), banned) : null
    }
    const chapters: ReelChapter[] = []
    for (const ch of keyed) {
      if (ch.source === 'mine') {
        if (bannedIn(ch.start, ch.end, banned) < (ch.end - ch.start) * COVERED)
          chapters.push(ch)
        continue
      }
      if (short && ch.kind !== 'break') {
        if (!span)
          continue
        const start = Math.max(ch.start, span[0])
        const end = Math.min(ch.end, span[1])
        if (end > start)
          chapters.push(rate(ch, start, end))
        continue
      }
      const free = longestFree(ch.start, ch.end, banned)
      if (free)
        chapters.push(rate(ch, free[0], free[1]))
    }
    out.push({ ...src, chapters, banned })
  }
  return changed ? out : pool
}
