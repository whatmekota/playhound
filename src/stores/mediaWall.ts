import type { LibraryRef, SetupBase } from '~/lib/mediaSetups'
import { useLocalStorage } from '@vueuse/core'
import { computed, reactive } from 'vue'
import { fillLibraryUrls, libraryOpen, onLibraryRead, resolveLibraryRef } from '~/composables/useLibraryMedia'
import { GAP } from '~/composables/wallGeometry'
import { fitLayout, freeName, lasts, originOf, parseSetups, revive, storable } from '~/lib/mediaSetups'
import { KEYS } from '~/lib/persist'

export interface WallItem {
  id: string
  type: 'image' | 'video' | 'youtube'
  src: string // object URL for files, video ID for youtube
  label: string
  x: number
  y: number
  width: number
  height: number
  opacity: number
  playbackRate: number
  muted: boolean
  zIndex: number
  /** A video from the library: how to find it again after a restart. */
  lib?: LibraryRef
}

/** A media wall saved under a name: its tiles where they were, and its spacing. */
export interface WallSetup extends SetupBase {
  /** Bottom of the stack first. */
  items: Omit<WallItem, 'id' | 'zIndex'>[]
  gap: number
}

/** What loading a setup brought back, and what it couldn't. */
export interface WallLoad {
  /** From the disk, before playhound last closed: their files can't be opened again. */
  dropped: Omit<WallItem, 'id' | 'zIndex'>[]
  /** Library videos the library no longer has. */
  gone: number
  /** Library videos waiting for the library to open. */
  waiting: number
}

function readJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  }
  catch {
    return null
  }
}

const sessionItems = reactive<WallItem[]>([])
// YouTube and library tiles outlast a restart (a library tile's URL is made
// again from the library each session); tiles from the disk can't.
const persistedItems = useLocalStorage<WallItem[]>(KEYS.wallItems.key, [], {
  serializer: {
    read: (raw) => {
      const v = readJson(raw)
      return Array.isArray(v) ? v.map(storable) : []
    },
    write: v => JSON.stringify(v.map(storable)),
  },
})
const items = computed<WallItem[]>(() => [...persistedItems.value, ...sessionItems])
// Seeded past anything restored from storage, or a new tile would land behind
// the saved YouTube ones after a reload.
let zCounter = Math.max(0, ...persistedItems.value.map(i => i.zIndex ?? 0)) + 1

const gap = useLocalStorage(KEYS.wallGap.key, GAP.default)
const setups = useLocalStorage<WallSetup[]>(KEYS.wallSetups.key, [], {
  serializer: {
    read: raw => parseSetups<WallSetup>(readJson(raw), x => x.gap === undefined || typeof x.gap === 'number'),
    write: v => JSON.stringify(v),
  },
})

/** Object URLs of disk files, from this session: a setup's disk tiles come back while theirs are here. */
const alive = new Set<string>()

function addItem(item: Omit<WallItem, 'id' | 'zIndex'>): WallItem {
  const newItem: WallItem = { ...item, id: crypto.randomUUID(), zIndex: zCounter++ }
  if (lasts(item))
    persistedItems.value.push(newItem)
  else
    sessionItems.push(newItem)
  return newItem
}

function removeItem(id: string) {
  const si = sessionItems.findIndex(i => i.id === id)
  if (si >= 0)
    sessionItems.splice(si, 1)
  const pi = persistedItems.value.findIndex(i => i.id === id)
  if (pi >= 0)
    persistedItems.value.splice(pi, 1)
}

function updateItem(id: string, updates: Partial<WallItem>) {
  const si = sessionItems.find(i => i.id === id)
  if (si)
    Object.assign(si, updates)
  const pi = persistedItems.value.find(i => i.id === id)
  if (pi)
    Object.assign(pi, updates)
}

function bringToFront(id: string) {
  updateItem(id, { zIndex: zCounter++ })
}

function clearAll() {
  sessionItems.splice(0)
  persistedItems.value = []
}

// ─── Saved walls ────────────────────────────────────────────────────────────
/** The wall as it is now, as a setup. */
function capture(name: string, id: string = crypto.randomUUID()): WallSetup {
  const ordered = [...items.value].sort((a, b) => a.zIndex - b.zIndex)
  for (const i of ordered) {
    if (originOf(i) === 'disk' && i.src)
      alive.add(i.src)
  }
  return {
    id,
    name,
    savedAt: Date.now(),
    gap: gap.value,
    items: ordered.map(({ id: _id, zIndex: _z, ...rest }) => storable(rest)),
  }
}

/** Replace the wall with a setup's tiles. `bounds`: the wall's size, to fit a bigger layout into. */
function apply(setup: WallSetup, bounds?: { w: number, h: number }): WallLoad {
  const { items: back, dropped } = revive(setup.items, url => alive.has(url))
  const open = libraryOpen()
  let gone = 0
  const kept = back.filter((i) => {
    if (!i.lib)
      return true
    i.src = resolveLibraryRef(i.lib) ?? ''
    // Not in a library that has been read: gone. Not read yet: it waits.
    if (!i.src && open) {
      gone++
      return false
    }
    return true
  })
  const placed = bounds?.w && bounds.h ? fitLayout(kept, bounds) : kept
  clearAll()
  zCounter = 1
  for (const i of placed)
    addItem(i)
  gap.value = typeof setup.gap === 'number' ? setup.gap : GAP.default
  return { dropped, gone, waiting: kept.filter(i => i.lib && !i.src).length }
}

function saveSetup(name: string): WallSetup {
  const s = capture(freeName(name, setups.value.map(x => x.name)))
  setups.value = [s, ...setups.value]
  return s
}

/** Save the wall over a setup, keeping its name. Returns what it held before. */
function overwriteSetup(id: string): WallSetup | null {
  const i = setups.value.findIndex(s => s.id === id)
  if (i < 0)
    return null
  const before = setups.value[i]
  setups.value.splice(i, 1, capture(before.name, id))
  return before
}

function renameSetup(id: string, name: string) {
  const s = setups.value.find(x => x.id === id)
  const clean = name.trim()
  if (s && clean && clean !== s.name)
    s.name = freeName(clean, setups.value.filter(x => x.id !== id).map(x => x.name))
}

function deleteSetup(id: string): { setup: WallSetup, index: number } | null {
  const index = setups.value.findIndex(s => s.id === id)
  if (index < 0)
    return null
  const [setup] = setups.value.splice(index, 1)
  return { setup, index }
}

/** Put back a setup (an undone delete or overwrite). */
function putSetup(setup: WallSetup, index = 0) {
  const at = setups.value.findIndex(s => s.id === setup.id)
  if (at >= 0)
    setups.value.splice(at, 1, setup)
  else
    setups.value.splice(Math.min(index, setups.value.length), 0, setup)
}

/**
 * Load a saved wall in place of this one. Disk tiles from before a restart
 * are gone for good, so they leave the setup too (the caller says so once).
 */
function loadSetup(id: string, bounds?: { w: number, h: number }): { load: WallLoad, previous: WallSetup } | null {
  const setup = setups.value.find(s => s.id === id)
  if (!setup)
    return null
  const previous = capture('')
  const load = apply(setup, bounds)
  if (load.dropped.length)
    setup.items = setup.items.filter(i => !load.dropped.includes(i))
  return { load, previous }
}

let resolving = false

export function useMediaWallStore() {
  // Library tiles kept from last time get their URLs once the library is read.
  if (!resolving) {
    resolving = true
    onLibraryRead(() => fillLibraryUrls(items.value, (i, src) => updateItem(i.id, { src })))
  }
  return {
    items,
    addItem,
    removeItem,
    updateItem,
    bringToFront,
    clearAll,
    gap,
    setups,
    capture,
    apply,
    saveSetup,
    overwriteSetup,
    renameSetup,
    deleteSetup,
    putSetup,
    loadSetup,
  }
}
