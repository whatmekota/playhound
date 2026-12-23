/**
 * What the library remembers of each file between visits, read once.
 *
 * Lengths (`dur:`), picture sizes (`dim:`) and the merged-script check
 * (`sniff:`) are kept in IndexedDB `meta` by file name, size and date; saved
 * info (tags, rating…) in `vidmeta` by name. Looking each one up on its own
 * was three transactions a video on every start, and every answer landed in
 * its own task, so the library drew itself again for each: ten thousand
 * videos, thirty thousand transactions. Here the four are read whole (four
 * requests), kept in memory, and put on the entries before the list shows.
 *
 * The maps follow what is written afterwards (remember*, and idb's
 * lib/storeChanges for saved info written anywhere in the app); a restore from a
 * backup throws them away to be read again. Null when IndexedDB cannot be
 * read: callers then look things up one by one, as before.
 */
import type { VideoMeta } from './idb'
import type { ScriptInfo } from './scriptSniff'
import type { VideoEntry } from '~/stores/libraryStore'
import { metaDb, videoMetaDb } from './idb'
import { onStoreChange } from './storeChanges'

export interface LibraryCaches {
  /** By `name|size|modified` of the video or audio file. */
  dur: Map<string, number>
  dim: Map<string, [number, number]>
  /** By `name|size|modified` of the script file. */
  sniff: Map<string, ScriptInfo>
  /** By the video's file name. */
  userMeta: Map<string, VideoMeta>
}

const PREFIXES = { dur: 'dur:', dim: 'dim:', sniff: 'sniff:' } as const

let caches: LibraryCaches | null = null
let loading: Promise<LibraryCaches | null> | null = null
let lastLoadMs = 0

/** `name|size|modified`: what a file's cached answers are keyed by. The format is as old as the caches. */
export const fileKey = (f: File, name = f.name) => `${name}|${f.size}|${f.lastModified}`

function strip<T>(records: [string, unknown][], prefix: string): Map<string, T> {
  const map = new Map<string, T>()
  for (const [k, v] of records)
    map.set(k.slice(prefix.length), v as T)
  return map
}

async function read(): Promise<LibraryCaches | null> {
  const t0 = performance.now()
  try {
    // Each read starts inside a promise: one that throws as it starts (no
    // IndexedDB here) must not leave the others without anyone listening.
    const later = <T>(fn: () => Promise<T>) => Promise.resolve().then(fn)
    const [dur, dim, sniff, user] = await Promise.all([
      later(() => metaDb.range(PREFIXES.dur)),
      later(() => metaDb.range(PREFIXES.dim)),
      later(() => metaDb.range(PREFIXES.sniff)),
      later(() => videoMetaDb.all()),
    ])
    return {
      dur: strip<number>(dur, PREFIXES.dur),
      dim: strip<[number, number]>(dim, PREFIXES.dim),
      sniff: strip<ScriptInfo>(sniff, PREFIXES.sniff),
      userMeta: new Map(user),
    }
  }
  catch {
    return null
  }
  finally {
    lastLoadMs = Math.round(performance.now() - t0)
  }
}

/** The caches, read the first time and kept. Null when they cannot be read. */
export function libraryCaches(): Promise<LibraryCaches | null> {
  if (caches)
    return Promise.resolve(caches)
  if (!loading) {
    const mine = loading = read().then((c) => {
      // Thrown away while it was being read (a restore): whoever asked gets it, nobody keeps it.
      if (loading === mine) {
        caches = c
        loading = null
      }
      return c
    })
  }
  return loading
}

/** The caches when they are in memory already. */
export function cachesNow(): LibraryCaches | null {
  return caches
}

/** How long the last read took (0 until there was one). */
export function cacheReadMs(): number {
  return lastLoadMs
}

/** Forget what is in memory; the next ask reads it again. */
export function resetLibraryCaches() {
  caches = null
  loading = null
}

export function rememberDuration(key: string, secs: number) {
  caches?.dur.set(key, secs)
  void metaDb.set(PREFIXES.dur + key, secs).catch(() => {})
}

export function rememberSize(key: string, size: [number, number]) {
  caches?.dim.set(key, size)
  void metaDb.set(PREFIXES.dim + key, size).catch(() => {})
}

export function rememberSniff(key: string, info: ScriptInfo) {
  caches?.sniff.set(key, info)
  void metaDb.set(PREFIXES.sniff + key, info).catch(() => {})
}

// Saved info is written from many places (the info dialog, bulk edits, downloads, plugins).
onStoreChange((store, key, value) => {
  if (key === null) {
    if (store === 'meta' || store === 'vidmeta' || store === '*')
      resetLibraryCaches()
    return
  }
  if (store !== 'vidmeta' || !caches)
    return
  if (value === undefined)
    caches.userMeta.delete(key)
  else
    caches.userMeta.set(key, value as VideoMeta)
})

/** The script an entry's merged check reads: its one main script, when it has exactly that. */
export function sniffTarget(e: VideoEntry): File | null {
  if (e.scriptType !== 'single' || e.channels)
    return null
  return e.scriptMatches.find(m => !m.isAlt)?.file ?? null
}

/** What one script check found, put on its entry. */
export function applySniff(e: VideoEntry, info: ScriptInfo) {
  e.channels = info.channels
  if (info.merged) {
    e.scriptType = 'merged'
    e.scriptCount = info.channels.length
  }
}

/**
 * Put what is cached on entries that do not have it yet: length, picture
 * size, saved info, the merged check. Meant for plain entries before they are
 * shown (one pass, nothing to redraw); on shown ones it is still one pass.
 */
export function applyCached(entries: readonly VideoEntry[], c: LibraryCaches) {
  for (const e of entries) {
    if (!e.userMeta) {
      const meta = c.userMeta.get(e.name)
      if (meta)
        e.userMeta = meta
    }
    if (e.remote)
      continue
    if (e.duration === null || !e.width) {
      const key = fileKey(e.file, e.name)
      if (e.duration === null) {
        const secs = c.dur.get(key)
        if (typeof secs === 'number' && Number.isFinite(secs))
          e.duration = secs
      }
      if (!e.width && e.kind !== 'audio') {
        const size = c.dim.get(key)
        if (Array.isArray(size) && size[0] > 0 && size[1] > 0) {
          e.width = size[0]
          e.height = size[1]
        }
      }
    }
    const script = sniffTarget(e)
    if (script) {
      const info = c.sniff.get(fileKey(script))
      if (info?.channels)
        applySniff(e, info)
    }
  }
}
