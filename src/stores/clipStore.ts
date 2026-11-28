import type { Clip, ClipData, ClipList } from '~/lib/clips'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { cleanClipData, defaultClipLabel, MIN_CLIP_SEC, moved } from '~/lib/clips'
import { KEYS } from '~/lib/persist'

/**
 * Clips (A–B loops kept for later) and the lists they are gathered into.
 * Stored together under one key, so a list never points at a clip that a
 * half-written save lost. Playing them is stores/clipRunStore.ts.
 */

const STORAGE_KEY = KEYS.clips.key

function load(): ClipData {
  try {
    return cleanClipData(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'))
  }
  catch {
    return { clips: [], lists: [] }
  }
}

/** A deleted clip, and where it sat in each list, so Undo puts it all back. */
export interface RemovedClip {
  clip: Clip
  places: { listId: string, index: number }[]
}

export const useClipStore = defineStore('clips', () => {
  const saved = load()
  const clips = ref<Clip[]>(saved.clips)
  const lists = ref<ClipList[]>(saved.lists)

  watch([clips, lists], () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ clips: clips.value, lists: lists.value }))
    }
    catch {}
  }, { deep: true })

  const byId = computed(() => new Map(clips.value.map(c => [c.id, c])))

  /** One video's clips, in the order they come in it. */
  function forVideo(videoName: string): Clip[] {
    return clips.value.filter(c => c.videoName === videoName).sort((a, b) => a.start - b.start || a.end - b.end)
  }

  /** Newest first, as the Clips view lists them. */
  const newestFirst = computed(() => clips.value.slice().sort((a, b) => b.createdAt - a.createdAt))

  /** The same stretch of the same video, saved before (within a frame or so). */
  function findSame(videoName: string, start: number, end: number): Clip | undefined {
    return clips.value.find(c => c.videoName === videoName && Math.abs(c.start - start) < 0.05 && Math.abs(c.end - end) < 0.05)
  }

  /** Save a stretch of a video. Null when it is too short to be one. */
  function add(videoName: string, start: number, end: number, label?: string): Clip | null {
    const a = Math.max(0, Math.min(start, end))
    const b = Math.max(start, end)
    if (!videoName || b - a < MIN_CLIP_SEC)
      return null
    const clip: Clip = {
      id: crypto.randomUUID(),
      videoName,
      start: a,
      end: b,
      label: label?.trim() || defaultClipLabel(a, b),
      createdAt: Date.now(),
    }
    clips.value.push(clip)
    return clip
  }

  function rename(id: string, label: string) {
    const c = clips.value.find(x => x.id === id)
    if (c && label.trim())
      c.label = label.trim()
  }

  /** Delete a clip, from every list too. Returns what Undo needs. */
  function remove(id: string): RemovedClip | null {
    const clip = byId.value.get(id)
    if (!clip)
      return null
    const places: RemovedClip['places'] = []
    for (const l of lists.value) {
      const index = l.clipIds.indexOf(id)
      if (index >= 0) {
        places.push({ listId: l.id, index })
        l.clipIds = l.clipIds.filter(x => x !== id)
      }
    }
    clips.value = clips.value.filter(c => c.id !== id)
    return { clip: { ...clip }, places }
  }

  /** Undo a delete: the clip comes back, in the lists and places it had. */
  function restore(r: RemovedClip) {
    if (!byId.value.has(r.clip.id))
      clips.value.push({ ...r.clip })
    for (const p of r.places) {
      const l = lists.value.find(x => x.id === p.listId)
      if (l && !l.clipIds.includes(r.clip.id)) {
        const ids = l.clipIds.slice()
        ids.splice(Math.min(p.index, ids.length), 0, r.clip.id)
        l.clipIds = ids
      }
    }
  }

  // ─── Lists ──────────────────────────────────────────────────────────────────

  function createList(name: string, clipIds: string[] = []): ClipList {
    const list: ClipList = { id: crypto.randomUUID(), name: name.trim() || 'Clip list', clipIds: [...new Set(clipIds.filter(id => byId.value.has(id)))], createdAt: Date.now() }
    lists.value.push(list)
    return list
  }

  function renameList(id: string, name: string) {
    const l = lists.value.find(x => x.id === id)
    if (l && name.trim())
      l.name = name.trim()
  }

  /** Delete a list (its clips stay). Returns it and where it was, for Undo. */
  function deleteList(id: string): { list: ClipList, index: number } | null {
    const index = lists.value.findIndex(x => x.id === id)
    if (index < 0)
      return null
    const list = { ...lists.value[index], clipIds: lists.value[index].clipIds.slice() }
    lists.value = lists.value.filter(x => x.id !== id)
    return { list, index }
  }

  function restoreList(r: { list: ClipList, index: number }) {
    if (lists.value.some(x => x.id === r.list.id))
      return
    const next = lists.value.slice()
    next.splice(Math.min(r.index, next.length), 0, { ...r.list, clipIds: r.list.clipIds.filter(id => byId.value.has(id)) })
    lists.value = next
  }

  /** Add clips to the end of a list, skipping any already in it. Returns how many went in. */
  function addToList(listId: string, clipIds: string[]): number {
    const l = lists.value.find(x => x.id === listId)
    if (!l)
      return 0
    const have = new Set(l.clipIds)
    const add = [...new Set(clipIds)].filter(id => !have.has(id) && byId.value.has(id))
    if (add.length)
      l.clipIds = [...l.clipIds, ...add]
    return add.length
  }

  function removeFromList(listId: string, clipId: string) {
    const l = lists.value.find(x => x.id === listId)
    if (l)
      l.clipIds = l.clipIds.filter(id => id !== clipId)
  }

  function moveInList(listId: string, from: number, to: number) {
    const l = lists.value.find(x => x.id === listId)
    if (l)
      l.clipIds = moved(l.clipIds, from, to)
  }

  function isInList(listId: string, clipId: string): boolean {
    return lists.value.find(x => x.id === listId)?.clipIds.includes(clipId) ?? false
  }

  /** The lists a clip is in. */
  function listsOf(clipId: string): ClipList[] {
    return lists.value.filter(l => l.clipIds.includes(clipId))
  }

  /** A video was renamed on disk (videoRename.ts): its clips follow it. */
  function renameVideo(oldName: string, newName: string) {
    if (!oldName || !newName || oldName === newName)
      return
    for (const c of clips.value) {
      if (c.videoName === oldName)
        c.videoName = newName
    }
  }

  return {
    clips,
    lists,
    byId,
    newestFirst,
    forVideo,
    findSame,
    add,
    rename,
    remove,
    restore,
    createList,
    renameList,
    deleteList,
    restoreList,
    addToList,
    removeFromList,
    moveInList,
    isInList,
    listsOf,
    renameVideo,
  }
})
