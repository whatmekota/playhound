import type { ByteSink } from './backupValues'
import type { BackupStore, VideoMeta } from './idb'
import type { SaveResult } from './saveFile'
import { decodeValue, encodeValue, fileRefs, isFileRef, MissingFile, UnwritableValue, valueSize } from './backupValues'
import { BACKUP_STORES, countStore, deleteDatabase, exportStore, importStore, PICKED_IMAGE, PICKED_THUMB_PREFIX, pluginDb, thumbDb } from './idb'
import { isOwnKey, NOT_BACKED_UP, runMigrations, SCHEMA_VERSION, storedSchema } from './persist'
import { saveFile } from './saveFile'
import { markSetupDone } from './setup'
import { blobBytes, blobText, looksLikeZip, openZip, ZipDamaged, ZipMissing, ZipTooBig, ZipWriter } from './zip'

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
 *
 * The file, since 2.4.7: a zip (stored, lib/zip) holding `backup.json`, the
 * Backup below, and the plugins' bigger values as files of their own,
 * `plugins/<id>/<n>.bin` (bytes as they are: a model, a sound) and
 * `plugins/<id>/<n>.json` (a big value written out, such as a long text),
 * which backup.json points at (backupValues FileRef). Until then it was the
 * Backup as one JSON text with bytes in base64, and that broke on plugin
 * files: playmate keeps 3D models of tens of MB, and the one string passed
 * the longest a JS engine makes ("Invalid string length", sooner on a
 * 32-bit Android WebView), on the way out and on the way back in. Now no
 * string holds more than one record: backup.json is written a record at a
 * time and stays small, the archive is a Blob made of parts, and a restore
 * reads each file from the picked File when it gets to it. A .json backup
 * still restores as it always did; which one a file is, its first bytes say.
 *
 * Plugin values over LARGE_PLUGIN_VALUE (5 MB) can be left out, a switch in
 * the Backup panel: what's left out is listed in the file (`leftOut`), so a
 * restore can say so. playhound can't tell a file a plugin can fetch again
 * from one the user made, so it goes by size.
 */

export const BACKUP_VERSION = 1

const KEYS_SCHEMA = 'ph:schema'

/** A plugin value bigger than this is a large plugin file, which the user can leave out of a backup. */
export const LARGE_PLUGIN_VALUE = 5 * 1024 * 1024
/** Large plugin files adding up to more than this start left out: a file that big is slow to save and may not fit on a phone. */
export const LEAVE_OUT_ABOVE = 500 * 1024 * 1024
/** Bytes under this stay in backup.json as base64; more go in a file of their own. */
const INLINE_BYTES = 16 * 1024
/** A plugin value whose JSON is longer than this goes in a file of its own, so backup.json stays small enough to read anywhere. */
const INLINE_JSON = 64 * 1024
/** And past this much plugin JSON in backup.json, every further value does. */
const INLINE_JSON_TOTAL = 32 * 1024 * 1024
/** backup.json is put together in pieces of about this many characters, never as one string. */
const JSON_PIECE = 1024 * 1024
/** A restore writes plugin data to the database in batches of about this many bytes, so it never holds all of it. */
const RESTORE_BATCH = 32 * 1024 * 1024
/** The file's name in a backup zip. */
const BACKUP_JSON = 'backup.json'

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
    /** Large values left out when it was made, [key, bytes]. Since 2.4.7. */
    leftOut?: [string, number][]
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

/** The plugins installed now, as a backup lists them. */
async function installedPlugins(): Promise<BackedUpPlugin[]> {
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
  return installed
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

/** The stores of BACKUP_STORES, each as [key, value] records. */
async function collectIdb(): Promise<Backup['idb']> {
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
  return idb
}

/** backup.json, put together a record at a time as UTF-8 pieces: no string ever holds all of it. */
class JsonPieces {
  readonly pieces: Uint8Array[] = []
  private text = ''
  private encoder = new TextEncoder()

  write(s: string) {
    this.text += s
    if (this.text.length >= JSON_PIECE)
      this.flush()
  }

  /** Items, already written as JSON, one a line with commas between. */
  items(list: Iterable<string>) {
    let first = true
    for (const item of list) {
      this.write(first ? `\n${item}` : `,\n${item}`)
      first = false
    }
  }

  done(): Uint8Array[] {
    this.flush()
    return this.pieces
  }

  private flush() {
    if (this.text) {
      this.pieces.push(this.encoder.encode(this.text))
      this.text = ''
    }
  }
}

function* asJson<T>(list: Iterable<T>, write: (x: T) => string = x => JSON.stringify(x)): Generator<string> {
  for (const x of list)
    yield write(x)
}

export interface BackupOptions {
  /** Leave out plugin values over LARGE_PLUGIN_VALUE. */
  leaveOutLarge?: boolean
  /** The biggest the file may be: 4 GB, what a zip can say (lower only in tests). */
  limit?: number
}

export interface BackupFile {
  blob: Blob
  name: string
  /** Plugin values left out for their size, [key, bytes]: as asked, or too big to write down here. */
  leftOut: [string, number][]
}

/**
 * Make the backup file (see the top): everything gathered, written a record
 * at a time, plugins' bigger values as files of their own in the zip. Throws
 * ZipTooBig when it would pass 4 GB.
 */
export async function buildBackup(opts: BackupOptions = {}): Promise<BackupFile> {
  const s = JSON.stringify
  const zip = new ZipWriter(opts.limit)
  const json = new JsonPieces()
  const idb = await collectIdb()
  const thumbs = await collectPickedThumbs(idb.meta)

  json.write(`{"_app":"playhound","_version":${BACKUP_VERSION},"_exportedAt":${s(new Date().toISOString())},"_origin":${s(location.origin)},\n"local":{`)
  json.items(asJson(Object.entries(collectLocal()), ([k, v]) => `${s(k)}:${s(v)}`))
  json.write('\n},\n"idb":{')
  let store = 0
  for (const [name, records] of Object.entries(idb)) {
    json.write(`${store++ ? ',' : ''}\n${s(name)}:[`)
    json.items(asJson(records ?? []))
    json.write('\n]')
  }
  json.write('\n},\n"thumbs":[')
  json.items(asJson(thumbs))
  json.write(`\n],\n"plugins":{"installed":${s(await installedPlugins())},\n"entries":[`)

  const leftOut: [string, number][] = []
  const files = new Map<string, number>()
  const pathFor = (id: string, ext: string) => {
    const n = files.get(id) ?? 0
    files.set(id, n + 1)
    return `plugins/${id}/${n}.${ext}`
  }
  let inlined = 0
  let first = true
  for (const prefix of ['settings:', 'data:']) {
    let keys: string[] = []
    try {
      keys = await pluginDb.keys(prefix)
    }
    catch {
      continue
    }
    // One value at a time, read when its turn comes: a plugin's files are never all in memory together.
    for (const key of keys) {
      const id = pluginOfKey(key)
      if (!id)
        continue
      let value: unknown
      try {
        value = await pluginDb.get(key)
      }
      catch (err) {
        console.warn(`[backup] ${key} left out:`, err instanceof Error ? err.message : err)
        continue
      }
      if (value === undefined)
        continue
      const size = valueSize(value)
      if (opts.leaveOutLarge && size > LARGE_PLUGIN_VALUE) {
        leftOut.push([key, size])
        continue
      }
      const sink: ByteSink = async (data) => {
        if ((data instanceof Blob ? data.size : data.byteLength) < INLINE_BYTES)
          return null
        const path = pathFor(id, 'bin')
        await zip.add(path, data)
        return path
      }
      let line: string
      try {
        const body = s(await encodeValue(value, sink))
        if (body.length > INLINE_JSON || inlined > INLINE_JSON_TOTAL) {
          const path = pathFor(id, 'json')
          const bytes = new TextEncoder().encode(body)
          await zip.add(path, bytes)
          line = `[${s(key)},${s({ $ph: 'file', path, size: bytes.byteLength, of: 'json' })}]`
        }
        else {
          line = `[${s(key)},${body}]`
          inlined += line.length
        }
      }
      catch (err) {
        // A value with no written form (a folder handle) is left out, the rest of that plugin's data still goes.
        if (err instanceof UnwritableValue) {
          console.warn(`[backup] ${key} left out:`, err.message)
          continue
        }
        // One value too big for this device to write down (a string past
        // the longest it makes): left out as a large file would be, and said.
        if (err instanceof RangeError) {
          console.warn(`[backup] ${key} left out:`, err.message)
          leftOut.push([key, size])
          continue
        }
        throw err
      }
      json.write(first ? `\n${line}` : `,\n${line}`)
      first = false
    }
  }
  json.write(`\n],\n"leftOut":${s(leftOut)}}\n}\n`)
  await zip.add(BACKUP_JSON, json.done())
  return { blob: zip.finish(), name: backupFileName(), leftOut }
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

/** Plugins whose large files a backup was made without: name, how many, bytes. */
export function leftOutOf(b: Backup): { id: string, name: string, files: number, bytes: number }[] {
  const list = Array.isArray(b.plugins?.leftOut) ? b.plugins.leftOut : []
  const names = new Map(readInstalled(b.plugins?.installed).map(p => [p.id, p.name]))
  const by = new Map<string, { id: string, name: string, files: number, bytes: number }>()
  for (const e of list) {
    const id = Array.isArray(e) && typeof e[0] === 'string' ? pluginOfKey(e[0]) : null
    if (!id)
      continue
    const p = by.get(id) ?? { id, name: names.get(id) ?? id, files: 0, bytes: 0 }
    p.files++
    p.bytes += typeof e[1] === 'number' && e[1] > 0 ? e[1] : 0
    by.set(id, p)
  }
  return [...by.values()]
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
  /** A zip backup's other files (openBackup); none for a .json. */
  files: BackupFiles | null = null,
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

  const plugins = await restorePlugins(backup.plugins, skipped, files)
  return { localKeys, idbRecords, skipped, ...plugins }
}

/**
 * Plugins' settings and data back into the plugins database, merged like the
 * other records. Only those two kinds of key are written, whatever the file
 * holds: never a package (nothing from a file runs) nor a cache. A value
 * whose files are in the zip is read when its turn comes, and they're
 * written in batches, so a restore never holds all of a plugin's files.
 */
async function restorePlugins(section: Backup['plugins'] | undefined, skipped: string[], files: BackupFiles | null): Promise<Pick<RestoreResult, 'plugins' | 'pluginsToGet'>> {
  const written: string[] = []
  let batch: [string, unknown][] = []
  let batchBytes = 0
  let failed = false
  const flush = async () => {
    if (!batch.length)
      return
    try {
      await pluginDb.putMany(batch)
      written.push(...batch.map(([k]) => k))
    }
    catch (err) {
      if (!failed)
        skipped.push(`plugin settings and data${err instanceof Error && err.name !== 'Error' ? ` (${err.name})` : ''}`)
      failed = true
    }
    batch = []
    batchBytes = 0
  }
  for (const e of Array.isArray(section?.entries) ? section.entries : []) {
    if (!Array.isArray(e) || typeof e[0] !== 'string')
      continue
    if (!isBackedUpPluginKey(e[0])) {
      skipped.push(e[0])
      continue
    }
    let value: unknown
    try {
      value = await readPluginValue(e[1], files)
    }
    catch (err) {
      skipped.push(`${e[0]} (${whyNotRead(err)})`)
      continue
    }
    batch.push([e[0], value])
    batchBytes += valueSize(value)
    if (batchBytes >= RESTORE_BATCH)
      await flush()
  }
  await flush()
  const plugins = countPlugins(written)
  let here = new Set<string>()
  try {
    here = new Set((await pluginDb.keys('pkg:')).map(k => k.slice(4)))
  }
  catch {}
  const pluginsToGet = readInstalled(section?.installed).filter(p => !here.has(p.id))
  return { plugins, pluginsToGet }
}

/** A plugin's value from the file: its own file of JSON read if it has one, the files it points at read, then decoded. */
async function readPluginValue(encoded: unknown, files: BackupFiles | null): Promise<unknown> {
  let v = encoded
  if (isFileRef(v) && v.of === 'json') {
    if (!files)
      throw new MissingFile(v.path)
    v = JSON.parse(await files.text(v.path))
  }
  const bytes = new Map<string, Uint8Array<ArrayBuffer>>()
  for (const ref of fileRefs(v)) {
    if (!files)
      throw new MissingFile(ref.path)
    if (!bytes.has(ref.path))
      bytes.set(ref.path, await files.bytes(ref.path))
  }
  return decodeValue(v, bytes)
}

/** Why one plugin value didn't come back, for the Skipped line. */
function whyNotRead(err: unknown): string {
  if (err instanceof MissingFile || err instanceof ZipMissing)
    return 'its file is missing'
  if (err instanceof ZipDamaged)
    return 'its file is damaged'
  if (err instanceof RangeError)
    return 'too big for this device'
  return 'could not be read'
}

// ─── Opening a backup file ───────────────────────────────────────────────────

/** A zip backup's files besides backup.json, read one at a time. */
export interface BackupFiles {
  bytes: (path: string) => Promise<Uint8Array<ArrayBuffer>>
  text: (path: string) => Promise<string>
}

export interface OpenedBackup {
  data: Backup
  /** The plugins' files in a zip backup; null for a .json one. */
  files: BackupFiles | null
}

/** Something about a backup the user should read as it is. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupError'
  }
}

const NOT_A_BACKUP = 'That file is not a playhound backup'

function checked(data: unknown): Backup {
  const b = data as Backup | null
  if (!b || typeof b !== 'object' || b._app !== 'playhound' || !b.local || typeof b.local !== 'object')
    throw new BackupError(NOT_A_BACKUP)
  return b
}

/**
 * Read a picked backup file, either kind: a zip (2.4.7 on) by its directory
 * and backup.json, its other files left where they are until a restore
 * wants them; a .json (before) as it always was. Throws BackupError when it
 * isn't one.
 */
export async function openBackup(file: Blob): Promise<OpenedBackup> {
  if (looksLikeZip(await blobBytes(file.slice(0, 4)))) {
    const zip = await openZip(file).catch(() => {
      throw new BackupError('That zip is damaged or not a playhound backup')
    })
    // At the top, or in one folder: a backup unpacked and packed again.
    const at = [...zip.items.keys()].find(p => p === BACKUP_JSON || /^[^/]+\/backup\.json$/.test(p))
    if (!at)
      throw new BackupError(NOT_A_BACKUP)
    const base = at.slice(0, -BACKUP_JSON.length)
    let data: unknown
    try {
      data = JSON.parse(await zip.text(at))
    }
    catch (err) {
      if (err instanceof RangeError)
        throw err
      throw new BackupError('That zip is damaged or not a playhound backup')
    }
    return {
      data: checked(data),
      files: { bytes: p => zip.bytes(base + p), text: p => zip.text(base + p) },
    }
  }
  let data: unknown
  try {
    data = JSON.parse(await blobText(file))
  }
  catch (err) {
    if (err instanceof RangeError)
      throw new BackupError('This backup is too big to open on this device. Backups made with playhound 2.4.7 or later keep large plugin files apart and open anywhere: make a new one where this one came from.')
    if (err instanceof SyntaxError)
      throw new BackupError('That file is not valid JSON')
    throw err
  }
  return { data: checked(data), files: null }
}

/**
 * What went wrong with a backup, in plain words for the panel: never a bare
 * "Invalid string length".
 */
export function backupErrorMessage(err: unknown, doing: 'export' | 'import'): string {
  if (err instanceof BackupError)
    return err.message
  if (err instanceof ZipTooBig)
    return 'This backup would be over 4 GB, more than one file can hold. Leave out large plugin files and try again.'
  // "Invalid string length", "Array buffer allocation failed": more than this device holds at once.
  if (err instanceof RangeError) {
    return doing === 'export'
      ? 'This backup is too big to make on this device. Leave out large plugin files and try again.'
      : 'This backup is too big to open on this device.'
  }
  const name = (err as { name?: unknown } | null)?.name
  if (name === 'QuotaExceededError') {
    return doing === 'export'
      ? 'There isn\'t room on this device to make the backup. Free some space or leave out large plugin files, and try again.'
      : 'There isn\'t room on this device for all of it. Free some space and try again.'
  }
  if (name === 'NotReadableError' || name === 'NotFoundError')
    return doing === 'import' ? 'The file couldn\'t be read. Pick it again.' : 'Something couldn\'t be read while making the backup. Try again.'
  if (err instanceof Error && err.message)
    return err.message
  return doing === 'export' ? 'Export failed' : 'Import failed'
}

// ─── What's here ─────────────────────────────────────────────────────────────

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

export interface PluginSize {
  id: string
  /** Its name where it's installed, its id otherwise. */
  name: string
  /** Its settings and data, about as many bytes as they take in a backup. */
  bytes: number
  /** Its values over LARGE_PLUGIN_VALUE: how many, and their bytes. */
  large: number
  largeBytes: number
}

/**
 * How much each plugin keeps here, biggest first, for the Backup panel. Reads
 * every value (a cursor, one at a time) to measure it, so it's asked for
 * after the rest of the panel is up.
 */
export async function pluginSizes(): Promise<PluginSize[]> {
  const names = new Map((await installedPlugins()).map(p => [p.id, p.name]))
  const by = new Map<string, PluginSize>()
  for (const prefix of ['settings:', 'data:']) {
    try {
      await pluginDb.each(prefix, (key, value) => {
        const id = pluginOfKey(key)
        if (!id)
          return
        const p = by.get(id) ?? { id, name: names.get(id) ?? id, bytes: 0, large: 0, largeBytes: 0 }
        const size = valueSize(value)
        p.bytes += size
        if (size > LARGE_PLUGIN_VALUE) {
          p.large++
          p.largeBytes += size
        }
        by.set(id, p)
      })
    }
    catch {}
  }
  return [...by.values()].sort((a, b) => b.bytes - a.bytes)
}

/** The backup's file name: playhound-backup-2026-12-15.zip (.json until 2.4.6). */
export function backupFileName(when = new Date()): string {
  return `playhound-backup-${when.toISOString().slice(0, 10)}.zip`
}

/**
 * Save it as a file: a download in a browser and the desktop app, Android's
 * Save as screen in the Android app (its WebView saves no downloads; the
 * bytes go to the file in pieces, AndroidWritable, so its size is no matter).
 */
export function saveBackup(file: BackupFile): Promise<SaveResult> {
  return saveFile(file.blob, file.name, { dialog: false })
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
