/**
 * How long the library took to come up, load by load, for the Android app's
 * "Copy report" (Settings → Android app) and one console line each.
 *
 * A slow start has several possible causes (the folder listing itself, the
 * bridge, building the list, the caches), and a user cannot see the console:
 * this is what they can copy and send. Counts and milliseconds only, never a
 * file or folder name.
 *
 * Kept in memory, the last few loads of this run. Plain data and no plugin
 * imports, so the library store uses it on every platform.
 */

/** One native folder listing (android/folders.ts scanTree). */
export interface ScanNote {
  /** Files the native side says it found. */
  files: number
  /** Files that reached the page. */
  got: number
  failedDirs: number
  /** The walk itself, as the native side timed it. */
  nativeMs: number
  /** The whole call as the page saw it. */
  wallMs: number
  /** Until the first batch of files arrived; -1 when none did. */
  firstBatchMs: number
  /** Where the folder lives, as far as its address says (storageKind). */
  storage: string
}

export type LoadKind = 'start' | 'snapshot' | 'refresh' | 'rescan'

export interface LoadNote {
  /** When it began (ms since the epoch). */
  at: number
  kind: LoadKind
  folders: number
  /** Files in the folders, and how many of them the library lists. */
  files: number
  listed: number
  /** Reading the folders (or the saved listing), start to end. */
  readMs: number
  scans: ScanNote[]
  /** Building the list, up to the moment it shows; the part of it spent reading the caches. */
  buildMs: number
  cacheMs: number
  /** The whole load. */
  totalMs: number
  /** ms from the page's start to the list showing; -1 when this load showed nothing new. */
  shownAt: number
  /** The saved listing at start: used, or why not. */
  snapshot?: 'shown' | 'none' | 'off' | 'differs' | 'no grant' | 'failed'
  /** A refresh behind the saved listing: files that came and went, or nothing changed. */
  added?: number
  removed?: number
  same?: boolean
  /** Scripts never seen before, read to find merged ones, and how long that took (after the list showed). */
  sniffed?: number
  sniffMs?: number
  /** Saved info and lengths (lib/thumbs hydrateLibrary). */
  metaMs?: number
  lengthsKnown?: number
  lengthsMissing?: number
}

const MAX_NOTES = 8
const notes: LoadNote[] = []
let scans: ScanNote[] = []

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/** A stopwatch: ms since it was made, whole. */
export function stopwatch(): () => number {
  const t0 = now()
  return () => Math.round(now() - t0)
}

/** ms since the page started. */
export const sinceStart = () => Math.round(now())

/**
 * Where a picked folder lives, from its content:// address: the provider
 * (an app id) and, for the phone's own storage provider, whether it is the
 * built-in storage or a card or drive. Nothing of the folder's path.
 */
export function storageKind(treeUri: string): string {
  const m = /^content:\/\/([^/]+)\/tree\/([^/]*)/.exec(treeUri)
  if (!m)
    return 'unknown'
  if (m[1] !== 'com.android.externalstorage.documents')
    return m[1]
  let volume = ''
  try {
    volume = decodeURIComponent(m[2]).split(':')[0]
  }
  catch {}
  return `${m[1]} (${volume === 'primary' ? 'built-in storage' : 'card or drive'})`
}

/** A native listing finished; the load it belongs to collects it with takeScans. */
export function noteScan(scan: ScanNote) {
  scans.push(scan)
  if (scans.length > 32)
    scans = scans.slice(-32)
}

export function takeScans(): ScanNote[] {
  const out = scans
  scans = []
  return out
}

/** Start the record of a load. Fill it in as things are known; it is kept from here on. */
export function beginLoad(kind: LoadKind): LoadNote {
  takeScans()
  const note: LoadNote = { at: Date.now(), kind, folders: 0, files: 0, listed: 0, readMs: 0, scans: [], buildMs: 0, cacheMs: 0, totalMs: 0, shownAt: -1 }
  notes.push(note)
  if (notes.length > MAX_NOTES)
    notes.splice(0, notes.length - MAX_NOTES)
  return note
}

/** The load is done (what comes after, the script check and saved info, is added to it later). */
export function endLoad(note: LoadNote, totalMs: number) {
  note.totalMs = totalMs
  note.scans = [...note.scans, ...takeScans()]
  // eslint-disable-next-line no-console -- one line a load, on purpose: it is what chrome://inspect shows
  console.info(`[library] ${formatLoad(note).replace(/\n\s*/g, ' · ')}`)
}

/** Saved info and lengths were filled in for the newest load that has none yet. */
export function noteHydrate(metaMs: number, lengthsKnown: number, lengthsMissing: number) {
  const note = notes.at(-1)
  if (!note || note.metaMs !== undefined)
    return
  note.metaMs = metaMs
  note.lengthsKnown = lengthsKnown
  note.lengthsMissing = lengthsMissing
}

export function loadNotes(): readonly LoadNote[] {
  return notes
}

/** For tests. */
export function clearLoadNotes() {
  notes.length = 0
  scans = []
}

const n = (v: number) => Math.round(v).toLocaleString('en-US')

function formatScan(s: ScanNote, i: number): string {
  const parts = [
    `folder ${i + 1}: ${n(s.files)} files`,
    `listing ${n(s.nativeMs)} ms`,
    `to the page ${n(Math.max(0, s.wallMs - s.nativeMs))} ms`,
    s.firstBatchMs >= 0 ? `first files after ${n(s.firstBatchMs)} ms` : '',
    s.got !== s.files ? `only ${n(s.got)} arrived` : '',
    s.failedDirs ? `${n(s.failedDirs)} unreadable folder${s.failedDirs === 1 ? '' : 's'}` : '',
    s.storage,
  ]
  return parts.filter(Boolean).join(', ')
}

const KIND_LABEL: Record<LoadKind, string> = {
  start: 'start, folders read',
  snapshot: 'start, from the saved listing',
  refresh: 'refresh behind the saved listing',
  rescan: 'rescan',
}

/** One load as a few lines of text. */
export function formatLoad(note: LoadNote): string {
  const head = [
    `${new Date(note.at).toISOString()} ${KIND_LABEL[note.kind]}`,
    `${n(note.totalMs)} ms`,
    note.shownAt >= 0 ? `list shown ${n(note.shownAt)} ms after the app started` : '',
    `${n(note.folders)} folder${note.folders === 1 ? '' : 's'}, ${n(note.files)} files, ${n(note.listed)} listed`,
    note.snapshot && note.kind === 'start' ? `saved listing: ${note.snapshot}` : '',
    note.same ? 'nothing changed' : '',
    note.same === false ? `${n(note.added ?? 0)} new or changed, ${n(note.removed ?? 0)} gone` : '',
  ]
  const lines = [head.filter(Boolean).join(' · ')]
  const work = [
    `reading ${n(note.readMs)} ms`,
    `building the list ${n(note.buildMs)} ms (caches ${n(note.cacheMs)} ms)`,
    note.sniffed !== undefined ? `${n(note.sniffed)} new script${note.sniffed === 1 ? '' : 's'} checked in ${n(note.sniffMs ?? 0)} ms` : '',
    note.metaMs !== undefined ? `saved info ${n(note.metaMs)} ms` : '',
    note.lengthsKnown !== undefined ? `lengths: ${n(note.lengthsKnown)} known, ${n(note.lengthsMissing ?? 0)} to read` : '',
  ]
  lines.push(`  ${work.filter(Boolean).join(' · ')}`)
  note.scans.forEach((s, i) => lines.push(`  ${formatScan(s, i)}`))
  return lines.join('\n')
}

/** Every kept load, oldest first, for the report. */
export function formatLoads(): string {
  return notes.length ? notes.map(formatLoad).join('\n') : '(none this run)'
}
