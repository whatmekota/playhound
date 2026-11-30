import type { DownloadedMap } from './downloaded'
import type { TopicRecord } from './topicIndex'

/**
 * The Downloaded list mode: the downloaded marks joined to the topic index, newest download first.
 * Pure. A mark whose topic is not indexed (or an old one without a title) is still listed.
 */
export interface DownloadedItem {
  id: number
  slug: string
  title: string
  views: number | null
  like_count: number | null
  created_at: string
  category_id: number
  tags: string[]
  image_url: string | null
  creator: string | null
  /** When the last download of it finished (ms). */
  downloadedAt: number
}

export function downloadedList(map: DownloadedMap, record: (id: number) => TopicRecord | undefined): DownloadedItem[] {
  return Object.entries(map)
    .map(([key, mark]): DownloadedItem => {
      const id = Number(key)
      const r = record(id)
      return {
        id,
        slug: r?.slug ?? 'topic',
        // The index is fresher than the title kept at download time; either beats a bare id.
        title: r?.title || mark.title || `Topic ${id}`,
        views: r?.views ?? null,
        like_count: r?.likeCount ?? null,
        created_at: r?.created ?? '',
        category_id: r?.category ?? 0,
        tags: r?.tags ?? [],
        image_url: r?.image ?? mark.image ?? null,
        creator: r?.creator ?? null,
        downloadedAt: mark.at,
      }
    })
    .sort((a, b) => b.downloadedAt - a.downloadedAt || b.id - a.id)
}

/**
 * The item as the list should show it now: every field from the fresh data, except that a cover,
 * counts and poster it lacks are kept from `old`, where opening the post may have filled them in.
 */
export function mergeDownloadedItem(fresh: DownloadedItem, old?: Partial<DownloadedItem>): DownloadedItem {
  return {
    ...fresh,
    image_url: fresh.image_url ?? old?.image_url ?? null,
    like_count: fresh.like_count ?? old?.like_count ?? null,
    views: fresh.views ?? old?.views ?? null,
    creator: fresh.creator ?? old?.creator ?? null,
  }
}

export const downloadedCount = (map: DownloadedMap) => Object.keys(map).length
