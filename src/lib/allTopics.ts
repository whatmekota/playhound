import type { TopicRecord } from './topicIndex'

/**
 * The All topics list: every topic the local index knows, searched and ordered here without a
 * request. The index grows as lists are browsed and as "Load older topics" reads further back. Pure.
 */
export type AllSort = 'activity' | 'newest' | 'likes' | 'views'

export const ALL_SORTS: { value: AllSort, label: string }[] = [
  { value: 'activity', label: 'Last activity' },
  { value: 'newest', label: 'Newest' },
  { value: 'likes', label: 'Most liked' },
  { value: 'views', label: 'Most viewed' },
]

/** A topic in the shape the lists draw. */
export interface AllItem {
  id: number
  slug: string
  title: string
  views: number | null
  like_count: number | null
  created_at: string
  last_posted_at: string
  category_id: number
  tags: string[]
  image_url: string | null
  creator: string | null
}

function time(iso: string) {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : 0
}

const KEY: Record<AllSort, (r: TopicRecord) => number> = {
  activity: r => time(r.lastPosted || r.created),
  newest: r => time(r.created || r.lastPosted),
  likes: r => r.likeCount ?? -1,
  views: r => r.views ?? -1,
}

/** Whether every word of `query` is in the title, the creator or a tag (case does not matter). An empty query matches all. */
export function matchesQuery(r: TopicRecord, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length)
    return true
  const hay = `${r.title}\n${r.creator ?? ''}\n${r.tags.join('\n')}`.toLowerCase()
  return words.every(w => hay.includes(w))
}

export function allList(records: Iterable<TopicRecord>, o: { query: string, sort: AllSort }): AllItem[] {
  const key = KEY[o.sort]
  return [...records]
    .filter(r => matchesQuery(r, o.query))
    .sort((a, b) => key(b) - key(a) || b.id - a.id)
    .map((r): AllItem => ({
      id: r.id,
      slug: r.slug,
      title: r.title,
      views: r.views,
      like_count: r.likeCount,
      created_at: r.created,
      last_posted_at: r.lastPosted,
      category_id: r.category,
      tags: r.tags,
      image_url: r.image,
      creator: r.creator,
    }))
}

/** The item as the list should show it now: every field from the fresh data, except that a cover, counts and poster it lacks are kept from `old`, where opening the post may have filled them in. */
export function mergeAllItem(fresh: AllItem, old?: Partial<AllItem>): AllItem {
  return {
    ...fresh,
    image_url: fresh.image_url ?? old?.image_url ?? null,
    like_count: fresh.like_count ?? old?.like_count ?? null,
    views: fresh.views ?? old?.views ?? null,
    creator: fresh.creator ?? old?.creator ?? null,
  }
}
