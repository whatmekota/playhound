/**
 * Clips: A–B loops kept for later, and lists of them played back to back
 * (a compilation without cutting a file).
 *
 * A clip is a stretch of one video, by the video's file name (the key
 * bookmarks use), so it follows the video into any folder and survives a
 * rescan. Lists hold clip ids in order; a clip can be in several.
 *
 * This file is the pure part: the shapes, labels, cleaning what storage
 * gives back, and how a run of clips steps (next, previous, shuffle, repeat,
 * skipping clips whose video isn't there). stores/clipStore.ts keeps them,
 * stores/clipRunStore.ts plays them.
 */
import { formatTime } from './time'

export interface Clip {
  id: string
  /** The video's file name, as bookmarks key it. */
  videoName: string
  /** Video seconds. */
  start: number
  end: number
  label: string
  createdAt: number
}

export interface ClipList {
  id: string
  name: string
  /** In play order. */
  clipIds: string[]
  createdAt: number
}

export interface ClipData {
  clips: Clip[]
  lists: ClipList[]
}

/** Shorter than this is a slip of the marker, not a clip. */
export const MIN_CLIP_SEC = 0.5

export const clipLength = (c: Pick<Clip, 'start' | 'end'>) => Math.max(0, c.end - c.start)

/** "1:23–1:45" */
export function rangeLabel(start: number, end: number): string {
  return `${formatTime(start)}–${formatTime(end)}`
}

/**
 * What a new clip is called: the script's chapter at A when it has one, else
 * its range. A chapter name one of the video's clips already has (`taken`)
 * gets the start added, so three clips of one long chapter don't all read
 * the same.
 */
export function defaultClipLabel(start: number, end: number, chapter?: string | null, taken: readonly string[] = []): string {
  const name = chapter?.trim()
  if (!name)
    return rangeLabel(start, end)
  return taken.includes(name) ? `${name} · ${formatTime(start)}` : name
}

/** The file name without its extension, as the library shows it. */
export const videoTitle = (videoName: string) => videoName.replace(/\.[^.]+$/, '')

/** Whether a clip matches a search: its label, its video's name or its range. */
export function clipMatches(c: Clip, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q)
    return true
  const hay = `${c.label}\n${videoTitle(c.videoName)}\n${rangeLabel(c.start, c.end)}`.toLowerCase()
  return q.split(/\s+/).every(word => hay.includes(word))
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object'
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null)

/**
 * Whatever storage (or a backup) holds, as clips and lists that can be
 * trusted: broken entries dropped, ends after starts, list entries pointing
 * at clips that exist, each once.
 */
export function cleanClipData(raw: unknown): ClipData {
  const data = isObj(raw) ? raw : {}
  const clips: Clip[] = []
  const seen = new Set<string>()
  for (const c of Array.isArray(data.clips) ? data.clips : []) {
    if (!isObj(c) || typeof c.id !== 'string' || typeof c.videoName !== 'string' || seen.has(c.id))
      continue
    const start = num(c.start)
    const end = num(c.end)
    if (start === null || end === null || start < 0 || end - start < MIN_CLIP_SEC / 2)
      continue
    seen.add(c.id)
    clips.push({
      id: c.id,
      videoName: c.videoName,
      start,
      end,
      label: typeof c.label === 'string' && c.label.trim() ? c.label : rangeLabel(start, end),
      createdAt: num(c.createdAt) ?? 0,
    })
  }
  const lists: ClipList[] = []
  const listIds = new Set<string>()
  for (const l of Array.isArray(data.lists) ? data.lists : []) {
    if (!isObj(l) || typeof l.id !== 'string' || listIds.has(l.id))
      continue
    listIds.add(l.id)
    const ids = Array.isArray(l.clipIds) ? l.clipIds.filter((id): id is string => typeof id === 'string' && seen.has(id)) : []
    lists.push({
      id: l.id,
      name: typeof l.name === 'string' && l.name.trim() ? l.name : 'Clip list',
      clipIds: [...new Set(ids)],
      createdAt: num(l.createdAt) ?? 0,
    })
  }
  return { clips, lists }
}

/** `base`, or `base 2`, `base 3`… whichever is not taken yet. */
export function uniqueName(base: string, taken: string[]): string {
  if (!taken.includes(base))
    return base
  let n = 2
  while (taken.includes(`${base} ${n}`))
    n++
  return `${base} ${n}`
}

/** A copy of `list` with one item moved from one place to another. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const out = list.slice()
  if (from < 0 || from >= out.length || to < 0 || to >= out.length || from === to)
    return out
  const [item] = out.splice(from, 1)
  out.splice(to, 0, item)
  return out
}

// ─── Runs ─────────────────────────────────────────────────────────────────────

/**
 * Where a run of clips is. `ids` is the list as it was when the run started
 * (a run keeps to that; a clip deleted since is skipped), `order` the order
 * it plays in (the same, or shuffled), `index` the clip playing, in `order`.
 */
export interface ClipRunState {
  ids: string[]
  order: string[]
  index: number
  shuffle: boolean
  repeat: boolean
}

export type Rng = () => number

export function shuffled<T>(list: readonly T[], rng: Rng = Math.random): T[] {
  const out = list.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/**
 * A run over `ids`, starting at `first` when given (shuffled, `first` plays
 * first and the rest follow in a random order).
 */
export function newRun(ids: readonly string[], opts: { shuffle?: boolean, repeat?: boolean, first?: string } = {}, rng: Rng = Math.random): ClipRunState {
  const list = [...new Set(ids)]
  const shuffle = !!opts.shuffle
  const repeat = !!opts.repeat
  const at = opts.first ? list.indexOf(opts.first) : -1
  if (!shuffle)
    return { ids: list, order: list.slice(), index: Math.max(0, at), shuffle, repeat }
  const rest = shuffled(list.filter(id => id !== opts.first || at < 0), rng)
  return { ids: list, order: at >= 0 ? [list[at], ...rest] : rest, index: 0, shuffle, repeat }
}

/** The clip a run is on. */
export const runClipId = (s: ClipRunState): string | undefined => s.order[s.index]

/** A fresh shuffle for the next time round, not starting with the clip that just played. */
function reshuffle(s: ClipRunState, rng: Rng): string[] {
  const order = shuffled(s.ids, rng)
  const last = runClipId(s)
  if (order.length > 1 && order[0] === last)
    [order[0], order[order.length - 1]] = [order[order.length - 1], order[0]]
  return order
}

/**
 * The next (`dir` 1) or previous (-1) clip that can play, skipping the ones
 * `playable` turns down. Past either end it wraps round with repeat on
 * (shuffled, the next time round is a new shuffle); without, or when
 * nothing can play, null.
 */
export function stepRun(s: ClipRunState, dir: 1 | -1, playable: (id: string) => boolean, rng: Rng = Math.random): ClipRunState | null {
  if (!s.order.length)
    return null
  let order = s.order
  let index = s.index
  // Twice round at most: once to reach the end, once more after a wrap.
  for (let tries = 0; tries < order.length * 2 + 1; tries++) {
    index += dir
    if (index >= order.length) {
      if (!s.repeat)
        return null
      if (s.shuffle && order === s.order)
        order = reshuffle(s, rng)
      index = 0
    }
    else if (index < 0) {
      if (!s.repeat)
        return null
      index = order.length - 1
    }
    if (playable(order[index]))
      return { ...s, order, index }
  }
  return null
}

/** The run on a clip that can play: where it is, or the next one that can. Null when none can. */
export function settleRun(s: ClipRunState, playable: (id: string) => boolean, rng: Rng = Math.random): ClipRunState | null {
  const id = runClipId(s)
  if (id !== undefined && playable(id))
    return s
  return stepRun(s, 1, playable, rng)
}

/**
 * Shuffle switched on or off mid-run. What has played stays where it is; on,
 * the rest is shuffled; off, the run goes back to the list's order, carrying
 * on from the clip playing now.
 */
export function withShuffle(s: ClipRunState, on: boolean, rng: Rng = Math.random): ClipRunState {
  if (on === s.shuffle)
    return s
  const current = runClipId(s)
  if (!on)
    return { ...s, shuffle: false, order: s.ids.slice(), index: Math.max(0, current === undefined ? 0 : s.ids.indexOf(current)) }
  const played = s.order.slice(0, s.index + 1)
  const done = new Set(played)
  return { ...s, shuffle: true, order: [...played, ...shuffled(s.ids.filter(id => !done.has(id)), rng)] }
}

// ─── Following a clip as it plays ─────────────────────────────────────────────

/** A jump of more than this between two time updates is a seek, not playing on. */
export const SEEK_JUMP_SEC = 2

/**
 * What the playhead says about the clip playing:
 *
 * - `switching`: the clip's video or start is still being reached (the time
 *   reads 0, or the old place, until the seek lands)
 * - `playing`: inside the clip
 * - `end`: at or past its end, time to cut to the next
 * - `away`: the user sought well outside it; the run steps aside
 */
export type ClipCue = 'switching' | 'playing' | 'end' | 'away'

export function clipCue(clip: Pick<Clip, 'start' | 'end'>, prevT: number, t: number, switching: boolean): ClipCue {
  const inside = t >= clip.start - 1 && t <= clip.end
  if (switching)
    return inside ? 'playing' : 'switching'
  if (Math.abs(t - prevT) > SEEK_JUMP_SEC && (t < clip.start - 1 || t > clip.end + 0.5))
    return 'away'
  if (t >= clip.end - 0.05)
    return 'end'
  return 'playing'
}
