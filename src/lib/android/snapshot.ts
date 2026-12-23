/**
 * The Android app's saved library listing.
 *
 * Listing a picked folder goes through Android's folder provider, one query
 * a directory: seconds on a phone's own storage, half a minute on a big
 * library, and it was paid at every start before a single card showed. A
 * NativeFile is plain data (its address, name, size, date), so the last
 * listing can be kept and brought back without touching the folder at all.
 * The library store shows that at once and reads the folders again behind it.
 *
 * Kept per picked folder in IndexedDB `meta` under "libsnap:<tree uri>", as
 * one JSON string. It never leaves the phone: lib/idb leaves these keys out
 * of a backup.
 *
 * Nothing here calls a plugin, so it is unit tested as it is.
 */
import { filePath, rememberPath } from '../browserApi'
import { metaDb } from '../idb'
import { keepUnchanged } from '../libraryWatch'
import { NativeFile } from './nativeFile'

export const SNAPSHOT_PREFIX = 'libsnap:'
/** How long after the folders' lists change the listing is written (several changes in a row are written once). */
export const saveDelay = { ms: 1500 }
const VERSION = 1

/** [path under the label, address past the shared start, size, modified, mime] and the name when it is not the path's last part. */
type Row = [string, string, number, number, string] | [string, string, number, number, string, string]

interface Packed {
  v: number
  label: string
  at: number
  /** What every file's address starts with. */
  base: string
  files: Row[]
}

function sharedStart(a: string, b: string): string {
  let i = 0
  const n = Math.min(a.length, b.length)
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i))
    i++
  return a.slice(0, i)
}

/**
 * A folder's listing as text. Null when it is not one this can bring back:
 * a file that is not a NativeFile, or one whose path is not under `label`.
 */
export function packListing(label: string, files: readonly File[], at = Date.now()): string | null {
  const lead = `${label}/`
  let base: string | null = null
  for (const f of files) {
    if (!(f instanceof NativeFile) || !filePath(f).startsWith(lead))
      return null
    base = base === null ? f.nativeUri : sharedStart(base, f.nativeUri)
  }
  const cut = base?.length ?? 0
  const rows: Row[] = (files as readonly NativeFile[]).map((f) => {
    const rel = filePath(f).slice(lead.length)
    const row: Row = [rel, f.nativeUri.slice(cut), f.size, f.lastModified, f.type]
    if (rel.slice(rel.lastIndexOf('/') + 1) !== f.name)
      row.push(f.name)
    return row
  })
  return JSON.stringify({ v: VERSION, label, at, base: base ?? '', files: rows } satisfies Packed)
}

/**
 * The files of a saved listing, each with its path recorded, as a scan would
 * hand them over. Null when the text is not a listing of this version made
 * under this very label (a folder added twice is numbered, and every path
 * starts with the label), or when any of it is not as expected.
 */
export function unpackListing(text: unknown, label: string): File[] | null {
  if (typeof text !== 'string')
    return null
  let p: Packed
  try {
    p = JSON.parse(text)
  }
  catch {
    return null
  }
  if (!p || p.v !== VERSION || p.label !== label || typeof p.base !== 'string' || !Array.isArray(p.files))
    return null
  const out: File[] = []
  for (const row of p.files) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0] || typeof row[1] !== 'string' || typeof row[2] !== 'number' || typeof row[3] !== 'number' || typeof row[4] !== 'string')
      return null
    const rel = row[0]
    const name = typeof row[5] === 'string' ? row[5] : rel.slice(rel.lastIndexOf('/') + 1)
    const f = new NativeFile({ uri: p.base + row[1], name, size: row[2], modified: row[3], mime: row[4] })
    rememberPath(f, `${label}/${rel}`)
    out.push(f)
  }
  return out
}

/** Keep a folder's listing. False when it is not one that can be kept. */
export async function saveSnapshot(treeUri: string, label: string, files: readonly File[]): Promise<boolean> {
  const text = packListing(label, files)
  if (text === null)
    return false
  await metaDb.set(SNAPSHOT_PREFIX + treeUri, text)
  return true
}

/** A folder's kept listing, or null when there is none that fits. */
export async function readSnapshot(treeUri: string, label: string): Promise<File[] | null> {
  return unpackListing(await metaDb.get<string>(SNAPSHOT_PREFIX + treeUri), label)
}

export async function dropSnapshot(treeUri: string): Promise<void> {
  try {
    await metaDb.del(SNAPSHOT_PREFIX + treeUri)
  }
  catch {}
}

/** Every kept listing goes (the setting was switched off). */
export async function dropAllSnapshots(): Promise<void> {
  try {
    for (const [key] of await metaDb.range(SNAPSHOT_PREFIX))
      await metaDb.del(key)
  }
  catch {}
}

/**
 * Whether each folder's last listing came back whole (android/folders.ts
 * scanTree says). One that did not (files lost on the way to the page, or
 * a folder that could not be read at all) is not kept as a snapshot.
 */
const scanClean = new Map<string, boolean>()

export function noteScanOutcome(treeUri: string, clean: boolean) {
  scanClean.set(treeUri, clean)
}

/** True unless the folder's last listing is known to have gone wrong. */
export function lastScanClean(treeUri: string): boolean {
  return scanClean.get(treeUri) !== false
}

/**
 * A folder read again, settled against what it had. Files that did not
 * change (same path, size and time) stay the very objects they were, as with
 * keepUnchanged. When nothing came, went or changed, the answer is `had`
 * itself: the caller sees by identity that there is nothing to do. Otherwise
 * what stayed keeps its old order and what is new follows it: a listing
 * comes back in whatever order the folders were walked, and the order
 * decides ties (two files of one name), so they should not swap for no
 * reason.
 */
export function settleListing<T extends { size: number, lastModified: number }>(had: T[], read: T[], pathOf: (f: T) => string): T[] {
  const kept = keepUnchanged(had, read, pathOf)
  const old = new Set(had)
  const stayed = new Set<T>()
  const fresh: T[] = []
  for (const f of kept) {
    if (old.has(f))
      stayed.add(f)
    else
      fresh.push(f)
  }
  if (!fresh.length && stayed.size === had.length)
    return had
  return [...had.filter(f => stayed.has(f)), ...fresh]
}
