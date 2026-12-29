import type { TopicRecord } from './topicIndex'
import { isNewSince, STREAM_CHECK_MAX } from './eroscripts'
import { isUpdated } from './wishlistView'

/**
 * Filters over the topic index: fields combine with AND, the values inside one field with OR.
 * Pure: the match, the per-value counts and the empty-state reason. Hidden topics are not in the
 * result (see `visible`). Server-side tag/category filtering stays where the forum does it.
 */
export type PickField = 'tags' | 'categories' | 'creators' | 'axes' | 'formats' | 'status' | 'liked' | 'downloaded' | 'library'
export const PICK_FIELDS: readonly PickField[] = ['tags', 'categories', 'creators', 'axes', 'formats', 'status', 'liked', 'downloaded', 'library']
/** A record with the library mark laid on by the view (useTopicFilters.ts) before filtering; never stored. */
export interface InLibraryMark { inLibrary?: boolean }
export type FilterField = PickField | 'duration' | 'streamable' | 'new'
export const STATUSES = ['unseen', 'seen', 'wishlist', 'updated'] as const
export type Status = (typeof STATUSES)[number]
export const STATUS_LABELS: Record<Status, string> = { unseen: 'Unseen', seen: 'Seen', wishlist: 'Saved', updated: 'Updated' }

export interface TopicFilters {
  /** Picked values, lower case (a category is its id as text). */
  tags: string[]
  categories: string[]
  creators: string[]
  axes: string[]
  formats: string[]
  status: Status[]
  /** 'liked' and/or 'not liked'. */
  liked: string[]
  /** 'downloaded' and/or 'not downloaded'. */
  downloaded: string[]
  /** 'in library' and/or 'not in library': whether a video of the open library came from the topic. */
  library: string[]
  /** Seconds; null is an open end. */
  minDuration: number | null
  maxDuration: number | null
  /** A topic whose property the classifier could not tell matches a filter on it only when this is on (default on). */
  includeUnknown: { axes: boolean, formats: boolean, duration: boolean }
  /** Only topics whose first post has a link playhound can stream. */
  streamableOnly: boolean
  /**
   * The other way round: only script posts with no video link playhound can stream or
   * download, just the scripts (a JAV or studio video you get elsewhere, a script for a
   * video everyone already has). Read from the same check as `streamableOnly`, so the two
   * never hold together: switching one on switches the other off.
   */
  scriptOnly: boolean
  /**
   * Only posts that bring more than one video: several video links, or a link to a folder of videos (counted
   * once the post was opened and its links resolved). Read from the same check, so it excludes the other two.
   */
  multiOnly: boolean
  /** Topics whose first post was never opened (streamable unknown) match "streamable only" and "script only" only when this is on (default on, so the list also shows topics that still need checking). */
  includeUnchecked: boolean
  /**
   * The "New" half of the All | New toggle: topics the user has not opened (index seenAt is null)
   * and that were created after the previous visit to EroScripts (the same `since` the NEW ribbon
   * uses). It implies unseen, so it sits beside the Seen chips, not instead of them.
   */
  onlyNew: boolean
}

export function noFilters(): TopicFilters {
  return { tags: [], categories: [], creators: [], axes: [], formats: [], status: [], liked: [], downloaded: [], library: [], minDuration: null, maxDuration: null, includeUnknown: { axes: true, formats: true, duration: true }, streamableOnly: false, scriptOnly: false, multiOnly: false, includeUnchecked: true, onlyNew: false }
}

export const FIELD_LABELS: Record<FilterField, string> = {
  tags: 'Tags',
  categories: 'Category',
  creators: 'Creator',
  axes: 'Axes',
  formats: 'Format',
  status: 'Status',
  liked: 'Liked',
  downloaded: 'Downloaded',
  library: 'Library',
  duration: 'Duration',
  streamable: 'Video',
  new: 'New',
}

export interface Facet {
  value: string
  label: string
  count: number
}

const lower = (s: string) => s.toLowerCase()
/** A classified property of the record, null while unknown or not classified. */
function prop(r: TopicRecord, key: 'axes' | 'format' | 'duration'): string | number | null {
  const v = (r.props[key] as { value?: unknown } | undefined)?.value
  return typeof v === 'string' && v !== 'unknown' ? v : typeof v === 'number' ? v : null
}
const asList = (v: string | number | null) => (typeof v === 'string' ? [v] : [])

const VALUES: Record<PickField, (r: TopicRecord) => string[]> = {
  tags: r => [...new Set(r.tags.map(lower))],
  categories: r => [String(r.category)],
  creators: r => (r.creator ? [lower(r.creator)] : []),
  axes: r => asList(prop(r, 'axes')),
  formats: r => asList(prop(r, 'format')),
  status: r => [r.seenAt === null ? 'unseen' : 'seen', ...(r.wishlisted ? ['wishlist'] : []), ...(isUpdated(r) ? ['updated'] : [])],
  liked: r => [r.liked ? 'liked' : 'not liked'],
  downloaded: r => [r.downloaded ? 'downloaded' : 'not downloaded'],
  library: r => [(r as TopicRecord & InLibraryMark).inLibrary ? 'in library' : 'not in library'],
}
/** Whether the first post has a streamable link: null until that post was opened. */
export function streamableOf(r: TopicRecord): boolean | null {
  const v = (r.props.streamable as { value?: unknown } | undefined)?.value
  return v === 'yes' ? true : v === 'no' ? false : null
}

/**
 * How many videos a topic brings: what its links resolved to when it was opened (a folder counts all its videos),
 * else the video links its first post has; null until the first post was read (or read before links were counted).
 */
export function videoCountOf(r: TopicRecord): number | null {
  const opened = (r.props.videoCount as { value?: unknown } | undefined)?.value
  if (typeof opened === 'number')
    return opened
  const s = r.props.streamable as { value?: unknown, links?: unknown } | undefined
  if (s?.value === 'no')
    return 0
  return typeof s?.links === 'number' ? s.links : null
}

/** Whether the Video filter can judge this topic yet (its first post was read; for "Several videos", with links counted). */
function judged(r: TopicRecord, f: Pick<TopicFilters, 'multiOnly'>): boolean {
  return f.multiOnly ? videoCountOf(r) !== null : streamableOf(r) !== null
}
const UNKNOWABLE: Partial<Record<PickField, 'axes' | 'formats'>> = { axes: 'axes', formats: 'formats' }

function matchesField(r: TopicRecord, f: TopicFilters, k: FilterField, since: number | null): boolean {
  if (k === 'streamable') {
    if (f.multiOnly) {
      const n = videoCountOf(r)
      return n === null ? f.includeUnchecked : n > 1
    }
    if (!f.streamableOnly && !f.scriptOnly)
      return true
    const s = streamableOf(r)
    return s === null ? f.includeUnchecked : f.streamableOnly ? s : !s
  }
  if (k === 'new')
    return !f.onlyNew || (r.seenAt === null && isNewSince(r.created, since))
  if (k === 'duration') {
    if (f.minDuration === null && f.maxDuration === null)
      return true
    const d = prop(r, 'duration')
    return typeof d === 'number' ? (f.minDuration === null || d >= f.minDuration) && (f.maxDuration === null || d <= f.maxDuration) : f.includeUnknown.duration
  }
  const picked: readonly string[] = f[k]
  if (!picked.length)
    return true
  const have = VALUES[k](r)
  const u = UNKNOWABLE[k]
  return have.length ? have.some(v => picked.includes(v)) : !!u && f.includeUnknown[u]
}

/** Every field but `skip` matches (counts and the empty-state reason ask "without this one"). */
function matchesAll(r: TopicRecord, f: TopicFilters, skip?: FilterField, since: number | null = null) {
  return (Object.keys(FIELD_LABELS) as FilterField[]).every(k => k === skip || matchesField(r, f, k, since))
}

/** The fields that have a pick or a range. */
export function activeFields(f: TopicFilters): FilterField[] {
  return (Object.keys(FIELD_LABELS) as FilterField[]).filter(k =>
    k === 'duration' ? f.minDuration !== null || f.maxDuration !== null : k === 'streamable' ? f.streamableOnly || f.scriptOnly || f.multiOnly : k === 'new' ? f.onlyNew : f[k].length > 0)
}

/** Hidden topics are left out, except a saved one while the Saved chip is picked. Counts and the list use the same rule. */
function visible(r: TopicRecord, f: TopicFilters) {
  return !r.hidden || (r.wishlisted && f.status.includes('wishlist'))
}

/** The topics left: the visible ones for which every active field matches. */
export function filterTopics<T extends TopicRecord>(records: readonly T[], f: TopicFilters, since: number | null = null): T[] {
  return records.filter(r => visible(r, f) && matchesAll(r, f, undefined, since))
}

/**
 * For each value of a field, how many topics would match with it picked: the topics the *other*
 * active filters leave. Picked values stay listed even at zero. Biggest first.
 */
export function facetCounts(records: readonly TopicRecord[], f: TopicFilters, field: PickField, since: number | null = null): Facet[] {
  const seen = new Map<string, Facet>()
  const add = (value: string, label: string, n: number) => {
    const x = seen.get(value) ?? { value, label, count: 0 }
    x.count += n
    seen.set(value, x)
  }
  // A tag or creator keeps the case the forum wrote.
  const labelOf = (r: TopicRecord, v: string) =>
    field === 'tags' ? r.tags.find(t => lower(t) === v) ?? v : field === 'creators' ? r.creator ?? v : field === 'status' ? STATUS_LABELS[v as Status] : v
  for (const r of records) {
    // A hidden saved topic is not listed until Saved is picked, so it counts toward that chip only.
    const hiddenWish = field === 'status' && !visible(r, f) && r.wishlisted
    if (!(visible(r, f) || hiddenWish) || !matchesAll(r, f, field, since))
      continue
    for (const v of VALUES[field](r)) {
      if (!hiddenWish || v === 'wishlist')
        add(v, labelOf(r, v), 1)
    }
  }
  // The personal chips are always there to pick, even at zero.
  if (field === 'status') {
    for (const v of STATUSES) {
      if (!seen.has(v))
        seen.set(v, { value: v, label: STATUS_LABELS[v], count: 0 })
    }
  }
  for (const v of f[field] as string[]) {
    if (!seen.has(v))
      seen.set(v, { value: v, label: v, count: 0 })
  }
  return [...seen.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

export function clearField(f: TopicFilters, k: FilterField): TopicFilters {
  if (k === 'streamable')
    return { ...f, streamableOnly: false, scriptOnly: false, multiOnly: false, includeUnchecked: true }
  if (k === 'new')
    return { ...f, onlyNew: false }
  return k === 'duration' ? { ...f, minDuration: null, maxDuration: null } : { ...f, [k]: [] }
}

/** Seconds as the text of a minutes input; fractions are kept (90 s is "1.5"). */
export const secondsToMinutes = (s: number | null) => (s === null ? '' : String(+(s / 60).toFixed(2)))

/** What was typed in a minutes input as whole seconds; null (an open end) when blank or not a number of at least 0. */
export function minutesToSeconds(v: string | number): number | null {
  const m = String(v).trim() === '' ? null : Number(v)
  return m !== null && Number.isFinite(m) && m >= 0 ? Math.round(m * 60) : null
}

/** Pick a value, or take it off again. */
export function toggleValue(f: TopicFilters, field: PickField, value: string): TopicFilters {
  const list = f[field] as string[]
  return { ...f, [field]: list.includes(value) ? list.filter(v => v !== value) : [...list, value] }
}

/**
 * Which kind of post the Video filter keeps: any, those with a streamable video, or only
 * scripts. Setting one clears the other, as the two read the same check.
 */
export type VideoChoice = 'any' | 'streamable' | 'scripts' | 'multi'

export function videoChoice(f: Pick<TopicFilters, 'streamableOnly' | 'scriptOnly'> & Partial<Pick<TopicFilters, 'multiOnly'>>): VideoChoice {
  return f.multiOnly ? 'multi' : f.streamableOnly ? 'streamable' : f.scriptOnly ? 'scripts' : 'any'
}

export function setVideoChoice(f: TopicFilters, choice: VideoChoice): TopicFilters {
  return { ...f, streamableOnly: choice === 'streamable', scriptOnly: choice === 'scripts', multiOnly: choice === 'multi' }
}

/** How many topics "streamable only" or "script only" cannot judge yet (first post never opened), among those the other filters leave. */
export function uncheckedCount(records: readonly TopicRecord[], f: TopicFilters, since: number | null = null): number {
  return records.filter(r => visible(r, f) && !judged(r, f) && matchesAll(r, f, 'streamable', since)).length
}

/** The unchecked topics the streamable check could read (they know their first post), among those the other filters leave. */
export function checkableTopics(records: readonly TopicRecord[], f: TopicFilters, since: number | null = null): TopicRecord[] {
  return records.filter(r => r.firstPostId !== undefined && visible(r, f) && !judged(r, f) && matchesAll(r, f, 'streamable', since))
}

/** Why nothing is left, in words; '' when something is, or no filter is on. */
export function emptyReason(records: readonly TopicRecord[], f: TopicFilters, since: number | null = null): string {
  const active = activeFields(f)
  if (!active.length || filterTopics(records, f, since).length)
    return ''
  if (!records.some(r => visible(r, f)))
    return 'There are no topics here to filter.'
  const unchecked = uncheckedCount(records, f, since)
  const checkable = Math.min(checkableTopics(records, f, since).length, STREAM_CHECK_MAX)
  // "Streamable only" or "script only" with nothing checked yet is not a dead end: say what to press.
  if ((f.streamableOnly || f.scriptOnly) && !f.includeUnchecked && checkable && filterTopics(records, clearField(f, 'streamable'), since).length === unchecked)
    return `None of the ${unchecked} listed ${unchecked === 1 ? 'topic has' : 'topics have'} been checked yet. Press Check ${checkable} ${checkable === 1 ? 'topic' : 'topics'}.`
  const alone = active
    .map(k => ({ k, n: filterTopics(records, clearField(f, k), since).length }))
    .filter(x => x.n > 0)
  return alone.length
    ? `No topic matches. Without ${alone.map(x => `${FIELD_LABELS[x.k]} (${x.n})`).join(' or ')} some would.`
    : `No topic matches these filters together: ${active.map(k => FIELD_LABELS[k]).join(', ')}.`
}

/** Limits on stored picks, so a damaged or hand-edited backup cannot make the filters huge. */
const MAX_PICKS = 200
const MAX_PICK_LENGTH = 100

/** What storage held (maybe nothing, maybe from another version) as filters; bad parts are dropped. */
export function parseFilters(raw: unknown): TopicFilters {
  const o = (raw ?? {}) as Partial<Record<keyof TopicFilters, unknown>>
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= MAX_PICK_LENGTH).slice(0, MAX_PICKS) : [])
  const secs = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
  const u = (o.includeUnknown ?? {}) as Record<string, unknown>
  return {
    tags: list(o.tags),
    categories: list(o.categories),
    creators: list(o.creators),
    axes: list(o.axes),
    formats: list(o.formats),
    status: list(o.status).filter((x): x is Status => (STATUSES as readonly string[]).includes(x)),
    liked: list(o.liked).filter(x => x === 'liked' || x === 'not liked'),
    downloaded: list(o.downloaded).filter(x => x === 'downloaded' || x === 'not downloaded'),
    library: list(o.library).filter(x => x === 'in library' || x === 'not in library'),
    minDuration: secs(o.minDuration),
    maxDuration: secs(o.maxDuration),
    includeUnknown: { axes: u.axes !== false, formats: u.formats !== false, duration: u.duration !== false },
    streamableOnly: o.streamableOnly === true,
    // Never both: a hand-edited or damaged selection keeps the older of the two.
    scriptOnly: o.scriptOnly === true && o.streamableOnly !== true,
    multiOnly: o.multiOnly === true && o.streamableOnly !== true && o.scriptOnly !== true,
    includeUnchecked: o.includeUnchecked !== false,
    onlyNew: o.onlyNew === true,
  }
}
