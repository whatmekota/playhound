/**
 * Plugin API 9: the user's clips and clip lists, read-only. A clip is a
 * stretch of one library video (by its file name, the id library.list
 * gives it); a list is clip ids in play order. Plugins get copies, never
 * the store's own objects.
 */
import type { LibraryClip, LibraryClipList } from './types'
import type { Clip, ClipList } from '~/lib/clips'

/** Every clip, newest first as the Clips view lists them. */
export function clipsForPlugin(clips: readonly Clip[]): LibraryClip[] {
  return clips
    .filter(c => typeof c.videoName === 'string' && c.videoName && c.end > c.start)
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(c => ({ id: c.id, videoId: c.videoName, label: c.label, start: c.start, end: c.end, createdAt: c.createdAt }))
}

/** Every clip list, in the Clips view's order, holding only clips that are there. */
export function clipListsForPlugin(lists: readonly ClipList[], clips: readonly Clip[]): LibraryClipList[] {
  const have = new Set(clips.map(c => c.id))
  return lists.map(l => ({ id: l.id, name: l.name, clipIds: l.clipIds.filter(id => have.has(id)), createdAt: l.createdAt }))
}
