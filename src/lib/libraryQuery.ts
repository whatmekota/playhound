/**
 * Searching, filtering and sorting the library.
 *
 * Shared by the full-stage Library view and the Library panel in the drawer,
 * so the same chips and the same sort mean the same thing in both. Pure, so
 * it is tested without a component around it.
 */
import type { IntensityBand } from './scriptIntensity'
import type { ScriptSummary } from '~/lib/idb'
import type { VideoEntry } from '~/stores/libraryStore'
import { effectiveMeta } from './entryInfo'
import { intensityBand } from './scriptIntensity'
import { axisRank, isUntagged, manualTags, needsSummary, NO_TAGS_TOKEN, parseSearch, summaryFor, tagSet } from './tags'

export type SortKey = 'name' | 'path' | 'size' | 'date' | 'duration' | 'random' | 'lastPlayed' | 'plays' | 'intensity' | 'peak' | 'axes' | 'type'
export interface SortState { key: SortKey, asc: boolean }

/** `untagged`: no tags of your own (the Tags menu's "No tags"; automatic tags don't count). */
export type FilterKey = 'scripted' | 'multi' | 'starred' | 'unscripted' | 'audio' | 'untagged'

export const SORT_LABELS: Record<SortKey, string> = {
  name: 'Name',
  path: 'Folder',
  size: 'Size',
  date: 'Date modified',
  duration: 'Duration',
  random: 'Random',
  lastPlayed: 'Last played',
  plays: 'Most played',
  intensity: 'Intensity',
  peak: 'Peak speed',
  axes: 'Axes (twist, vibe…)',
  type: 'Your type',
}

/** Sorts that need the script analysed; unanalysed videos sink to the end. */
export const SCRIPT_SORTS: readonly SortKey[] = ['intensity', 'peak']

/** Sorts by what you have played: the latest and the most played first; never played goes last by "Last played". */
export const HISTORY_SORTS: readonly SortKey[] = ['lastPlayed', 'plays']

/** What you have done with one video, as the stats have it. */
export interface PlayMark {
  plays: number
  finishes: number
  /** Unix ms; 0 when never played. */
  lastPlayedAt: number
}
export type PlaysOf = (name: string) => PlayMark | undefined

/**
 * Every video's play mark by name, from the stats record: built once, so a
 * sort or a card reads a Map instead of the store per video.
 */
export function playMarks(stats: Readonly<Record<string, { totalPlays: number, finishEvents: readonly unknown[], lastPlayedAt: number }>>): Map<string, PlayMark> {
  const out = new Map<string, PlayMark>()
  for (const name in stats) {
    const s = stats[name]
    if (s && (s.totalPlays > 0 || s.finishEvents.length > 0))
      out.set(name, { plays: s.totalPlays, finishes: s.finishEvents.length, lastPlayedAt: s.lastPlayedAt || 0 })
  }
  return out
}

/** What the sorts beyond the files and scripts go by. */
export interface SortExtras {
  playsOf?: PlaysOf
  /** The Random order's seed: the same seed gives the same order, whatever is filtered out. */
  seed?: number
}

/** A video's place in the Random order: its name hashed with the seed (FNV-1a, then mixed). */
export function shuffleKey(name: string, seed: number): number {
  let h = (2166136261 ^ seed) >>> 0
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85EBCA6B)
  h ^= h >>> 13
  h = Math.imul(h, 0xC2B2AE35)
  h ^= h >>> 16
  return h >>> 0
}

/** Sorts worked out from your history (lib/yourType): most like what you finish to first. */
export const TASTE_SORTS: readonly SortKey[] = ['type']

/**
 * Pick a sort. Choosing the current key again flips it; a new key starts in
 * the direction anyone choosing it wants: A→Z, but newest, longest, biggest
 * and most intense first.
 */
export function nextSort(cur: SortState, key: SortKey, asc?: boolean): SortState {
  if (asc !== undefined)
    return { key, asc }
  if (cur.key === key)
    return { key, asc: !cur.asc }
  return { key, asc: key === 'name' || key === 'path' }
}

/**
 * Toggle a chip, dropping whichever chips it contradicts. `allAudio`: audio
 * files are listed without a script too (Settings → Library), so "audio" and
 * "no script" go together; left out, the saved setting decides.
 */
export function toggleFilter(set: ReadonlySet<FilterKey>, f: FilterKey, allAudio?: boolean): Set<FilterKey> {
  const next = new Set(set)
  if (next.has(f)) {
    next.delete(f)
    return next
  }
  next.add(f)
  if (allAudio === undefined) {
    try {
      allAudio = localStorage.getItem('ph:library.allAudio') === 'true'
    }
    catch {
      allAudio = false
    }
  }
  // Unless they are all listed, audio files are only listed with a script, so "audio" contradicts "no script" too.
  if (f === 'scripted' || f === 'multi' || (f === 'audio' && !allAudio))
    next.delete('unscripted')
  if (f === 'unscripted') {
    next.delete('scripted')
    next.delete('multi')
    if (!allAudio)
      next.delete('audio')
  }
  return next
}

/** Bands combine with OR: "gentle or medium" is a sensible ask, "gentle and intense" is not. */
export function toggleBand(set: ReadonlySet<IntensityBand>, b: IntensityBand): Set<IntensityBand> {
  const next = new Set(set)
  if (next.has(b))
    next.delete(b)
  else
    next.add(b)
  return next
}

/** Axis count, so a merged single file counts and alternate takes do not. */
export const isMulti = (v: VideoEntry) => v.scriptCount > 1 || v.scriptType === 'merged'

/**
 * `q` is already trimmed and lower-cased. Names, who made the script and the
 * video, and the tags given by hand; automatic tags are matched with `tag:`
 * only, or typing "fast" would find every quick script as well as the videos
 * called that.
 */
export function matchesQuery(v: VideoEntry, q: string): boolean {
  if (!q || v.basename.toLowerCase().includes(q))
    return true
  const m = effectiveMeta(v)
  return !!(m.creator?.toLowerCase().includes(q) || m.artist?.toLowerCase().includes(q) || manualTags(v).some(t => t.includes(q)))
}

export type SummaryOf = (name: string) => ScriptSummary | undefined
/** "Your type" score of a video (lib/yourType), or undefined while there is no profile. */
export type TasteOf = (v: VideoEntry) => number | undefined

export interface LibraryQuery {
  query: string
  filters: ReadonlySet<FilterKey>
  bands: ReadonlySet<IntensityBand>
  sort: SortState
  /** One library folder only (an entry's `folder`); null or absent for all of them. */
  folder?: string | null
  /** Tag chips: a video must have every one (manual or automatic). */
  tags?: ReadonlySet<string>
  /** Creator chips, by creatorKey: a video by any one of them (a video has one creator, so not all). */
  creators?: ReadonlySet<string>
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

// ─── Creators ────────────────────────────────────────────────────────────────

/**
 * A creator as compared: spaces tidied, case ignored, so "HalfBaked" from one
 * script's metadata and "halfbaked " typed into another's info are one person.
 */
export function creatorKey(name: string): string {
  return name.replace(/\s+/g, ' ').trim().toLowerCase()
}

/** Who made a video's script, as its info says (saved info over the script's own), tidied; '' when nobody says. */
export function creatorOf(v: VideoEntry): string {
  return effectiveMeta(v).creator?.replace(/\s+/g, ' ').trim() ?? ''
}

export interface CreatorCount {
  /** creatorKey of the name, what the chips hold. */
  key: string
  /** As most of their videos spell it. */
  name: string
  count: number
}

/** Every creator in the library with how many videos they have, most first. */
export function creatorCounts(videos: readonly VideoEntry[]): CreatorCount[] {
  const by = new Map<string, { count: number, spellings: Map<string, number> }>()
  for (const v of videos) {
    const name = creatorOf(v)
    if (!name)
      continue
    const key = creatorKey(name)
    let c = by.get(key)
    if (!c)
      by.set(key, c = { count: 0, spellings: new Map() })
    c.count++
    c.spellings.set(name, (c.spellings.get(name) ?? 0) + 1)
  }
  return [...by].map(([key, c]) => ({
    key,
    name: [...c.spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
    count: c.count,
  })).sort((a, b) => b.count - a.count || collator.compare(a.name, b.name))
}

/** Toggle a creator chip. */
export function toggleCreator(set: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(set)
  if (next.has(key))
    next.delete(key)
  else
    next.add(key)
  return next
}

// `creator:` or `-creator:` at a word start, then a quoted name (for one with
// a space) or a bare word, as `tag:` is written.
const CREATOR_TOKEN = /(^|\s)(-?)creator:(?:"([^"]*)"?|(\S*))/gi

export interface CreatorSearch {
  /** The search with the creator words taken out. */
  rest: string
  /** `creator:name`: by someone whose name has this in it (creatorKey form). */
  include: string[]
  /** `-creator:name`: by nobody whose name has this in it. */
  exclude: string[]
}

/** Pull `creator:name` and `-creator:name` out of a search box's text. */
export function parseCreatorSearch(raw: string): CreatorSearch {
  const include: string[] = []
  const exclude: string[] = []
  const rest = raw.replace(CREATOR_TOKEN, (_m, lead: string, neg: string, quoted?: string, bare?: string) => {
    const k = creatorKey(quoted ?? bare ?? '')
    if (k)
      (neg ? exclude : include).push(k)
    return lead
  }).replace(/\s+/g, ' ').trim()
  return { rest, include, exclude }
}

export const byName = (a: VideoEntry, b: VideoEntry) => collator.compare(a.basename, b.basename)

/** A path's folders and then its file name. */
const pathParts = (v: VideoEntry) => (v.path ?? v.name).split('/')

/**
 * Paths in file-explorer order: folder by folder, and inside each, its
 * sub-folders before the files that sit beside them. `asc` flips the names at
 * every level but keeps sub-folders first.
 */
export function comparePaths(a: string[], b: string[], asc = true): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const aFile = i === a.length - 1
    const bFile = i === b.length - 1
    if (aFile !== bFile)
      return aFile ? 1 : -1
    const c = collator.compare(a[i], b[i])
    if (c)
      return asc ? c : -c
  }
  return a.length - b.length
}

function sortValue(v: VideoEntry, key: SortKey, summaryOf: SummaryOf, tasteOf?: TasteOf, extras?: SortExtras): number | undefined {
  switch (key) {
    case 'random': return shuffleKey(v.name, extras?.seed ?? 0)
    // Never played is not "long ago": it goes last either way round.
    case 'lastPlayed': return extras?.playsOf?.(v.name)?.lastPlayedAt || undefined
    case 'plays': return extras?.playsOf?.(v.name)?.plays ?? 0
    case 'type': return tasteOf?.(v)
    // No script goes last either way round; a stroke alone comes after those with more axes.
    case 'axes': return v.hasScript ? axisRank(v) : undefined
    case 'size': return v.file.size
    case 'date': return v.file.lastModified ?? 0
    case 'duration': return v.duration ?? 0
    case 'intensity': return summaryOf(v.name)?.meanSpeed
    case 'peak': return summaryOf(v.name)?.peakSpeed
    default: return 0
  }
}

/**
 * Sort in place. Ties fall back to the name so the order is stable across
 * re-sorts, and for the script sorts anything without an analysis goes last
 * whichever way round, since "unknown" is neither gentle nor intense.
 */
export function sortEntries(list: VideoEntry[], sort: SortState, summaryOf: SummaryOf, tasteOf?: TasteOf, extras?: SortExtras): VideoEntry[] {
  const { key, asc } = sort
  if (key === 'name')
    return list.sort((a, b) => (asc ? byName(a, b) : byName(b, a)))
  if (key === 'path') {
    const parts = new Map(list.map(v => [v, pathParts(v)]))
    return list.sort((a, b) => comparePaths(parts.get(a)!, parts.get(b)!, asc) || byName(a, b))
  }

  // Read every key once rather than twice per comparison.
  const val = new Map<VideoEntry, number | undefined>()
  for (const v of list)
    val.set(v, sortValue(v, key, summaryOf, tasteOf, extras))
  return list.sort((a, b) => {
    const x = val.get(a)
    const y = val.get(b)
    if (x === undefined || y === undefined) {
      if (x !== y)
        return x === undefined ? 1 : -1
      return byName(a, b)
    }
    const cmp = asc ? x - y : y - x
    return cmp || byName(a, b)
  })
}

export function filterEntries(videos: readonly VideoEntry[], q: Omit<LibraryQuery, 'sort'>, summaryOf: SummaryOf): VideoEntry[] {
  const who = parseCreatorSearch(q.query)
  const search = parseSearch(who.rest)
  const text = search.text
  const creators = q.creators?.size ? q.creators : null
  const byCreator = !!creators || who.include.length > 0 || who.exclude.length > 0
  const f = q.filters
  const bands = q.bands
  // `tag:none` is no tags of your own, like the "No tags" filter; `-tag:none` is some.
  const untagged = f.has('untagged') || search.include.includes(NO_TAGS_TOKEN)
  const tagged = search.exclude.includes(NO_TAGS_TOKEN)
  const want = [...(q.tags ?? []), ...search.include.filter(t => t !== NO_TAGS_TOKEN)]
  const avoid = search.exclude.filter(t => t !== NO_TAGS_TOKEN)
  const byTag = want.length > 0 || avoid.length > 0
  return videos.filter((v) => {
    if (q.folder && v.folder !== q.folder)
      return false
    if (f.has('scripted') && !v.hasScript)
      return false
    if (f.has('unscripted') && v.hasScript)
      return false
    if (f.has('multi') && !isMulti(v))
      return false
    if (f.has('starred') && !v.starred)
      return false
    if (f.has('audio') && v.kind !== 'audio')
      return false
    if ((untagged || tagged) && isUntagged(v) !== untagged)
      return false
    if (bands.size) {
      const s = summaryOf(v.name)
      if (!s || !bands.has(intensityBand(s.meanSpeed)))
        return false
    }
    if (byTag) {
      const has = tagSet(v, summaryFor(v, summaryOf))
      if (!want.every(t => has.has(t)) || avoid.some(t => has.has(t)))
        return false
    }
    if (byCreator) {
      const by = creatorKey(creatorOf(v))
      if (creators && !creators.has(by))
        return false
      if (!who.include.every(w => !!by && by.includes(w)) || who.exclude.some(w => !!by && by.includes(w)))
        return false
    }
    return matchesQuery(v, text)
  })
}

/** Filter, then sort. Returns a new array; `videos` is untouched. */
export function queryLibrary(videos: readonly VideoEntry[], q: LibraryQuery, summaryOf: SummaryOf, tasteOf?: TasteOf, extras?: SortExtras): VideoEntry[] {
  return sortEntries(filterEntries(videos, q, summaryOf), q.sort, summaryOf, tasteOf, extras)
}

/** Whether the result depends on script analyses, so it must refresh as they arrive. */
export function usesSummaries(q: Pick<LibraryQuery, 'bands' | 'sort'> & Partial<Pick<LibraryQuery, 'tags' | 'query'>>): boolean {
  if (q.bands.size > 0 || SCRIPT_SORTS.includes(q.sort.key))
    return true
  const search = q.query ? parseSearch(q.query) : null
  return [...(q.tags ?? []), ...(search?.include ?? []), ...(search?.exclude ?? [])].some(needsSummary)
}

/** Toggle a tag chip. Tags combine with AND, like the other chips. */
export function toggleTag(set: ReadonlySet<string>, tag: string): Set<string> {
  const next = new Set(set)
  if (next.has(tag))
    next.delete(tag)
  else
    next.add(tag)
  return next
}

export interface FilterCounts {
  scripted: number
  multi: number
  starred: number
  unscripted: number
  /** Audio files (each has a script, or it would not be listed). */
  audio: number
  /** No tags of your own. */
  untagged: number
}

export function filterCounts(videos: readonly VideoEntry[]): FilterCounts {
  let scripted = 0
  let multi = 0
  let starred = 0
  let audio = 0
  let untagged = 0
  for (const v of videos) {
    if (v.hasScript)
      scripted++
    if (isMulti(v))
      multi++
    if (v.starred)
      starred++
    if (v.kind === 'audio')
      audio++
    if (isUntagged(v))
      untagged++
  }
  return { scripted, multi, starred, unscripted: videos.length - scripted, audio, untagged }
}

/** Videos per band, among those analysed. */
export function bandCounts(videos: readonly VideoEntry[], summaryOf: SummaryOf): Record<IntensityBand, number> {
  const out: Record<IntensityBand, number> = { gentle: 0, medium: 0, intense: 0 }
  for (const v of videos) {
    const s = summaryOf(v.name)
    if (s)
      out[intensityBand(s.meanSpeed)]++
  }
  return out
}
