import type { SavedTweaks } from './scriptTweaks'
import type { TopicRecord } from './topicIndex'
import { storeChanged } from './storeChanges'

/**
 * Tiny IndexedDB wrapper for caching thumbnails and folder metadata.
 * Stores:
 *   "thumbs"    — key: filename, value: dataURL string
 *   "meta"      — key: string,   value: any
 *   "vidmeta"   — key: filename, value: VideoMeta (user editable overrides)
 *   "previews"  — key: name|size|mtime, value: PreviewRecord (scrub sprite sheets; a cache)
 *   "soundtracks" — key: name|size|mtime, value: SoundtrackRecord (beat analyses; a cache)
 *   "chapters"  — key: script name|size|mtime, value: ChapterIndexRecord (per-video chapters; a cache)
 *   "plugins"   — key: pkg:<id> | settings:<id> | data:<id>:<key>; installed plugins, their settings
 *                 and their own data. Settings and data go in a backup (see lib/backup), the
 *                 packages don't: they come again from their source. Also fp:<name>|<size>|<mtime>:
 *                 video fingerprints for plugins, and store:*, the plugin store's cache.
 *   "topics"    — key: forum topic id, value: TopicRecord (what the EroScripts lists showed, plus the user's hidden and seen marks)
 *   "traces"    — key: a session's start (ms, as a string), value: SessionTrace (its graph in Stats → History)
 */

// Storage identifier, not a brand string. Renaming it would orphan every
// user's playlists, video metadata and saved directory handles.
const DB_NAME = 'mwhoplayer'
const DB_VERSION = 10
let db: IDBDatabase | null = null

function openDB(): Promise<IDBDatabase> {
  if (db)
    return Promise.resolve(db)
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const d = req.result
      if (!d.objectStoreNames.contains('thumbs'))
        d.createObjectStore('thumbs')
      if (!d.objectStoreNames.contains('meta'))
        d.createObjectStore('meta')
      if (!d.objectStoreNames.contains('handles'))
        d.createObjectStore('handles')
      if (!d.objectStoreNames.contains('playlists'))
        d.createObjectStore('playlists')
      if (!d.objectStoreNames.contains('vidmeta'))
        d.createObjectStore('vidmeta')
      if (!d.objectStoreNames.contains('summaries'))
        d.createObjectStore('summaries')
      // v5: scrub preview strips.
      if (!d.objectStoreNames.contains('previews'))
        d.createObjectStore('previews')
      // v6: whole-track soundtrack analyses.
      if (!d.objectStoreNames.contains('soundtracks'))
        d.createObjectStore('soundtracks')
      // v7: the chapter index programmes build highlight reels from.
      if (!d.objectStoreNames.contains('chapters'))
        d.createObjectStore('chapters')
      // v8: installed plugins (see src/plugins).
      if (!d.objectStoreNames.contains('plugins'))
        d.createObjectStore('plugins')
      // v9: the EroScripts topic index (see lib/topicIndex).
      if (!d.objectStoreNames.contains('topics'))
        d.createObjectStore('topics')
      // v10: each session's samples (see lib/sessionTrace).
      if (!d.objectStoreNames.contains('traces'))
        d.createObjectStore('traces')
    }
    req.onsuccess = () => {
      db = req.result
      // Another tab upgrading the schema waits on this connection; let it go
      // and reopen on the next call.
      db.onversionchange = () => {
        db?.close()
        db = null
      }
      resolve(db)
    }
    req.onerror = () => reject(req.error)
  })
}

/**
 * Close this page's connection and delete the whole database (erasing
 * playhound, see eraseAppData). Another tab or window that still has it open
 * is asked to let go (its onversionchange closes it); the delete goes through
 * then, even if this page has reloaded meanwhile.
 */
export function deleteDatabase(): Promise<void> {
  db?.close()
  db = null
  storeChanged('*', null)
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME)
    req.onsuccess = () => resolve()
    req.onerror = () => resolve()
    req.onblocked = () => resolve()
  })
}

function tx(store: string, mode: IDBTransactionMode) {
  return db!.transaction(store, mode).objectStore(store)
}

/** Write several records in one transaction. */
async function putMany(store: string, records: readonly [string, unknown][]): Promise<void> {
  await openDB()
  return new Promise((resolve, reject) => {
    const tr = db!.transaction(store, 'readwrite')
    for (const [k, v] of records)
      tr.objectStore(store).put(v, k)
    tr.oncomplete = () => resolve()
    tr.onerror = () => reject(tr.error ?? new Error(`IndexedDB write failed: ${store}`))
    tr.onabort = () => reject(tr.error ?? new Error(`IndexedDB write failed: ${store}`))
  })
}

export async function idbGet<T>(store: string, key: string): Promise<T | undefined> {
  await openDB()
  return new Promise((resolve, reject) => {
    const req = tx(store, 'readonly').get(key)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export async function idbDel(store: string, key: string): Promise<void> {
  await openDB()
  return new Promise((resolve, reject) => {
    const req = tx(store, 'readwrite').delete(key)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}

export async function idbSet(store: string, key: string, value: unknown): Promise<void> {
  await openDB()
  return new Promise((resolve, reject) => {
    const req = tx(store, 'readwrite').put(value, key)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}

/** Every record whose key starts with `prefix`, as [key, value], in one transaction. */
export async function idbGetRange<T>(store: string, prefix: string): Promise<[string, T][]> {
  await openDB()
  return new Promise((resolve, reject) => {
    const range = prefix ? IDBKeyRange.bound(prefix, `${prefix}\uFFFF`) : undefined
    const os = db!.transaction(store, 'readonly').objectStore(store)
    const keysReq = os.getAllKeys(range)
    const valsReq = os.getAll(range)
    valsReq.onsuccess = () => {
      const keys = keysReq.result ?? []
      const vals = valsReq.result ?? []
      resolve(keys.map((k, i) => [String(k), vals[i] as T]))
    }
    valsReq.onerror = () => reject(valsReq.error)
    keysReq.onerror = () => reject(keysReq.error)
  })
}

/** Every key in a store. */
async function idbKeys(store: string): Promise<string[]> {
  await openDB()
  return new Promise((resolve, reject) => {
    const req = tx(store, 'readonly').getAllKeys()
    req.onsuccess = () => resolve((req.result ?? []).map(String))
    req.onerror = () => reject(req.error)
  })
}

async function idbClear(store: string): Promise<void> {
  await openDB()
  return new Promise((resolve, reject) => {
    const req = tx(store, 'readwrite').clear()
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}

/** Each session's samples, keyed by its start (lib/sessionTrace). Values are checked by the reader. */
export const traceDb = {
  get: (start: number) => idbGet<unknown>('traces', String(start)),
  set: (start: number, trace: unknown) => idbSet('traces', String(start), trace),
  del: (start: number) => idbDel('traces', String(start)),
  keys: () => idbKeys('traces'),
  clear: () => idbClear('traces'),
}

export const thumbDb = {
  get: (key: string) => idbGet<string>('thumbs', key),
  set: (key: string, dataUrl: string) => idbSet('thumbs', key, dataUrl),
  del: (key: string) => idbDel('thumbs', key),
  /** Several at once, in one transaction (a restore). */
  putMany: (records: readonly [string, string][]) => putMany('thumbs', records),
}

/**
 * A preview picked by hand is marked in `meta` under this prefix and the
 * video's name: the second it was taken at, or PICKED_IMAGE for a picture
 * from a file (lib/thumbs). Such a picture has no other copy than the
 * thumbnail cache, so a backup carries it (lib/backup).
 */
export const PICKED_THUMB_PREFIX = 'thumbAt:'
export const PICKED_IMAGE = -1

export const metaDb = {
  get: <T>(key: string) => idbGet<T>('meta', key),
  set: (key: string, value: unknown) => idbSet('meta', key, value),
  del: (key: string) => idbDel('meta', key),
  /** Every record whose key starts with `prefix` ("dur:"), in one transaction. */
  range: <T = unknown>(prefix: string) => idbGetRange<T>('meta', prefix),
}

export const handleDb = {
  get: (key: string) => idbGet<FileSystemDirectoryHandle>('handles', key),
  set: (key: string, value: FileSystemDirectoryHandle) => idbSet('handles', key, value),
  getList: (key: string) => idbGet<FileSystemDirectoryHandle[]>('handles', key),
  setList: (key: string, value: FileSystemDirectoryHandle[]) => idbSet('handles', key, value),
  del: async (key: string) => {
    await openDB()
    return new Promise<void>((resolve, reject) => {
      const req = db!.transaction('handles', 'readwrite').objectStore('handles').delete(key)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  },
}

export const playlistDb = {
  get: (key: string) => idbGet<any>('playlists', key),
  set: (key: string, value: unknown) => idbSet('playlists', key, value),
  del: async (key: string) => {
    await openDB()
    return new Promise<void>((resolve, reject) => {
      const req = db!.transaction('playlists', 'readwrite').objectStore('playlists').delete(key)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  },
  getAll: async (): Promise<{ key: string, value: any }[]> => {
    await openDB()
    return new Promise((resolve, reject) => {
      const store = db!.transaction('playlists', 'readonly').objectStore('playlists')
      const keys: string[] = []
      const values: any[] = []
      store.getAllKeys().onsuccess = (e) => { (e.target as any).result.forEach((k: string) => keys.push(k)) }
      store.getAll().onsuccess = (e) => {
        (e.target as any).result.forEach((v: any) => values.push(v))
        resolve(keys.map((k, i) => ({ key: k, value: values[i] })))
      }
      store.getAll().onerror = () => reject(new Error('IndexedDB getAll failed'))
    })
  },
}

/** Per-video user-editable metadata (merged with script metadata as source of truth) */
export interface VideoMeta {
  /** User notes / description */
  notes?: string
  /** Tags array (merged from script metadata + user additions) */
  tags?: string[]
  /** Script creator from metadata */
  creator?: string
  /** Who made the video itself (artist, studio, channel), as typed in its info. `creator` is the script's. */
  artist?: string
  /** Script date from metadata */
  date?: string
  /** Link to source (e.g. eroscripts) */
  url?: string
  /** User rating 1-5 */
  rating?: number
  /** How its scripts play here (range, invert, speed cap, smoothing, offset), by channel. */
  scriptTweaks?: SavedTweaks
  /**
   * The take picked in the Scripts panel to play as its main script: what
   * the take's name adds to the video's (lib/scriptTakes takeIdOf, " (soft)";
   * '' for the take named like the video). Absent: the usual one.
   */
  mainTake?: string
  /** Names given to its takes in the Scripts panel, by the same id. The files keep theirs. */
  takeNames?: Record<string, string>
}

/**
 * Whole-store access, for backup and restore.
 *
 * `handles` is deliberately not exportable: it holds FileSystemDirectoryHandle
 * objects, which are neither serialisable nor valid outside the origin that
 * created them. Folders have to be re-picked after a move.
 */
export const BACKUP_STORES = ['meta', 'playlists', 'vidmeta', 'summaries', 'topics', 'traces'] as const
export type BackupStore = typeof BACKUP_STORES[number]

/**
 * Keys in `meta` that stay on this device: the Android app's saved library
 * listings (lib/android/snapshot), which are addresses of files on this
 * phone and mean nothing anywhere else. Not counted, exported or restored.
 */
const LOCAL_META = 'libsnap:'
const isLocal = (name: BackupStore, key: unknown) => name === 'meta' && String(key).startsWith(LOCAL_META)

export async function exportStore(name: BackupStore): Promise<[string, unknown][]> {
  await openDB()
  return new Promise((resolve, reject) => {
    const store = db!.transaction(name, 'readonly').objectStore(name)
    const keysReq = store.getAllKeys()
    const valsReq = store.getAll()
    valsReq.onsuccess = () => {
      const keys = keysReq.result ?? []
      const vals = valsReq.result ?? []
      const all: [string, unknown][] = keys.map((k, i) => [String(k), vals[i]])
      resolve(name === 'meta' ? all.filter(([k]) => !isLocal(name, k)) : all)
    }
    valsReq.onerror = () => reject(new Error(`IndexedDB read failed: ${name}`))
  })
}

export async function countStore(name: BackupStore): Promise<number> {
  await openDB()
  return new Promise((resolve, reject) => {
    const store = db!.transaction(name, 'readonly').objectStore(name)
    const req = store.count()
    // Counted in the same transaction, so the two belong together.
    const localReq = name === 'meta' ? store.count(IDBKeyRange.bound(LOCAL_META, `${LOCAL_META}\uFFFF`)) : null
    req.onsuccess = () => {
      if (!localReq)
        resolve(req.result)
    }
    if (localReq)
      localReq.onsuccess = () => resolve(Math.max(0, req.result - localReq.result))
    req.onerror = () => reject(new Error(`IndexedDB count failed: ${name}`))
  })
}

const text = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback)
const numberOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** A stored or restored topic with every field the filters read, or null when it is not a topic at all. */
export function normalizeTopic(v: unknown): TopicRecord | null {
  const r = v as Partial<TopicRecord> | null
  if (!r || typeof r !== 'object' || typeof r.id !== 'number' || typeof r.title !== 'string')
    return null
  return {
    ...r,
    id: r.id,
    slug: text(r.slug, 'topic'),
    title: r.title,
    tags: Array.isArray(r.tags) ? r.tags.filter(t => typeof t === 'string') : [],
    category: numberOrNull(r.category) ?? 0,
    creator: text(r.creator, '') || null,
    created: text(r.created),
    lastPosted: text(r.lastPosted),
    likeCount: numberOrNull(r.likeCount),
    views: numberOrNull(r.views),
    image: text(r.image, '') || null,
    seenAt: numberOrNull(r.seenAt),
    hidden: r.hidden === true,
    props: r.props && typeof r.props === 'object' && !Array.isArray(r.props) ? r.props : {},
  }
}

/** A topic from a backup over the one already here: what the user marked since the backup was made is not undone. */
export function restoreTopic(here: TopicRecord, backedUp: TopicRecord): TopicRecord {
  const seenAt = Math.max(here.seenAt ?? 0, backedUp.seenAt ?? 0) || null
  const newer = (backedUp.seenAt ?? 0) > (here.seenAt ?? 0) ? backedUp : here
  const lastSeen = newer.lastSeen ?? here.lastSeen ?? backedUp.lastSeen
  return { ...backedUp, ...here, seenAt, hidden: here.hidden || backedUp.hidden, ...(lastSeen && { lastSeen }) }
}

export async function importStore(name: BackupStore, records: [string, unknown][]): Promise<void> {
  await openDB()
  return new Promise((resolve, reject) => {
    const tr = db!.transaction(name, 'readwrite')
    const store = tr.objectStore(name)
    for (const [k, v] of records) {
      if (isLocal(name, k))
        continue
      if (name !== 'topics') {
        store.put(v, k)
        continue
      }
      const incoming = normalizeTopic(v)
      if (!incoming)
        continue
      const key = String(incoming.id)
      store.get(key).onsuccess = (e) => {
        const here = normalizeTopic((e.target as IDBRequest).result)
        store.put(here ? restoreTopic(here, incoming) : incoming, key)
      }
    }
    tr.oncomplete = () => {
      storeChanged(name, null)
      resolve()
    }
    tr.onerror = () => reject(new Error(`IndexedDB write failed: ${name}`))
    tr.onabort = () => reject(new Error(`IndexedDB write failed: ${name}`))
  })
}

export interface ScriptSummary {
  /** Mean speed in position-units per second, 0-1 positions. */
  meanSpeed: number
  /** Mean stroke cycles per minute. */
  meanSpm: number
  peakSpeed: number
  durationMs: number
  /** When this was computed, so a changed script can be re-analysed. */
  actionCount: number
}

/**
 * Cached shape summaries, so the auto-director can compare videos it has not
 * loaded. Keyed by video filename.
 */
export const summaryDb = {
  get: (key: string) => idbGet<ScriptSummary>('summaries', key),
  set: (key: string, value: ScriptSummary) => idbSet('summaries', key, value),
  async all(): Promise<Record<string, ScriptSummary>> {
    await openDB()
    return new Promise((resolve, reject) => {
      const store = db!.transaction('summaries', 'readonly').objectStore('summaries')
      const keysReq = store.getAllKeys()
      const valsReq = store.getAll()
      valsReq.onsuccess = () => {
        const out: Record<string, ScriptSummary> = {}
        const keys = keysReq.result ?? []
        const vals = valsReq.result ?? []
        keys.forEach((k, i) => {
          out[String(k)] = vals[i]
        })
        resolve(out)
      }
      valsReq.onerror = () => reject(new Error('IndexedDB getAll failed'))
    })
  },
}

export const videoMetaDb = {
  get: (filename: string) => idbGet<VideoMeta>('vidmeta', filename),
  set: (filename: string, value: VideoMeta) => idbSet('vidmeta', filename, value).then(() => storeChanged('vidmeta', filename, value)),
  del: (filename: string) => idbDel('vidmeta', filename).then(() => storeChanged('vidmeta', filename, undefined)),
  /** Every video's saved info, as [file name, info], in one transaction. */
  all: () => idbGetRange<VideoMeta>('vidmeta', ''),
}

/** A scrub preview strip: frames packed into one JPEG sprite sheet. */
export interface PreviewRecord {
  /** Layout version, so a change to the format can ignore old entries. */
  v: number
  blob: Blob
  cols: number
  rows: number
  frameW: number
  frameH: number
  /** Seconds between frames; frame i shows (i + 0.5) × interval. */
  interval: number
  count: number
  /** Last time it was built or used (ms epoch), for pruning. */
  at: number
}

/**
 * Preview strips. A pure cache (rebuilt on demand), so not in BACKUP_STORES.
 * `prune` keeps the store from growing without bound on a large library.
 */
export const previewDb = {
  get: (key: string) => idbGet<PreviewRecord>('previews', key),
  set: (key: string, value: PreviewRecord) => idbSet('previews', key, value),
  async prune(keep: number): Promise<void> {
    await openDB()
    const store = db!.transaction('previews', 'readonly').objectStore('previews')
    const entries: { key: IDBValidKey, at: number }[] = await new Promise((resolve, reject) => {
      const out: { key: IDBValidKey, at: number }[] = []
      // A cursor over values hands back Blob handles, not their bytes, so this stays cheap.
      const req = store.openCursor()
      req.onsuccess = () => {
        const c = req.result
        if (!c)
          return resolve(out)
        out.push({ key: c.key, at: (c.value as PreviewRecord)?.at ?? 0 })
        c.continue()
      }
      req.onerror = () => reject(req.error)
    })
    if (entries.length <= keep)
      return
    entries.sort((a, b) => a.at - b.at)
    const tr = db!.transaction('previews', 'readwrite')
    for (const e of entries.slice(0, entries.length - keep))
      tr.objectStore('previews').delete(e.key)
    await new Promise<void>((resolve, reject) => {
      tr.oncomplete = () => resolve()
      tr.onerror = () => reject(tr.error)
    })
  },
}

/** A cached soundtrack analysis (see lib/beatTrack). */
export interface SoundtrackRecord {
  /** Analysis version it was made with; others are ignored and redone. */
  v: number
  /** The analysis itself, as plain arrays. */
  analysis: unknown
  /** When it was made (ms epoch). */
  at: number
}

/**
 * Soundtrack analyses. Slow to make (the whole audio track has to be
 * decoded) but small and always reproducible from the video, so a cache
 * rather than something to back up.
 */
export const soundtrackDb = {
  get: (key: string) => idbGet<SoundtrackRecord>('soundtracks', key),
  set: (key: string, value: SoundtrackRecord) => idbSet('soundtracks', key, value),
}

/**
 * The chapter index (see lib/chapterIndex). Rebuilt from the scripts on
 * demand, so a cache and not in BACKUP_STORES. Values are opaque here so this
 * file does not have to know the record's shape.
 */
export const chapterIndexDb = {
  set: (key: string, value: unknown) => idbSet('chapters', key, value),
  async all(): Promise<[string, unknown][]> {
    await openDB()
    return new Promise((resolve, reject) => {
      const store = db!.transaction('chapters', 'readonly').objectStore('chapters')
      const keysReq = store.getAllKeys()
      const valsReq = store.getAll()
      valsReq.onsuccess = () => {
        const keys = keysReq.result ?? []
        const vals = valsReq.result ?? []
        resolve(keys.map((k, i) => [String(k), vals[i]]))
      }
      valsReq.onerror = () => reject(new Error('IndexedDB read failed: chapters'))
    })
  },
  async clear(): Promise<void> {
    await openDB()
    return new Promise((resolve, reject) => {
      const req = db!.transaction('chapters', 'readwrite').objectStore('chapters').clear()
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  },
}

/**
 * The EroScripts topic index (see lib/topicIndex). Backed up because the
 * topics you hid and saw are in it; the rest is only what the lists showed.
 */
export const topicDb = {
  async getMany(ids: readonly number[]): Promise<(TopicRecord | undefined)[]> {
    await openDB()
    return new Promise((resolve, reject) => {
      const store = db!.transaction('topics', 'readonly').objectStore('topics')
      const out: (TopicRecord | undefined)[] = Array.from({ length: ids.length })
      ids.forEach((id, i) => {
        store.get(String(id)).onsuccess = (e) => { out[i] = normalizeTopic((e.target as IDBRequest).result) ?? undefined }
      })
      store.transaction.oncomplete = () => resolve(out)
      store.transaction.onerror = () => reject(new Error('IndexedDB read failed: topics'))
      store.transaction.onabort = () => reject(new Error('IndexedDB read failed: topics'))
    })
  },
  async putMany(records: readonly TopicRecord[]): Promise<void> {
    await openDB()
    return new Promise((resolve, reject) => {
      const tr = db!.transaction('topics', 'readwrite')
      for (const r of records)
        tr.objectStore('topics').put(r, String(r.id))
      tr.oncomplete = () => resolve()
      tr.onerror = () => reject(new Error('IndexedDB write failed: topics'))
      tr.onabort = () => reject(new Error('IndexedDB write failed: topics'))
    })
  },
  async all(): Promise<TopicRecord[]> {
    await openDB()
    return new Promise((resolve, reject) => {
      const req = db!.transaction('topics', 'readonly').objectStore('topics').getAll()
      req.onsuccess = () => resolve((req.result ?? []).map(normalizeTopic).filter((r): r is TopicRecord => r !== null))
      req.onerror = () => reject(req.error)
    })
  },
}

/**
 * Installed plugins, their settings and their data (see src/plugins). A
 * backup takes the settings and the data (`entries`, `putMany`), not the
 * packages.
 */
export const pluginDb = {
  get: <T>(key: string) => idbGet<T>('plugins', key),
  set: (key: string, value: unknown) => idbSet('plugins', key, value),
  async del(key: string): Promise<void> {
    await openDB()
    return new Promise((resolve, reject) => {
      const req = db!.transaction('plugins', 'readwrite').objectStore('plugins').delete(key)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  },
  /** Every key starting with `prefix`. */
  async keys(prefix: string): Promise<string[]> {
    await openDB()
    return new Promise((resolve, reject) => {
      const range = IDBKeyRange.bound(prefix, `${prefix}￿`)
      const req = db!.transaction('plugins', 'readonly').objectStore('plugins').getAllKeys(range)
      req.onsuccess = () => resolve((req.result ?? []).map(String))
      req.onerror = () => reject(req.error)
    })
  },
  /** Every record whose key starts with `prefix`, as [key, value]. */
  async entries(prefix: string): Promise<[string, unknown][]> {
    await openDB()
    return new Promise((resolve, reject) => {
      const range = IDBKeyRange.bound(prefix, `${prefix}\uFFFF`)
      const store = db!.transaction('plugins', 'readonly').objectStore('plugins')
      const keysReq = store.getAllKeys(range)
      const valsReq = store.getAll(range)
      valsReq.onsuccess = () => {
        const keys = keysReq.result ?? []
        const vals = valsReq.result ?? []
        resolve(keys.map((k, i) => [String(k), vals[i]]))
      }
      valsReq.onerror = () => reject(valsReq.error)
    })
  },
  /**
   * Each record whose key starts with `prefix`, one at a time through a
   * cursor, so a plugin's big files are never all in memory together (the
   * Backup panel's sizes). `fn` runs inside the transaction: it can't wait.
   */
  async each(prefix: string, fn: (key: string, value: unknown) => void): Promise<void> {
    await openDB()
    return new Promise((resolve, reject) => {
      const range = IDBKeyRange.bound(prefix, `${prefix}\uFFFF`)
      const req = db!.transaction('plugins', 'readonly').objectStore('plugins').openCursor(range)
      req.onsuccess = () => {
        const cursor = req.result
        if (!cursor)
          return resolve()
        try {
          fn(String(cursor.key), cursor.value)
        }
        catch (err) {
          return reject(err)
        }
        cursor.continue()
      }
      req.onerror = () => reject(req.error)
    })
  },
  /** Several at once, in one transaction (a restore). */
  putMany: (records: readonly [string, unknown][]) => putMany('plugins', records),
}
