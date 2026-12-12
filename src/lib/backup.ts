import type { BackupStore, VideoMeta } from './idb'
import type { SaveResult } from './saveFile'
import { decodeValue, encodeValue } from './backupValues'
import { BACKUP_STORES, countStore, deleteDatabase, exportStore, importStore, PICKED_IMAGE, PICKED_THUMB_PREFIX, pluginDb, thumbDb } from './idb'
import { isOwnKey, NOT_BACKED_UP, runMigrations, SCHEMA_VERSION, storedSchema } from './persist'
import { saveFile } from './saveFile'
import { markSetupDone } from './setup'

/**
 * Backup and restore of everything the app keeps in the browser.
 *
 * Browser storage is scoped to the origin — scheme, host *and port* — so
 * running the app on a different port makes existing data invisible even though
 * nothing was deleted. That is the usual reason a library looks "wiped", and
 * this is the way back: export on the origin that has the data, import on the
 * one you want to use.
 *
 * What a backup holds: every `ph:` key in localStorage but the app lock's PIN
 * (persist.NOT_BACKED_UP), so settings, playlists, bookmarks, clips and clip
 * lists, saved views, hide rules, rules, achievements, stats and the rest; the
 * IndexedDB stores in BACKUP_STORES (video info with tags, notes, ratings,
 * script tweaks and takes; playlists; the forum's topics with what you hid
 * and saw; the folder cache with the previews you picked and the hypno
 * pictures); plugins' settings and their own data (ctx.storage); and the
 * previews picked from a picture file, whose only copy is the thumbnail cache.
 *
 * What it leaves out, on purpose: the PIN; folder permissions (a
 * FileSystemDirectoryHandle is valid only where it was made); caches that are
 * made again from the files (thumbnails, scrub previews, soundtrack analyses,
 * the chapter index, plugin fingerprints, the plugin store's downloads); and
 * the plugins themselves: their code comes again from their source, which is
 * in the settings, so the file holds nothing that runs. Restoring code from a
 * file would also skip the install screen that shows what a plugin asks for.
 *
 * Plugins' settings and data were added in 2.4.6 under `plugins`, and the
 * picked pictures under `thumbs`. Both are new keys beside the old ones, so
 * the version stays 1: an older playhound reads such a file as before (and
 * skips what it doesn't know), and an older file has neither, which reads as
 * nothing to restore there.
 */

export const BACKUP_VERSION = 1

const KEYS_SCHEMA = 'ph:schema'

/** A plugin that was installed when the backup was made. Its code isn't in the file. */
export interface BackedUpPlugin {
  id: string
  name: string
  version: string
  /** The GitHub repository it was installed from; absent for one installed from a zip. */
  source?: string
}

export interface Backup {
  _app: 'playhound'
  _version: number
  _exportedAt: string
  _origin: string
  local: Record<string, string>
  idb: Partial<Record<BackupStore, [string, unknown][]>>
  /**
   * Plugins' settings (`settings:<id>`) and their own data (`data:<id>:<key>`),
   * values written by backupValues so bytes and files keep; and the plugins
   * installed then, so a restore can say which to get again. Since 2.4.6.
   */
  plugins?: {
    entries: [string, unknown][]
    installed: BackedUpPlugin[]
  }
  /** Previews picked from a picture file: [video name, JPEG data URL]. Since 2.4.6. */
  thumbs?: [string, string][]
}

/** What of the plugins database goes in a backup: settings and data, never a package or a cache. */
const PLUGIN_KEY = /^(?:settings:[a-z0-9][a-z0-9-]*|data:[a-z0-9][a-z0-9-]*:[\s\S]*)$/
export const isBackedUpPluginKey = (key: string) => PLUGIN_KEY.test(key)

/** The plugin a backed-up key belongs to: `settings:playmate`, `data:playmate:voices` → "playmate". */
export function pluginOfKey(key: string): string | null {
  return isBackedUpPluginKey(key) ? key.split(':')[1] : null
}

/** How many plugins have settings or data among these keys. */
export function countPlugins(keys: Iterable<string>): number {
  const ids = new Set<string>()
  for (const k of keys) {
    const id = pluginOfKey(k)
    if (id)
      ids.add(id)
  }
  return ids.size
}

const REPO = /^[\w.-]+\/[\w.-]+$/

/** The installed list from a file, as far as it can be trusted. */
function readInstalled(v: unknown): BackedUpPlugin[] {
  if (!Array.isArray(v))
    return []
  const out: BackedUpPlugin[] = []
  for (const p of v) {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(p.id))
      continue
    out.push({
      id: p.id,
      name: typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 80) : p.id,
      version: typeof p.version === 'string' ? p.version.slice(0, 40) : '',
      ...(typeof p.source === 'string' && REPO.test(p.source) ? { source: p.source } : {}),
    })
  }
  return out
}

/**
 * localStorage keys belonging to this app: everything listed in ./persist.ts,
 * plus the legacy names an older backup file may still carry (they are
 * migrated straight after a restore).
 */
export function isOurKey(key: string): boolean {
  return isOwnKey(key)
}

/** Everything in localStorage that belongs to this app, but the app lock's PIN. */
export function collectLocal(): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key || !isOurKey(key) || NOT_BACKED_UP.has(key))
      continue
    const value = localStorage.getItem(key)
    if (value !== null)
      out[key] = value
  }
  return out
}

/**
 * Plugins' settings and data, written for the file, and the plugins installed
 * now. A value that can't be written down is left out (and logged), the
 * rest of that plugin's data still goes.
 */
export async function collectPlugins(): Promise<NonNullable<Backup['plugins']>> {
  const entries: [string, unknown][] = []
  for (const prefix of ['settings:', 'data:']) {
    let records: [string, unknown][] = []
    try {
      records = await pluginDb.entries(prefix)
    }
    catch {
      continue
    }
    for (const [key, value] of records) {
      if (!isBackedUpPluginKey(key))
        continue
      try {
        entries.push([key, await encodeValue(value)])
      }
      catch (err) {
        console.warn(`[backup] ${key} left out:`, err instanceof Error ? err.message : err)
      }
    }
  }
  const installed: BackedUpPlugin[] = []
  try {
    for (const [, pkg] of await pluginDb.entries('pkg:')) {
      const p = pkg as { manifest?: { id?: unknown, name?: unknown, version?: unknown }, source?: unknown } | null
      const m = p?.manifest
      if (typeof m?.id !== 'string')
        continue
      installed.push({
        id: m.id,
        name: typeof m.name === 'string' ? m.name : m.id,
        version: typeof m.version === 'string' ? m.version : '',
        ...(typeof p?.source === 'string' && p.source ? { source: p.source } : {}),
      })
    }
  }
  catch {}
  return { entries, installed }
}

/** Video names whose preview was picked from a picture file, from the `meta` store's records. */
export function pickedImageNames(meta: readonly [string, unknown][] | undefined): string[] {
  return (meta ?? [])
    .filter(([k, v]) => k.startsWith(PICKED_THUMB_PREFIX) && v === PICKED_IMAGE)
    .map(([k]) => k.slice(PICKED_THUMB_PREFIX.length))
}

/** The pictures picked from a file, out of the thumbnail cache. One that's gone from it is skipped. */
async function collectPickedThumbs(meta: readonly [string, unknown][] | undefined): Promise<[string, string][]> {
  const out: [string, string][] = []
  for (const name of pickedImageNames(meta)) {
    try {
      const url = await thumbDb.get(name)
      if (typeof url === 'string' && url.startsWith('data:image/'))
        out.push([name, url])
    }
    catch {}
  }
  return out
}

export async function createBackup(): Promise<Backup> {
  const idb: Backup['idb'] = {}
  for (const name of BACKUP_STORES) {
    try {
      idb[name] = await exportStore(name)
    }
    catch {
      // A store that does not exist yet simply has nothing to back up.
      idb[name] = []
    }
  }

  return {
    _app: 'playhound',
    _version: BACKUP_VERSION,
    _exportedAt: new Date().toISOString(),
    _origin: location.origin,
    local: collectLocal(),
    idb,
    plugins: await collectPlugins(),
    thumbs: await collectPickedThumbs(idb.meta),
  }
}

export interface RestoreResult {
  localKeys: number
  idbRecords: number
  skipped: string[]
  /** Plugins whose settings or data came back. */
  plugins: number
  /** Plugins the backup had installed that aren't here: their settings and data wait for them. */
  pluginsToGet: BackedUpPlugin[]
}

/** What a backup file holds, for the import dialog. */
export function summarize(b: Backup) {
  const entries = Array.isArray(b.plugins?.entries) ? b.plugins.entries : []
  return {
    keys: Object.keys(b.local ?? {}).length,
    records: Object.values(b.idb ?? {}).reduce((s, r) => s + (r?.length ?? 0), 0),
    tagged: countTagged(b.idb?.vidmeta),
    plugins: countPlugins(entries.filter(Array.isArray).map(([k]) => String(k))),
  }
}

/**
 * Write a backup back into this origin.
 *
 * `replace` clears our own keys first, so a restore is exact rather than merged
 * on top of whatever is already here. It only ever touches keys this app owns.
 */
export async function restoreBackup(
  data: unknown,
  mode: 'merge' | 'replace' = 'merge',
): Promise<RestoreResult> {
  const backup = data as Backup
  if (!backup || backup._app !== 'playhound' || typeof backup.local !== 'object')
    throw new Error('Not a playhound backup file')

  const skipped: string[] = []

  if (mode === 'replace') {
    for (const key of Object.keys(collectLocal()))
      localStorage.removeItem(key)
  }

  let localKeys = 0
  for (const [key, value] of Object.entries(backup.local ?? {})) {
    // Never write keys outside our own namespace, whatever the file claims.
    if (!isOurKey(key)) {
      skipped.push(key)
      continue
    }
    // Nor a PIN: a file made by hand must not lock anyone out either.
    if (NOT_BACKED_UP.has(key))
      continue
    localStorage.setItem(key, value)
    localKeys++
  }
  // A backup from before the storage layout changed carries old key names;
  // bring them forward exactly as a normal start would.
  if (backup.local && !(KEYS_SCHEMA in backup.local)) {
    localStorage.removeItem(KEYS_SCHEMA)
    runMigrations(localStorage, storedSchema(localStorage))
  }
  else if (storedSchema(localStorage) < SCHEMA_VERSION) {
    runMigrations(localStorage)
  }
  // A backup comes from an install that was in use, older than the setup or
  // past it: restored onto a fresh one, the setup has nothing left to ask.
  markSetupDone(localStorage)

  let idbRecords = 0
  for (const name of BACKUP_STORES) {
    const records = backup.idb?.[name]
    if (!records?.length)
      continue
    try {
      // A plain copy: IndexedDB cannot store a Proxy (a backup held in Vue
      // state is one, all the way down), and the records came from JSON anyway.
      await importStore(name, JSON.parse(JSON.stringify(records)))
      idbRecords += records.length
    }
    catch (err) {
      skipped.push(`idb:${name}${err instanceof Error && err.name !== 'Error' ? ` (${err.name})` : ''}`)
    }
  }

  // Pictures picked from a file, after `meta` above has their marks.
  const thumbs = Array.isArray(backup.thumbs)
    ? backup.thumbs.filter((t): t is [string, string] => Array.isArray(t) && typeof t[0] === 'string' && typeof t[1] === 'string' && t[1].startsWith('data:image/'))
    : []
  if (thumbs.length) {
    try {
      await thumbDb.putMany(thumbs.map(([k, v]) => [k, v]))
      idbRecords += thumbs.length
    }
    catch {
      skipped.push('picked previews')
    }
  }

  const plugins = await restorePlugins(backup.plugins, skipped)
  return { localKeys, idbRecords, skipped, ...plugins }
}

/**
 * Plugins' settings and data back into the plugins database, merged like the
 * other records. Only those two kinds of key are written, whatever the file
 * holds: never a package (nothing from a file runs) nor a cache.
 */
async function restorePlugins(section: Backup['plugins'] | undefined, skipped: string[]): Promise<Pick<RestoreResult, 'plugins' | 'pluginsToGet'>> {
  const records: [string, unknown][] = []
  for (const e of Array.isArray(section?.entries) ? section.entries : []) {
    if (!Array.isArray(e) || typeof e[0] !== 'string')
      continue
    if (!isBackedUpPluginKey(e[0])) {
      skipped.push(e[0])
      continue
    }
    records.push([e[0], decodeValue(e[1])])
  }
  let plugins = 0
  if (records.length) {
    try {
      await pluginDb.putMany(records)
      plugins = countPlugins(records.map(([k]) => k))
    }
    catch (err) {
      skipped.push(`plugin settings and data${err instanceof Error && err.name !== 'Error' ? ` (${err.name})` : ''}`)
    }
  }
  let here = new Set<string>()
  try {
    here = new Set((await pluginDb.keys('pkg:')).map(k => k.slice(4)))
  }
  catch {}
  const pluginsToGet = readInstalled(section?.installed).filter(p => !here.has(p.id))
  return { plugins, pluginsToGet }
}

export interface StorageInventory {
  local: { key: string, bytes: number }[]
  idb: { store: string, records: number }[]
  totalBytes: number
  /** Videos with at least one tag of their own. */
  tagged: number
  /** Plugins with settings or data of their own here (installed or not). */
  plugins: number
}

/**
 * Videos with tags, in a set of `vidmeta` records. Tags travel inside each
 * video's saved info (with its notes and rating), so a backup carries them
 * without a key of their own; this is how the Backup panel can still say so.
 */
export function countTagged(records: [string, unknown][] | undefined): number {
  let n = 0
  for (const [, v] of records ?? []) {
    const tags = (v as VideoMeta | null)?.tags
    if (Array.isArray(tags) && tags.length)
      n++
  }
  return n
}

/**
 * What is actually stored on this origin right now.
 *
 * Exists because "my data is gone" is almost always "my data is on a different
 * origin" or "the folder permission lapsed", and guessing between those is
 * hopeless without simply looking.
 */
export async function inventory(): Promise<StorageInventory> {
  const local = Object.entries(collectLocal())
    .map(([key, value]) => ({ key, bytes: value.length }))
    .sort((a, b) => b.bytes - a.bytes)

  const idb: { store: string, records: number }[] = []
  let tagged = 0
  let picked = 0
  for (const name of BACKUP_STORES) {
    try {
      // The videos' own records are read to count their tags, and the
      // folder cache's for the pictures picked from a file; the rest are
      // counted where they are stored.
      if (name === 'vidmeta' || name === 'meta') {
        const records = await exportStore(name)
        idb.push({ store: name, records: records.length })
        if (name === 'vidmeta')
          tagged = countTagged(records)
        else
          picked = pickedImageNames(records).length
      }
      else {
        idb.push({ store: name, records: await countStore(name) })
      }
    }
    catch {
      idb.push({ store: name, records: 0 })
    }
  }
  if (picked)
    idb.push({ store: 'thumbs', records: picked })

  let pluginKeys: string[] = []
  try {
    pluginKeys = [...await pluginDb.keys('settings:'), ...await pluginDb.keys('data:')].filter(isBackedUpPluginKey)
  }
  catch {}
  idb.push({ store: 'plugins', records: pluginKeys.length })

  return {
    local,
    idb,
    totalBytes: local.reduce((s, k) => s + k.bytes, 0),
    tagged,
    plugins: countPlugins(pluginKeys),
  }
}

/** The backup's file name: playhound-backup-2026-11-28.json. */
export function backupFileName(when = new Date()): string {
  return `playhound-backup-${when.toISOString().slice(0, 10)}.json`
}

/**
 * Save it as a file: a download in a browser and the desktop app, Android's
 * Save as screen in the Android app (its WebView saves no downloads).
 */
export function saveBackup(backup: Backup): Promise<SaveResult> {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
  return saveFile(blob, backupFileName(), { dialog: false })
}

/**
 * Everything playhound keeps on this device, gone: its settings, the
 * library and the folders it remembers, playlists, stats, plugins with their
 * settings and data (the whole database goes, the plugins store with it).
 * The way past the app lock without its PIN, so it leaves nothing behind for
 * whoever goes that way. Video and script files are not touched. Reload
 * afterwards.
 */
export async function eraseAppData(): Promise<void> {
  const ours: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (key && isOurKey(key))
      ours.push(key)
  }
  await deleteDatabase()
  // The PIN last: if anything above fails, the lock is still on.
  for (const key of ours.sort((a, b) => Number(NOT_BACKED_UP.has(a)) - Number(NOT_BACKED_UP.has(b))))
    localStorage.removeItem(key)
}
