import type { MarkKind } from '~/lib/marks'
import { useLocalStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { DEFAULT_LEAD } from '~/lib/marks'
import { KEYS } from '~/lib/persist'
import { formatTime } from '~/lib/time'

export interface Bookmark {
  id: string
  videoName: string
  time: number // seconds
  label: string
  createdAt: number
}

/** The Bookmarks panel's lists: your bookmarks, or every finish or edge. */
export type BookmarksTab = 'bookmarks' | MarkKind

export interface BookmarksPanelPrefs {
  tab: BookmarksTab
  /** Seconds before a finish or edge that playing it starts. */
  lead: number
}

// Legacy key kept so existing bookmarks survive the rename.
const STORAGE_KEY = KEYS.bookmarks.key

function load(): Bookmark[] {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') }
  catch { return [] }
}

export const useBookmarkStore = defineStore('bookmarks', () => {
  const bookmarks = ref<Bookmark[]>(load())

  watch(bookmarks, v => localStorage.setItem(STORAGE_KEY, JSON.stringify(v)), { deep: true })

  function forVideo(videoName: string): Bookmark[] {
    return bookmarks.value.filter(b => b.videoName === videoName).sort((a, b) => a.time - b.time)
  }

  function add(videoName: string, time: number, label?: string): Bookmark {
    const bm: Bookmark = {
      id: crypto.randomUUID(),
      videoName,
      time,
      label: label ?? formatTime(time),
      createdAt: Date.now(),
    }
    bookmarks.value.push(bm)
    return bm
  }

  function remove(id: string) {
    bookmarks.value = bookmarks.value.filter(b => b.id !== id)
  }

  function rename(id: string, label: string) {
    const b = bookmarks.value.find(x => x.id === id)
    if (b)
      b.label = label
  }

  /** Is there one on this video at about this moment already? */
  function has(videoName: string, time: number): boolean {
    return bookmarks.value.some(b => b.videoName === videoName && Math.abs(b.time - time) < 0.5)
  }

  // ─── Finishes and edges ──────────────────────────────────────────────────────
  // Listed from the stats (lib/marks.ts); all that is kept here is the
  // panel's choices and which marks were taken off its lists.
  const panel = useLocalStorage<BookmarksPanelPrefs>(KEYS.bookmarksPanel.key, { tab: 'bookmarks', lead: DEFAULT_LEAD }, { mergeDefaults: true })
  /** By markId. Off the lists only: Stats and the timeline still count them. */
  const hiddenMarks = useLocalStorage<string[]>(KEYS.hiddenMarks.key, [])

  function hideMark(id: string) {
    if (!hiddenMarks.value.includes(id))
      hiddenMarks.value = [...hiddenMarks.value, id]
  }

  function unhideMark(id: string) {
    hiddenMarks.value = hiddenMarks.value.filter(x => x !== id)
  }

  /** Bring every hidden finish (or edge) back. */
  function unhideMarks(kind: MarkKind) {
    hiddenMarks.value = hiddenMarks.value.filter(x => !x.startsWith(`${kind}:`))
  }

  return { bookmarks, forVideo, add, remove, rename, has, panel, hiddenMarks, hideMark, unhideMark, unhideMarks }
})
