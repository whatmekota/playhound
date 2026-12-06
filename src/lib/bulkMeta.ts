/**
 * Editing the info of several videos at once (library/BulkInfoModal.vue).
 *
 * Each field starts from what the videos share: their one value when they all
 * agree, or "mixed" when they don't. Only the fields changed are written, to
 * every video, so a mixed field left alone keeps each video's own value.
 * Clearing a field on purpose empties it on all of them, which is not the
 * same as leaving it mixed. Tags have their own dialog (TagsModal), which
 * adds and removes instead of replacing.
 */
import type { VideoMeta } from './idb'

/** The fields that make sense to share across videos. Notes and the source link belong to one. */
export const BULK_FIELDS = ['artist', 'creator', 'date', 'rating'] as const
export type BulkField = typeof BULK_FIELDS[number]

export const BULK_LABELS: Record<BulkField, string> = {
  artist: 'Video by',
  creator: 'Script by',
  date: 'Date',
  rating: 'Rating',
}

type Value = string | number

/** One field of the dialog. */
export interface BulkFieldDraft {
  /** What every video has, when they agree; undefined for none. */
  initial: Value | undefined
  /** The videos disagree. */
  mixed: boolean
  /** As it stands in the dialog. */
  value: Value | undefined
  /** Emptied on purpose ("Clear on all"), for a mixed field, where empty would otherwise mean "leave it". */
  cleared: boolean
}

export type BulkDraft = Record<BulkField, BulkFieldDraft>

/** What to do with a field: absent leaves it, null empties it, a value sets it. */
export type BulkEdit = Partial<Record<BulkField, Value | null>>

/** A name as compared and kept: spaces tidied. */
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()

/** A field's value with "nothing" spelled one way: undefined (empty text, rating 0). */
export function normal(field: BulkField, v: unknown): Value | undefined {
  if (field === 'rating') {
    const n = typeof v === 'number' ? Math.round(v) : Number.NaN
    return n >= 1 && n <= 5 ? n : undefined
  }
  if (typeof v !== 'string')
    return undefined
  return tidy(v) || undefined
}

/** Values as compared across videos: "Night Studio" and "night studio" are one name. */
function same(a: Value | undefined, b: Value | undefined) {
  return a === b || (typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase())
}

/** The dialog's start: each field's shared value (as the first video spells it), or mixed. */
export function bulkDraft(metas: readonly VideoMeta[]): BulkDraft {
  const out = {} as BulkDraft
  for (const f of BULK_FIELDS) {
    const values = metas.map(m => normal(f, m[f]))
    const first = values[0]
    const mixed = values.some(v => !same(v, first))
    out[f] = { initial: mixed ? undefined : first, mixed, value: mixed ? undefined : first, cleared: false }
  }
  return out
}

/** What saving does with one field, from where it started and where it is now. */
export function fieldEdit(field: BulkField, d: BulkFieldDraft): Value | null | undefined {
  const now = normal(field, d.value)
  if (d.mixed) {
    if (now !== undefined)
      return now
    return d.cleared ? null : undefined
  }
  if (now === d.initial)
    return undefined
  return now ?? null
}

/** Every field saving would write. Empty when nothing was changed. */
export function bulkEdit(draft: BulkDraft): BulkEdit {
  const out: BulkEdit = {}
  for (const f of BULK_FIELDS) {
    const e = fieldEdit(f, draft[f])
    if (e !== undefined)
      out[f] = e
  }
  return out
}

/**
 * One video's info with the edit made, or null when it already says all that.
 * `meta` is its saved info over its script's own (as the info dialog starts
 * from), so a text field is emptied to '' rather than removed: removed, the
 * script's own creator or date would show through again.
 */
export function applyBulkEdit(meta: VideoMeta, edit: BulkEdit): VideoMeta | null {
  const next: Record<string, unknown> = { ...meta }
  let changed = false
  for (const f of BULK_FIELDS) {
    if (!(f in edit))
      continue
    const want = edit[f]
    if (want === null || want === undefined) {
      if (normal(f, next[f]) !== undefined) {
        if (f === 'rating')
          delete next[f]
        else
          next[f] = ''
        changed = true
      }
      continue
    }
    if (next[f] === want)
      continue
    next[f] = want
    changed = true
  }
  return changed ? next as VideoMeta : null
}

/** "Video by and Rating", for the toast. */
export function editedLabels(edit: BulkEdit): string {
  const names = BULK_FIELDS.filter(f => f in edit).map(f => BULK_LABELS[f])
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '')
}
