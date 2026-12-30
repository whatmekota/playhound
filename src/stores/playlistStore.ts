import type { SummaryLookup } from '~/lib/tags'
import type { VideoEntry } from '~/stores/libraryStore'
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { needsSummary, normalizeTag, summaryFor, tagSet } from '~/lib/tags'

export interface PlaylistEntry {
  videoName: string // matches VideoEntry.name (filename)
  addedAt: number // timestamp
}

export interface Playlist {
  id: string
  name: string
  entries: PlaylistEntry[]
  createdAt: number
}

// ─── Smart Playlist ───────────────────────────────────────────────────────────
export type SmartRule
  = | { type: 'has_script' }
    | { type: 'starred' }
    | { type: 'multi_axis' }
    | { type: 'has_tag', tag: string }
    | { type: 'lacks_tag', tag: string }
    | { type: 'min_rating', rating: number }
    /** A library folder, or one inside it: "Videos", "Videos/sub" (as an entry's `path` starts). */
    | { type: 'in_folder', folder: string }
    | { type: 'no_script' }

export interface SmartPlaylist {
  id: string
  name: string
  rules: SmartRule[] // ALL rules must match (AND logic)
  createdAt: number
}

/** "Videos/sub" for what is typed or picked: no slashes around it, forward ones inside, lower-cased. */
const folderKey = (folder: string) => folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase()

/** Whether a video is in a folder or one inside it. An empty one is a rule still being filled in: all of them. */
export function inFolder(entry: Pick<VideoEntry, 'path' | 'folder'>, folder: string): boolean {
  const want = folderKey(folder)
  return !want || entry.folder.toLowerCase() === want || entry.path.toLowerCase().startsWith(`${want}/`)
}

/** Every folder videos are in, the ones above them included, for the rule's list. */
export function foldersOf(videos: readonly Pick<VideoEntry, 'path' | 'folder'>[]): string[] {
  const out = new Set<string>()
  for (const v of videos) {
    if (v.folder)
      out.add(v.folder)
    for (let i = v.path.lastIndexOf('/'); i > 0; i = v.path.lastIndexOf('/', i - 1)) {
      const dir = v.path.slice(0, i)
      // Those above it are in already.
      if (out.has(dir))
        break
      out.add(dir)
    }
  }
  return [...out].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
}

/**
 * The videos a smart playlist holds. Tag rules match manual and automatic
 * tags alike; `summaryOf` supplies the script analyses the automatic ones
 * need (without it, intensity and pace tags match nothing).
 */
export function evaluateSmartPlaylist(pl: SmartPlaylist, videos: VideoEntry[], summaryOf?: SummaryLookup): VideoEntry[] {
  return videos.filter((v) => {
    // Built once per video, and only when a rule asks.
    let tags: Set<string> | null = null
    const has = (tag: string) => (tags ??= tagSet(v, summaryFor(v, summaryOf))).has(normalizeTag(tag))
    return pl.rules.every((rule) => {
      switch (rule.type) {
        case 'has_script': return v.hasScript
        case 'no_script': return !v.hasScript
        case 'starred': return v.starred
        case 'multi_axis': return v.scriptCount > 1 || v.scriptType === 'merged'
        // An empty tag is a rule still being filled in: it should not empty the list meanwhile.
        case 'has_tag': return !normalizeTag(rule.tag) || has(rule.tag)
        case 'lacks_tag': return !normalizeTag(rule.tag) || !has(rule.tag)
        case 'min_rating': return ((v.userMeta?.rating ?? v.scriptMeta?.rating) ?? 0) >= rule.rating
        case 'in_folder': return inFolder(v, rule.folder)
        default: return true
      }
    })
  })
}

/** Whether one of a smart playlist's rules is about this tag ("Tagged" or "Not tagged"). */
export function smartNamesTag(pl: SmartPlaylist, tag: string): boolean {
  const t = normalizeTag(tag)
  return !!t && pl.rules.some(r => (r.type === 'has_tag' || r.type === 'lacks_tag') && normalizeTag(r.tag) === t)
}

/** Whether a smart playlist's contents move as scripts get analysed. */
export function smartUsesSummaries(pl: SmartPlaylist): boolean {
  return pl.rules.some(r => (r.type === 'has_tag' || r.type === 'lacks_tag') && needsSummary(normalizeTag(r.tag)))
}

const STORAGE_KEY = 'ph:playlists'
// Legacy storage key kept so existing data survives the rename.
const SMART_KEY = 'ph:playlists.smart'

function loadFromStorage(): Playlist[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? JSON.parse(raw) : []
  }
  catch { return [] }
}

function saveToStorage(lists: Playlist[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(lists))
}

function loadSmartFromStorage(): SmartPlaylist[] {
  try { return JSON.parse(localStorage.getItem(SMART_KEY) ?? '[]') }
  catch { return [] }
}

const DEFAULT_SMART: SmartPlaylist[] = [
  { id: 'smart:scripted', name: '✦ All Scripted', rules: [{ type: 'has_script' }], createdAt: 0 },
  { id: 'smart:multiaxis', name: '⊞ Multi-Axis', rules: [{ type: 'multi_axis' }], createdAt: 0 },
  { id: 'smart:starred', name: '★ Starred', rules: [{ type: 'starred' }], createdAt: 0 },
  { id: 'smart:noscript', name: '— No Script', rules: [{ type: 'no_script' }], createdAt: 0 },
]

export const usePlaylistStore = defineStore('playlists', () => {
  const playlists = ref<Playlist[]>(loadFromStorage())
  const smartPlaylists = ref<SmartPlaylist[]>([...DEFAULT_SMART, ...loadSmartFromStorage()])

  // Ensure "Favorites" always exists
  if (!playlists.value.find(p => p.id === 'favorites')) {
    playlists.value.unshift({ id: 'favorites', name: '★ Favorites', entries: [], createdAt: Date.now() })
  }

  // Auto-save whenever playlists change
  watch(playlists, v => saveToStorage(v), { deep: true })
  watch(smartPlaylists, (v) => {
    const user = v.filter(p => !p.id.startsWith('smart:'))
    localStorage.setItem(SMART_KEY, JSON.stringify(user))
  }, { deep: true })

  function createPlaylist(name: string): Playlist {
    const pl: Playlist = { id: crypto.randomUUID(), name, entries: [], createdAt: Date.now() }
    playlists.value.push(pl)
    return pl
  }

  function deletePlaylist(id: string) {
    if (id === 'favorites')
      return // can't delete favorites
    playlists.value = playlists.value.filter(p => p.id !== id)
  }

  function renamePlaylist(id: string, name: string) {
    const pl = playlists.value.find(p => p.id === id)
    if (pl && id !== 'favorites')
      pl.name = name
  }

  function addToPlaylist(id: string, videoName: string) {
    const pl = playlists.value.find(p => p.id === id)
    if (!pl)
      return
    if (pl.entries.some(e => e.videoName === videoName))
      return // already in
    pl.entries.push({ videoName, addedAt: Date.now() })
  }

  function removeFromPlaylist(id: string, videoName: string) {
    const pl = playlists.value.find(p => p.id === id)
    if (pl)
      pl.entries = pl.entries.filter(e => e.videoName !== videoName)
  }

  function toggleFavorite(videoName: string) {
    const fav = playlists.value.find(p => p.id === 'favorites')!
    if (fav.entries.some(e => e.videoName === videoName)) {
      fav.entries = fav.entries.filter(e => e.videoName !== videoName)
    }
    else {
      fav.entries.push({ videoName, addedAt: Date.now() })
    }
  }

  function isFavorite(videoName: string) {
    return playlists.value.find(p => p.id === 'favorites')?.entries.some(e => e.videoName === videoName) ?? false
  }

  function isInPlaylist(id: string, videoName: string) {
    return playlists.value.find(p => p.id === id)?.entries.some(e => e.videoName === videoName) ?? false
  }

  function exportAll(): string {
    return JSON.stringify(playlists.value, null, 2)
  }

  function importAll(json: string): boolean {
    try {
      const parsed: Playlist[] = JSON.parse(json)
      if (!Array.isArray(parsed))
        return false
      // Merge: keep existing, overwrite matching ids, append new
      for (const incoming of parsed) {
        const idx = playlists.value.findIndex(p => p.id === incoming.id)
        if (idx >= 0)
          playlists.value[idx] = incoming
        else playlists.value.push(incoming)
      }
      // Ensure favorites is first
      const favIdx = playlists.value.findIndex(p => p.id === 'favorites')
      if (favIdx > 0)
        playlists.value.unshift(playlists.value.splice(favIdx, 1)[0])
      return true
    }
    catch { return false }
  }

  function moveEntry(playlistId: string, fromIdx: number, toIdx: number) {
    const pl = playlists.value.find(p => p.id === playlistId)
    if (!pl)
      return
    const [item] = pl.entries.splice(fromIdx, 1)
    pl.entries.splice(toIdx, 0, item)
  }

  function createSmartPlaylist(name: string, rules: SmartRule[]): SmartPlaylist {
    const pl: SmartPlaylist = { id: crypto.randomUUID(), name, rules, createdAt: Date.now() }
    smartPlaylists.value.push(pl)
    return pl
  }

  function deleteSmartPlaylist(id: string) {
    if (id.startsWith('smart:'))
      return // built-ins are pinned
    smartPlaylists.value = smartPlaylists.value.filter(p => p.id !== id)
  }

  function renameSmartPlaylist(id: string, name: string) {
    const pl = smartPlaylists.value.find(p => p.id === id)
    if (pl && !id.startsWith('smart:'))
      pl.name = name
  }

  /** Replace a user smart playlist's rules. Built-ins stay as they are. */
  function setSmartRules(id: string, rules: SmartRule[]) {
    const pl = smartPlaylists.value.find(p => p.id === id)
    if (pl && !id.startsWith('smart:'))
      pl.rules = rules
  }

  /** Smart playlists with a rule about this tag. */
  function smartNaming(tag: string): SmartPlaylist[] {
    return smartPlaylists.value.filter(p => smartNamesTag(p, tag))
  }

  /**
   * A tag renamed (or merged into another) everywhere: rules about it follow
   * the new name. Returns the smart playlists that changed.
   */
  function renameTagInSmart(from: string, to: string): SmartPlaylist[] {
    const f = normalizeTag(from)
    const t = normalizeTag(to)
    if (!f || !t || f === t)
      return []
    const changed = smartNaming(f)
    for (const pl of changed) {
      pl.rules = pl.rules.map(r => ((r.type === 'has_tag' || r.type === 'lacks_tag') && normalizeTag(r.tag) === f ? { ...r, tag: t } : r))
    }
    return changed
  }

  return {
    playlists,
    smartPlaylists,
    createPlaylist,
    deletePlaylist,
    renamePlaylist,
    addToPlaylist,
    removeFromPlaylist,
    toggleFavorite,
    isFavorite,
    isInPlaylist,
    exportAll,
    importAll,
    moveEntry,
    createSmartPlaylist,
    deleteSmartPlaylist,
    renameSmartPlaylist,
    setSmartRules,
    smartNaming,
    renameTagInSmart,
  }
})
