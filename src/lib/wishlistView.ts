import type { TopicRecord } from './topicIndex'

/**
 * The Saved list's order, "updated since you last opened it" judged from list data alone, and the `w` key.
 * Pure; the star itself is useSavedPosts.
 */

export type WishlistSort = 'activity' | 'added' | 'title' | 'created'

export const WISHLIST_SORTS: { value: WishlistSort, label: string }[] = [
  { value: 'activity', label: 'Last activity' },
  { value: 'added', label: 'Recently added' },
  { value: 'title', label: 'Title' },
  { value: 'created', label: 'Created' },
]

/** What the index or the saved list knows about a topic, beyond what the list item carries. */
export interface WishMeta {
  lastPosted?: string | null
  savedAt?: number | null
}

function time(iso?: string | null) {
  const n = Date.parse(iso ?? '')
  return Number.isFinite(n) ? n : 0
}

/** Newest first (title: A to Z); a missing time sorts last and the topic id breaks ties. */
export function sortWishlist<T extends { id: number, title: string, created_at: string }>(
  items: readonly T[],
  by: WishlistSort = 'activity',
  meta: (id: number) => WishMeta = () => ({}),
): T[] {
  const key: Record<Exclude<WishlistSort, 'title'>, (t: T) => number> = {
    activity: t => time(meta(t.id).lastPosted) || time(t.created_at),
    added: t => meta(t.id).savedAt ?? 0,
    created: t => time(t.created_at),
  }
  return [...items].sort((a, b) =>
    (by === 'title' ? a.title.localeCompare(b.title) : key[by](b) - key[by](a)) || b.id - a.id)
}

/**
 * Why an opened topic counts as updated, from what its list data says now against what it said when
 * it was last opened; null when it does not. Never for a topic not opened since this was kept.
 * A topic first seen with no tags that later gets some is not flagged: a bookmark-only record knows no tags.
 */
export function updatedReason(r: TopicRecord): string | null {
  const s = r.lastSeen
  if (r.seenAt === null || !s)
    return null
  if (r.title !== s.title)
    return 'title changed'
  const added = r.tags.filter(t => !s.tags.includes(t))
  const removed = s.tags.filter(t => !r.tags.includes(t))
  if (s.tags.length && (added.length || removed.length))
    return `tags changed: ${[...added.map(t => `+${t}`), ...removed.map(t => `−${t}`)].join(' ')}`
  if (time(s.lastPosted) && time(r.lastPosted) > time(s.lastPosted))
    return 'new posts'
  return null
}

export const isUpdated = (r: TopicRecord) => updatedReason(r) !== null

/** What a key press hits: the element pressed on, as far as the `w` key needs it. */
export interface KeyLike {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  repeat?: boolean
  target: unknown
}
interface Closest { closest?: (selector: string) => { dataset?: { topicId?: string } } | null }

/**
 * The topic `w` stars or unstars: the card or row the key was pressed on, else the open one. Null for
 * any other key, a modifier, a held key, or typing in a field.
 */
export function starTargetId(e: KeyLike, openId: number | null): number | null {
  if (e.key.toLowerCase() !== 'w' || e.ctrlKey || e.metaKey || e.altKey || e.repeat)
    return null
  const el = e.target as (Closest & { isContentEditable?: boolean }) | null
  if (el?.isContentEditable || el?.closest?.('input, textarea, select'))
    return null
  const id = Number(el?.closest?.('[data-topic-id]')?.dataset?.topicId)
  return Number.isInteger(id) && id > 0 ? id : openId
}
