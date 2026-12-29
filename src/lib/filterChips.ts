import type { PickField, TopicFilters } from './topicFilters'

/**
 * The filters in force as chips, for a row that shows them while the filter panel is closed (the
 * selection is kept across lists, so a list can be narrowed by something chosen elsewhere).
 * Authors are left out: they sit beside the author control. Pure.
 */
export type ChipAction
  = | { kind: 'pick', field: PickField, value: string }
    | { kind: 'new' }
    | { kind: 'streamable' }
    | { kind: 'duration' }

export interface FilterChip {
  key: string
  text: string
  action: ChipAction
}

const ROW_LABELS: Partial<Record<PickField, string>> = {
  status: 'Status',
  liked: 'Liked',
  downloaded: 'Downloaded',
  library: 'Library',
  axes: 'Axes',
  formats: 'Format',
  categories: 'Category',
  tags: 'Tag',
}
const ORDER: readonly PickField[] = ['status', 'liked', 'downloaded', 'library', 'axes', 'formats', 'categories', 'tags']

const minutes = (secs: number) => Math.round(secs / 6) / 10

/** "5–20 min", "5+ min" or "up to 20 min". */
export function durationText(min: number | null, max: number | null): string {
  if (min !== null && max !== null)
    return `${minutes(min)}–${minutes(max)} min`
  return min !== null ? `${minutes(min)}+ min` : `up to ${minutes(max ?? 0)} min`
}

export function filterChips(f: TopicFilters, nameOf: (field: PickField, value: string) => string): FilterChip[] {
  const out: FilterChip[] = []
  for (const field of ORDER) {
    for (const value of f[field] as string[])
      out.push({ key: `${field}:${value}`, text: `${ROW_LABELS[field]}: ${nameOf(field, value)}`, action: { kind: 'pick', field, value } })
  }
  if (f.onlyNew)
    out.push({ key: 'new', text: 'New only', action: { kind: 'new' } })
  if (f.multiOnly)
    out.push({ key: 'streamable', text: 'Several videos', action: { kind: 'streamable' } })
  else if (f.streamableOnly)
    out.push({ key: 'streamable', text: 'Streamable only', action: { kind: 'streamable' } })
  else if (f.scriptOnly)
    out.push({ key: 'streamable', text: 'Script only', action: { kind: 'streamable' } })
  if (f.minDuration !== null || f.maxDuration !== null)
    out.push({ key: 'duration', text: `Length ${durationText(f.minDuration, f.maxDuration)}`, action: { kind: 'duration' } })
  return out
}
