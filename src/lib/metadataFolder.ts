/**
 * A `_metadata` folder inside each library folder: what playhound worked out
 * about its videos, kept beside them, so a scan does not have to open a video
 * file to know it again: on another computer sharing the folder, after a
 * reinstall, or once the browser's own cache let it go.
 *
 *   _metadata/index.json        every video's length and picture size, by
 *                               its path in the folder, with the size and
 *                               date of the file they were read from
 *   _metadata/thumbs/*.jpg      the card pictures (320×180)
 *   _metadata/previews/*.jpg    the scrub-preview sheets (160×90 frames)
 *
 * A record counts only while the video's size and date are what they were:
 * a file changed in place is read again. The index is read once per folder
 * (one small file, where the videos themselves would each be opened) and
 * written a few seconds after something new is learned, merged with what is
 * on disk then, so two computers writing to one folder keep each other's.
 *
 * Only written where the folder can be written to without asking (the
 * permission was given before): nothing here ever shows a prompt. Settings →
 * Library → "Keep previews and video info in the library" turns it off.
 */
import { useLocalStorage } from '@vueuse/core'
import { handlePathOf, METADATA_DIR } from './browserApi'
import { KEYS } from './persist'

export { METADATA_DIR }
const INDEX = 'index.json'
const FORMAT = 1
/** How long after the last change the index is written. */
const SAVE_DELAY_MS = 4000

/** Settings → Library: off until turned on, since it writes into the user's own folders. */
export const metadataFolderOn = useLocalStorage<boolean>(KEYS.libraryMetadataFolder.key, false)

export interface ThumbInfo {
  /** Its file, from the `_metadata` folder: "thumbs/clip~1a2b3c4d.jpg". */
  file: string
  /** Cut to one eye of a VR video, as the library's own cache marks it. */
  oneEye?: boolean
  topEye?: boolean
  /** A scripted video's picture: from the hottest part or near the start. */
  from?: 'hot' | 'early'
  /** Picked by hand: the second, or -1 for a picture from a file. */
  picked?: number
}

export interface PreviewInfo {
  file: string
  v: number
  cols: number
  rows: number
  frameW: number
  frameH: number
  interval: number
  count: number
}

export interface MetaRecord {
  /** The video file's size and date when this was read from it. */
  size: number
  mtime: number
  duration?: number
  width?: number
  height?: number
  thumb?: ThumbInfo
  preview?: PreviewInfo
}

export interface VideoSpecs {
  duration?: number
  width?: number
  height?: number
}

interface Root {
  label: string
  handle: FileSystemDirectoryHandle
  records: Map<string, MetaRecord>
  loading: Promise<void> | null
  /** Paths changed here since the index was last written: they win over what is on disk. */
  touched: Set<string>
  timer: ReturnType<typeof setTimeout> | null
  saving: Promise<void> | null
  writable: { ok: boolean, at: number } | null
}

type RootResolver = (label: string) => FileSystemDirectoryHandle | null

let resolveRoot: RootResolver | null = null
const roots = new Map<string, Root>()
/** Writes started and not finished: a flush waits for them. */
const pending = new Set<Promise<unknown>>()

function track(p: Promise<unknown>) {
  const kept: Promise<unknown> = p.catch(() => {}).finally(() => pending.delete(kept))
  pending.add(kept)
}

/** The library tells this module how to find a folder by its label (the first segment of a file's path). */
export function setMetadataRoots(fn: RootResolver | null) {
  resolveRoot = fn
}

/** Forget every folder's index (tests, a library replaced). */
export function resetMetadataFolders() {
  for (const r of roots.values()) {
    if (r.timer)
      clearTimeout(r.timer)
  }
  roots.clear()
}

/** Where a library file's record lives: its folder and its path in it. Null for a file not from a library folder. */
function place(file: File): { root: Root, rel: string } | null {
  if (!metadataFolderOn.value || !resolveRoot)
    return null
  const path = handlePathOf(file)
  const cut = path ? path.indexOf('/') : -1
  if (!path || cut <= 0)
    return null
  const label = path.slice(0, cut)
  const handle = resolveRoot(label)
  if (!handle)
    return null
  let root = roots.get(label)
  if (!root || root.handle !== handle) {
    if (root?.timer)
      clearTimeout(root.timer)
    root = { label, handle, records: new Map(), loading: null, touched: new Set(), timer: null, saving: null, writable: null }
    roots.set(label, root)
  }
  return { root, rel: path.slice(cut + 1) }
}

const fresh = (rec: MetaRecord | undefined, file: File): rec is MetaRecord => !!rec && rec.size === file.size && rec.mtime === file.lastModified

async function metaDir(root: Root, create: boolean): Promise<FileSystemDirectoryHandle | null> {
  try {
    return await root.handle.getDirectoryHandle(METADATA_DIR, { create })
  }
  catch {
    return null
  }
}

/** The index on disk; empty when there is none (or it is not one). Rejects when it can't be read just now. */
async function readIndex(root: Root): Promise<Map<string, MetaRecord>> {
  let text: string
  try {
    const dir = await root.handle.getDirectoryHandle(METADATA_DIR)
    text = await (await (await dir.getFileHandle(INDEX)).getFile()).text()
  }
  catch (e: any) {
    if (e?.name === 'NotFoundError')
      return new Map()
    throw e
  }
  try {
    const data = JSON.parse(text)
    const videos = data && typeof data === 'object' && data.videos && typeof data.videos === 'object' ? data.videos : {}
    const out = new Map<string, MetaRecord>()
    for (const [rel, rec] of Object.entries(videos as Record<string, MetaRecord>)) {
      if (rec && typeof rec.size === 'number' && typeof rec.mtime === 'number')
        out.set(rel, rec)
    }
    return out
  }
  catch {
    return new Map()
  }
}

function load(root: Root): Promise<void> {
  root.loading ??= readIndex(root).then((disk) => {
    // Anything learned while it was being read stays.
    for (const [rel, rec] of disk) {
      if (!root.touched.has(rel))
        root.records.set(rel, rec)
    }
  }).catch(() => {
    // A drive that hiccupped: read again the next time it's asked for.
    root.loading = null
  })
  return root.loading
}

async function canWrite(root: Root): Promise<boolean> {
  if (root.writable && Date.now() - root.writable.at < 60_000)
    return root.writable.ok
  const h = root.handle as any
  let ok = true
  if (typeof h.queryPermission === 'function') {
    try {
      ok = (await h.queryPermission({ mode: 'readwrite' })) === 'granted'
    }
    catch {
      ok = false
    }
  }
  root.writable = { ok, at: Date.now() }
  return ok
}

async function writeFile(dir: FileSystemDirectoryHandle, name: string, data: Blob | string) {
  const fh = await dir.getFileHandle(name, { create: true })
  const w = await (fh as any).createWritable()
  await w.write(data)
  await w.close()
}

async function readFile(dir: FileSystemDirectoryHandle, path: string): Promise<File | null> {
  try {
    const parts = path.split('/')
    let d = dir
    for (const p of parts.slice(0, -1))
      d = await d.getDirectoryHandle(p)
    return await (await d.getFileHandle(parts[parts.length - 1])).getFile()
  }
  catch {
    return null
  }
}

/** FNV-1a, as eight hex digits: short, stable names for the pictures. */
function hash(s: string): string {
  let h = 0x811C9DC5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** "sub/Clip (1).mp4" of that size and date → "Clip (1)~1a2b3c4d.jpg": readable, and new for a changed file. */
function pictureName(rel: string, file: File): string {
  const base = rel.slice(rel.lastIndexOf('/') + 1)
  const stem = (base.includes('.') ? base.slice(0, base.lastIndexOf('.')) : base).replace(/[\\/:*?"<>|]/g, '_').replace(/\p{Cc}/gu, '_').slice(0, 80)
  return `${stem}~${hash(`${rel}|${file.size}|${file.lastModified}`)}.jpg`
}

/** The record for a file as it is now: the one there when it still fits, else a new one. */
function recordOf(root: Root, rel: string, file: File): MetaRecord {
  const rec = root.records.get(rel)
  if (fresh(rec, file))
    return rec
  const made: MetaRecord = { size: file.size, mtime: file.lastModified }
  root.records.set(rel, made)
  return made
}

function schedule(root: Root, rel: string) {
  root.touched.add(rel)
  if (root.timer)
    clearTimeout(root.timer)
  root.timer = setTimeout(() => {
    root.timer = null
    void save(root)
  }, SAVE_DELAY_MS)
}

/** Write the index now: what is on disk, with what changed here laid over it. */
async function save(root: Root): Promise<void> {
  if (root.saving) {
    await root.saving
    if (root.touched.size && !root.timer)
      return save(root)
    return
  }
  if (!root.touched.size || !await canWrite(root))
    return
  root.saving = (async () => {
    const touched = [...root.touched]
    root.touched.clear()
    try {
      const disk = await readIndex(root)
      for (const rel of touched) {
        const rec = root.records.get(rel)
        if (rec)
          disk.set(rel, rec)
        else
          disk.delete(rel)
      }
      for (const [rel, rec] of disk) {
        if (!root.touched.has(rel))
          root.records.set(rel, rec)
      }
      const dir = await metaDir(root, true)
      if (!dir)
        throw new Error('no folder')
      const videos: Record<string, MetaRecord> = {}
      for (const [rel, rec] of [...disk].sort((a, b) => (a[0] < b[0] ? -1 : 1)))
        videos[rel] = rec
      await writeFile(dir, INDEX, JSON.stringify({ format: FORMAT, app: 'playhound', saved: new Date().toISOString(), videos }))
    }
    catch {
      // Not written this time: tried again with the next change.
      for (const rel of touched)
        root.touched.add(rel)
    }
  })()
  try {
    await root.saving
  }
  finally {
    root.saving = null
  }
}

/** Write every pending index now (before the app closes, and in tests). */
export async function flushMetadataFolders(): Promise<void> {
  while (pending.size)
    await Promise.all([...pending])
  await Promise.all([...roots.values()].map((r) => {
    if (r.timer) {
      clearTimeout(r.timer)
      r.timer = null
    }
    return save(r)
  }))
}

// ─── Specs ───────────────────────────────────────────────────────────────────

/** Its length and picture size from the folder's index, when it holds them for the file as it is. */
export async function specsFor(file: File): Promise<VideoSpecs | null> {
  const at = place(file)
  if (!at)
    return null
  await load(at.root)
  const rec = at.root.records.get(at.rel)
  if (!fresh(rec, file))
    return null
  const out: VideoSpecs = {}
  if (typeof rec.duration === 'number' && Number.isFinite(rec.duration))
    out.duration = rec.duration
  if (rec.width && rec.height) {
    out.width = rec.width
    out.height = rec.height
  }
  return Object.keys(out).length ? out : null
}

/** Its length or picture size, learned: kept in the index when it is new there. */
export function noteSpecs(file: File, specs: VideoSpecs) {
  const at = place(file)
  if (!at)
    return
  track(load(at.root).then(() => {
    const rec = recordOf(at.root, at.rel, file)
    let changed = false
    const duration = Math.round((specs.duration ?? 0) * 1000) / 1000
    if (Number.isFinite(duration) && duration > 0 && rec.duration !== duration) {
      rec.duration = duration
      changed = true
    }
    if (specs.width && specs.height && (rec.width !== specs.width || rec.height !== specs.height)) {
      rec.width = specs.width
      rec.height = specs.height
      changed = true
    }
    if (changed)
      schedule(at.root, at.rel)
  }))
}

// ─── Pictures ────────────────────────────────────────────────────────────────

function dataUrlToBlob(url: string): Blob {
  const comma = url.indexOf(',')
  const head = url.slice(0, comma)
  const mime = /data:([^;,]+)/.exec(head)?.[1] ?? 'image/jpeg'
  const bin = atob(url.slice(comma + 1))
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++)
    bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

async function putPicture(root: Root, folder: 'thumbs' | 'previews', name: string, data: Blob): Promise<boolean> {
  if (!await canWrite(root))
    return false
  try {
    const dir = await metaDir(root, true)
    const sub = await dir!.getDirectoryHandle(folder, { create: true })
    await writeFile(sub, name, data)
    return true
  }
  catch {
    return false
  }
}

async function dropPicture(root: Root, path: string | undefined) {
  if (!path)
    return
  try {
    const dir = await metaDir(root, false)
    const [folder, name] = path.split('/')
    const sub = await dir?.getDirectoryHandle(folder)
    await sub?.removeEntry(name)
  }
  catch {}
}

/** A card picture was made or picked: kept in the folder too. */
export function saveThumb(file: File, dataUrl: string, info: Omit<ThumbInfo, 'file'> = {}) {
  const at = place(file)
  if (!at || !dataUrl.startsWith('data:'))
    return
  track(load(at.root).then(async () => {
    const name = pictureName(at.rel, file)
    if (!await putPicture(at.root, 'thumbs', name, dataUrlToBlob(dataUrl)))
      return
    const rec = recordOf(at.root, at.rel, file)
    const old = rec.thumb?.file
    rec.thumb = { file: `thumbs/${name}`, ...info }
    if (old && old !== rec.thumb.file)
      void dropPicture(at.root, old)
    schedule(at.root, at.rel)
  }))
}

/** Whether the folder holds a card picture, or a preview sheet, for the file as it is now. */
export async function keptFor(file: File, what: 'thumb' | 'preview'): Promise<boolean> {
  const at = place(file)
  if (!at)
    return true
  await load(at.root)
  const rec = at.root.records.get(at.rel)
  return fresh(rec, file) && !!rec[what]?.file
}

/** The folder's card picture for a file as it is now, as a data URL, with how it was taken. */
export async function readThumb(file: File): Promise<{ dataUrl: string, info: ThumbInfo } | null> {
  const at = place(file)
  if (!at)
    return null
  await load(at.root)
  const rec = at.root.records.get(at.rel)
  if (!fresh(rec, file) || !rec.thumb?.file)
    return null
  const dir = await metaDir(at.root, false)
  const pic = dir && await readFile(dir, rec.thumb.file)
  if (!pic || !pic.size)
    return null
  try {
    // Typed here: a folder may not say what a file is (Android's, for one).
    return { dataUrl: await blobToDataUrl(pic.slice(0, pic.size, 'image/jpeg')), info: rec.thumb }
  }
  catch {
    return null
  }
}

/** A scrub-preview sheet was built: kept in the folder too. */
export function savePreview(file: File, blob: Blob, geometry: Omit<PreviewInfo, 'file'>) {
  const at = place(file)
  if (!at)
    return
  track(load(at.root).then(async () => {
    const name = pictureName(at.rel, file)
    if (!await putPicture(at.root, 'previews', name, blob))
      return
    const rec = recordOf(at.root, at.rel, file)
    const old = rec.preview?.file
    rec.preview = { file: `previews/${name}`, ...geometry }
    if (old && old !== rec.preview.file)
      void dropPicture(at.root, old)
    schedule(at.root, at.rel)
  }))
}

/** The folder's scrub-preview sheet for a file as it is now, with its layout. */
export async function readPreview(file: File): Promise<{ blob: Blob, info: PreviewInfo } | null> {
  const at = place(file)
  if (!at)
    return null
  await load(at.root)
  const rec = at.root.records.get(at.rel)
  if (!fresh(rec, file) || !rec.preview?.file)
    return null
  const dir = await metaDir(at.root, false)
  const pic = dir && await readFile(dir, rec.preview.file)
  if (!pic || !pic.size)
    return null
  try {
    // A copy in memory: a File read through a handle cannot be read once the file on disk changes.
    return { blob: new Blob([await pic.arrayBuffer()], { type: 'image/jpeg' }), info: rec.preview }
  }
  catch {
    return null
  }
}

// ─── Renames and deletes ─────────────────────────────────────────────────────

/** A video was renamed or moved within its folder: its record follows (it stays good while size and date do). */
export function moveMetadata(from: File, to: File) {
  const a = place(from)
  const b = place(to)
  if (!a || !b || a.root !== b.root || a.rel === b.rel)
    return
  track(load(a.root).then(() => {
    const rec = a.root.records.get(a.rel)
    if (!rec)
      return
    a.root.records.delete(a.rel)
    // A copy in place of a move gave it a new date: its length still holds; its pictures are made again.
    const kept: MetaRecord = rec.size === to.size && rec.mtime === to.lastModified ? rec : { size: to.size, mtime: to.lastModified, duration: rec.duration, width: rec.width, height: rec.height }
    a.root.records.set(b.rel, kept)
    schedule(a.root, a.rel)
    schedule(a.root, b.rel)
  }))
}

/** A video was deleted: its record and pictures go too. */
export function forgetMetadata(file: File) {
  const at = place(file)
  if (!at)
    return
  track(load(at.root).then(() => {
    const rec = at.root.records.get(at.rel)
    if (!rec)
      return
    at.root.records.delete(at.rel)
    void dropPicture(at.root, rec.thumb?.file)
    void dropPicture(at.root, rec.preview?.file)
    schedule(at.root, at.rel)
  }))
}
