import type { LibraryRef, MediaRef, SetupBase } from '~/lib/mediaSetups'
import type { VideoEntry } from '~/stores/libraryStore'
import { useLocalStorage } from '@vueuse/core'
import { reactive, ref, watch } from 'vue'
import { useLFO } from '~/composables/useLFO'
import { fillLibraryUrls, libraryOpen, libraryUrl, onLibraryRead, refOf, resolveLibraryRef } from '~/composables/useLibraryMedia'
import { freeName, lasts, originOf, parseSetups, revive, storable } from '~/lib/mediaSetups'
import { KEYS } from '~/lib/persist'

export type TransitionName = 'fade' | 'slide' | 'zoom' | 'flip' | 'blur' | 'wipe' | 'rotate' | 'none'

export interface SlideshowItem {
  id: string
  type: 'image' | 'video' | 'youtube'
  src: string
  label: string
  duration?: number // per-slide delay override (seconds)
  fit?: 'contain' | 'cover' // per-slide object-fit
  /** A video from the library: how to find it again after a restart. */
  lib?: LibraryRef
}

export interface SlideshowOverlay {
  id: string
  type: 'image' | 'video'
  src: string
  label: string
  opacity: number
  blendMode: string
  enabled: boolean
  fit: 'cover' | 'contain' | 'fill'
}

export interface SlideshowSettings {
  delay: number
  transition: TransitionName
  loop: boolean
  shuffle: boolean
  beatSync: boolean
  beatsPerSlide: number
  /** Advance on the shared session pulse instead of a timer. */
  pulseSync: boolean
  /** Pulse cycles per slide when pulseSync is on. */
  pulsesPerSlide: number
  autoTransition: boolean
  lfoOverlays: boolean
  randomTransition: boolean
  transitionPool: TransitionName[]
}

/** The Motion section's switches (the LFO). */
export interface SlideshowMotion {
  zoom: boolean
  pan: boolean
  breathe: boolean
  depth: number
}

/** A slideshow saved under a name: its slides, overlays, timing and motion. */
export interface SlideshowSetup extends SetupBase {
  items: Omit<SlideshowItem, 'id'>[]
  overlays: Omit<SlideshowOverlay, 'id'>[]
  settings: SlideshowSettings
  motion: SlideshowMotion
}

/** What loading a setup brought back, and what it couldn't. */
export interface SlideshowLoad {
  /** Slides and overlays from the disk, before playhound last closed. */
  dropped: MediaRef[]
  /** Library videos the library no longer has. */
  gone: number
  /** Library videos waiting for the library to open. */
  waiting: number
}

const ALL_TRANSITIONS: TransitionName[] = ['fade', 'slide', 'zoom', 'flip', 'blur', 'wipe', 'rotate', 'none']

function readJson(raw: string | null): unknown {
  try {
    return raw === null ? null : JSON.parse(raw)
  }
  catch {
    return null
  }
}

/** Slides from YouTube and the library, kept from last time; their URLs come once the library is read. */
function loadItems(): SlideshowItem[] {
  const v = readJson(localStorage.getItem(KEYS.slideshowItems.key))
  if (!Array.isArray(v))
    return []
  return v
    .filter(i => i && typeof i === 'object' && typeof i.type === 'string' && typeof i.label === 'string' && lasts(i))
    .map(i => ({ ...storable(i as SlideshowItem), id: crypto.randomUUID() }))
}

const items = reactive<SlideshowItem[]>(loadItems())
const overlays = reactive<SlideshowOverlay[]>([])
const settings = useLocalStorage<SlideshowSettings>('ph:slideshow.settings', {
  delay: 5,
  transition: 'fade',
  loop: true,
  shuffle: false,
  beatSync: false,
  beatsPerSlide: 8,
  pulseSync: false,
  pulsesPerSlide: 8,
  autoTransition: false,
  lfoOverlays: false,
  randomTransition: false,
  transitionPool: ['fade', 'slide', 'zoom', 'flip', 'blur', 'wipe', 'rotate'],
}, { mergeDefaults: true })
const isPlaying = ref(false)
const currentIndex = ref(0)

// Slides from the disk can't be opened again after a restart, so only the rest are written down.
watch(items, (list) => {
  try {
    localStorage.setItem(KEYS.slideshowItems.key, JSON.stringify(list.filter(lasts).map(({ id: _id, ...rest }) => storable(rest))))
  }
  catch {}
}, { deep: true })

const setups = useLocalStorage<SlideshowSetup[]>(KEYS.slideshowSetups.key, [], {
  serializer: {
    read: raw => parseSetups<SlideshowSetup>(readJson(raw), x => Array.isArray(x.overlays) && !!x.settings && typeof x.settings === 'object'),
    write: v => JSON.stringify(v),
  },
})

/** Object URLs of disk files, from this session: a setup's disk slides come back while theirs are here. */
const alive = new Set<string>()

function addItem(item: Omit<SlideshowItem, 'id'>) {
  items.push({ ...item, id: crypto.randomUUID() })
}

/**
 * Library videos as slides, at the end. They stay after a restart: the
 * slideshow finds them again by path. A video whose file can't be read now
 * is left out. Returns how many went in.
 */
function addFromLibrary(entries: readonly VideoEntry[]): number {
  const wasEmpty = items.length === 0
  let n = 0
  for (const e of entries) {
    const src = libraryUrl(e)
    if (!src)
      continue
    addItem({ type: 'video', src, label: e.basename, lib: refOf(e) })
    n++
  }
  if (n && wasEmpty)
    currentIndex.value = 0
  return n
}

function removeItem(id: string) {
  const idx = items.findIndex(i => i.id === id)
  if (idx >= 0) {
    items.splice(idx, 1)
    if (currentIndex.value >= items.length && currentIndex.value > 0)
      currentIndex.value = items.length - 1
  }
}

function moveItem(from: number, to: number) {
  const [item] = items.splice(from, 1)
  items.splice(to, 0, item)
}

function updateItem(id: string, patch: Partial<SlideshowItem>) {
  const item = items.find(i => i.id === id)
  if (item)
    Object.assign(item, patch)
}

function addOverlay(overlay: Omit<SlideshowOverlay, 'id'>) {
  overlays.push({ ...overlay, id: crypto.randomUUID() })
}

function removeOverlay(id: string) {
  const idx = overlays.findIndex(o => o.id === id)
  if (idx >= 0)
    overlays.splice(idx, 1)
}

function updateOverlay(id: string, patch: Partial<SlideshowOverlay>) {
  const o = overlays.find(o => o.id === id)
  if (o)
    Object.assign(o, patch)
}

// ─── Saved slideshows ───────────────────────────────────────────────────────
/** The slideshow as it is now, as a setup. */
function capture(name: string, id: string = crypto.randomUUID()): SlideshowSetup {
  for (const i of [...items, ...overlays]) {
    if (originOf(i) === 'disk' && i.src)
      alive.add(i.src)
  }
  const lfo = useLFO().config
  return {
    id,
    name,
    savedAt: Date.now(),
    items: items.map(({ id: _id, ...rest }) => storable(rest)),
    overlays: overlays.map(({ id: _id, ...rest }) => ({ ...rest })),
    settings: JSON.parse(JSON.stringify(settings.value)),
    motion: { zoom: lfo.zoomEnabled, pan: lfo.panEnabled, breathe: lfo.opacityEnabled, depth: lfo.depthMultiplier },
  }
}

/** Replace the slideshow with a setup's slides, overlays and settings. */
function apply(setup: SlideshowSetup): SlideshowLoad {
  const isAlive = (url: string) => alive.has(url)
  const slides = revive(setup.items, isAlive)
  const layers = revive(setup.overlays ?? [], isAlive)
  const open = libraryOpen()
  let gone = 0
  const kept = slides.items.filter((i) => {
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
  items.splice(0, items.length, ...kept.map(i => ({ ...i, id: crypto.randomUUID() })))
  overlays.splice(0, overlays.length, ...layers.items.map(o => ({ ...o, id: crypto.randomUUID() })))
  currentIndex.value = 0
  if (setup.settings)
    settings.value = { ...settings.value, ...JSON.parse(JSON.stringify(setup.settings)) }
  if (setup.motion) {
    Object.assign(useLFO().config, {
      zoomEnabled: setup.motion.zoom,
      panEnabled: setup.motion.pan,
      opacityEnabled: setup.motion.breathe,
      depthMultiplier: setup.motion.depth,
    })
  }
  return { dropped: [...slides.dropped, ...layers.dropped], gone, waiting: kept.filter(i => i.lib && !i.src).length }
}

function saveSetup(name: string): SlideshowSetup {
  const s = capture(freeName(name, setups.value.map(x => x.name)))
  setups.value = [s, ...setups.value]
  return s
}

/** Save the slideshow over a setup, keeping its name. Returns what it held before. */
function overwriteSetup(id: string): SlideshowSetup | null {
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

function deleteSetup(id: string): { setup: SlideshowSetup, index: number } | null {
  const index = setups.value.findIndex(s => s.id === id)
  if (index < 0)
    return null
  const [setup] = setups.value.splice(index, 1)
  return { setup, index }
}

/** Put back a setup (an undone delete or overwrite). */
function putSetup(setup: SlideshowSetup, index = 0) {
  const at = setups.value.findIndex(s => s.id === setup.id)
  if (at >= 0)
    setups.value.splice(at, 1, setup)
  else
    setups.value.splice(Math.min(index, setups.value.length), 0, setup)
}

/**
 * Load a saved slideshow in place of this one. Disk slides from before a
 * restart are gone for good, so they leave the setup too (the caller says so once).
 */
function loadSetup(id: string): { load: SlideshowLoad, previous: SlideshowSetup } | null {
  const setup = setups.value.find(s => s.id === id)
  if (!setup)
    return null
  const previous = capture('')
  const load = apply(setup)
  if (load.dropped.length) {
    setup.items = setup.items.filter(i => !load.dropped.includes(i))
    setup.overlays = (setup.overlays ?? []).filter(o => !load.dropped.includes(o))
  }
  return { load, previous }
}

let resolving = false

export function useSlideshowStore() {
  // Library slides kept from last time get their URLs once the library is read.
  if (!resolving) {
    resolving = true
    onLibraryRead(() => fillLibraryUrls(items, (i, src) => (i.src = src)))
  }
  return {
    items,
    settings,
    isPlaying,
    currentIndex,
    addItem,
    addFromLibrary,
    removeItem,
    moveItem,
    updateItem,
    overlays,
    addOverlay,
    removeOverlay,
    updateOverlay,
    ALL_TRANSITIONS,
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
