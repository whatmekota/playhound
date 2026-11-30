import type { SyncState } from '~/lib/wishlistSync'
import { useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'
import { KEYS } from '~/lib/persist'

/**
 * EroScripts posts starred to come back to: stream them again, or download the
 * video and scripts later. Kept with the user's own data (stats, playlists),
 * so Backup → Export carries them; only what is needed to list a post is
 * stored, and opening one fetches it fresh.
 */

export interface SavedPost {
  id: number
  slug: string
  title: string
  image_url: string | null
  tags: string[]
  created_at: string
  /** Unknown for a post starred from search results, until it is opened. */
  like_count: number | null
  views: number | null
  category_id: number
  /** Who posted it; posts saved before this was kept learn it when opened. */
  creator?: string | null
  savedAt: number
  /** The forum bookmark mirroring this star, once there is one. */
  bookmarkId?: number | null
  /** Whether the forum has the star as a bookmark; missing counts as `local`. */
  syncState?: SyncState
}

/** What a topic from the forum's lists has, as far as saving goes. */
interface TopicLike {
  id: number
  slug: string
  title: string
  image_url: string | null
  tags: (string | { name: string })[]
  created_at: string
  like_count?: number | null
  views?: number | null
  category_id: number
  creator?: string | null
}

export const savedPosts = useLocalStorage<SavedPost[]>(KEYS.esSaved.key, [])

const savedIds = computed(() => new Set(savedPosts.value.map(p => p.id)))

export function isSaved(id: number) {
  return savedIds.value.has(id)
}

/** Star or unstar. Returns whether the post is saved now. */
export function toggleSaved(t: TopicLike): boolean {
  if (isSaved(t.id)) {
    savedPosts.value = savedPosts.value.filter(p => p.id !== t.id)
    return false
  }
  addSaved(t, { bookmarkId: null, syncState: 'local' })
  return true
}

/** Save a topic that is not saved yet, with where it stands with the forum (a bookmark found there is `synced`). */
export function addSaved(t: TopicLike, sync: { bookmarkId: number | null, syncState: SyncState }) {
  if (isSaved(t.id))
    return
  savedPosts.value = [{
    id: t.id,
    slug: t.slug,
    title: t.title,
    image_url: t.image_url,
    tags: (t.tags ?? []).map(x => (typeof x === 'string' ? x : x.name)),
    created_at: t.created_at,
    like_count: t.like_count ?? null,
    views: t.views ?? null,
    category_id: t.category_id,
    creator: t.creator ?? null,
    savedAt: Date.now(),
    ...sync,
  }, ...savedPosts.value]
}

/** Record where a saved post stands with the forum. */
export function setSync(id: number, sync: { bookmarkId: number | null, syncState: SyncState }) {
  const p = savedPosts.value.find(x => x.id === id)
  if (!p || ((p.bookmarkId ?? null) === sync.bookmarkId && (p.syncState ?? 'local') === sync.syncState))
    return
  savedPosts.value = savedPosts.value.map(x => (x.id === id ? { ...x, ...sync } : x))
}

/** Fill in what a saved post was missing (a cover, counts, who posted it) once it has been opened. */
export function refreshSaved(id: number, fresh: Partial<Pick<SavedPost, 'image_url' | 'like_count' | 'views' | 'title' | 'creator' | 'created_at'>>) {
  const i = savedPosts.value.findIndex(p => p.id === id)
  if (i < 0)
    return
  const p = savedPosts.value[i]
  const next = {
    ...p,
    image_url: fresh.image_url ?? p.image_url,
    like_count: fresh.like_count ?? p.like_count,
    views: fresh.views ?? p.views,
    title: fresh.title ?? p.title,
    creator: fresh.creator ?? p.creator ?? null,
    created_at: p.created_at || fresh.created_at || '',
  }
  if (JSON.stringify(next) !== JSON.stringify(p))
    savedPosts.value = savedPosts.value.map((x, k) => (k === i ? next : x))
}
