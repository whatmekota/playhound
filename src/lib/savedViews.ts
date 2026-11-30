import type { CategoryChoice } from './scriptCategories'
import type { TopicFilters } from './topicFilters'
import { DEFAULT_CATEGORIES, parseCategories } from './scriptCategories'
import { parseFilters } from './topicFilters'

/**
 * Saved views: a name for a filter selection plus the list mode it was made in (sort, period,
 * tags, search text, Free/Paid choice). Pure; stored by the composable. A view saved before a
 * field existed loads with that field's default, and damaged data never throws.
 */
export const MAX_VIEW_NAME = 60
/** Limits on what storage can hold, so a damaged or hand-edited backup stays small. */
const MAX_VIEWS = 100
const MAX_TAGS = 20
const MAX_TEXT = 200

const SORTS = ['latest', 'top', 'hot', 'all', 'saved', 'downloaded'] as const
const PERIODS = ['daily', 'weekly', 'monthly', 'yearly', 'all'] as const

export interface ViewTag { id: number, name: string, slug: string }

/** What the list was showing besides the local filters. */
export interface ViewMode {
  sort: typeof SORTS[number]
  period: typeof PERIODS[number]
  tags: ViewTag[]
  query: string
  categories: CategoryChoice
}

export interface SavedView {
  id: string
  name: string
  filters: TopicFilters
  mode: ViewMode
}

export type ViewResult = { views: SavedView[], error?: undefined } | { views?: undefined, error: string }

export function defaultMode(): ViewMode {
  return { sort: 'latest', period: 'all', tags: [], query: '', categories: { ...DEFAULT_CATEGORIES } }
}

const asRecord = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? v as Record<string, unknown> : {})
const shortText = (v: unknown, max = MAX_TEXT): v is string => typeof v === 'string' && v.length <= max

function parseMode(raw: unknown): ViewMode {
  const o = asRecord(raw)
  const pick = <T extends string>(list: readonly T[], v: unknown, d: T) => list.find(x => x === v) ?? d
  const tags = (Array.isArray(o.tags) ? o.tags : []).flatMap((t: unknown): ViewTag[] => {
    const { id, name, slug } = asRecord(t)
    return typeof id === 'number' && shortText(name) && shortText(slug) ? [{ id, name, slug }] : []
  }).slice(0, MAX_TAGS)
  return {
    sort: pick(SORTS, o.sort, 'latest'),
    period: pick(PERIODS, o.period, 'all'),
    tags,
    query: shortText(o.query) ? o.query : '',
    categories: { ...parseCategories(o.categories) },
  }
}

/** What storage held (maybe nothing, maybe from another version) as views; bad entries are dropped. */
export function parseViews(raw: unknown): SavedView[] {
  const wrapped = asRecord(raw).views
  const list: unknown[] = Array.isArray(raw) ? raw : Array.isArray(wrapped) ? wrapped : []
  const seen = new Set<string>()
  return list.flatMap((entry): SavedView[] => {
    const v = asRecord(entry)
    const name = shortText(v.name, MAX_VIEW_NAME) ? v.name.trim() : ''
    const id = shortText(v.id) ? v.id : ''
    if (!name || !id || seen.has(id))
      return []
    seen.add(id)
    return [{ id, name, filters: parseFilters(v.filters), mode: parseMode(v.mode) }]
  }).slice(0, MAX_VIEWS)
}

/** The message to show next to the name field, or '' when the name can be used (`except` is the view being renamed). */
export function nameProblem(views: readonly SavedView[], name: string, except?: string): string {
  const n = name.trim()
  if (!n)
    return 'Give the view a name.'
  if (n.length > MAX_VIEW_NAME)
    return `Use at most ${MAX_VIEW_NAME} characters.`
  return views.some(v => v.id !== except && v.name.toLowerCase() === n.toLowerCase()) ? 'A view with this name exists.' : ''
}

export function addView(views: readonly SavedView[], id: string, name: string, filters: TopicFilters, mode: ViewMode): ViewResult {
  const error = views.length >= MAX_VIEWS ? `Keep at most ${MAX_VIEWS} views: delete one first.` : nameProblem(views, name)
  return error ? { error } : { views: [...views, { id, name: name.trim(), filters: parseFilters(filters), mode: parseMode(mode) }] }
}

export function renameView(views: readonly SavedView[], id: string, name: string): ViewResult {
  const error = nameProblem(views, name, id)
  return error ? { error } : { views: views.map(v => (v.id === id ? { ...v, name: name.trim() } : v)) }
}

export function removeView(views: readonly SavedView[], id: string): SavedView[] {
  return views.filter(v => v.id !== id)
}
