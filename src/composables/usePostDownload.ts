import type { PostScript } from '~/lib/postScripts'
import type { StreamSource } from '~/lib/streamHosts'
import { reactive } from 'vue'
import { downloadedMarks, recordDownload } from '~/composables/useDownloaded'
import { pickDirectory } from '~/lib/browserApi'
import { metaCredits } from '~/lib/chapterIndex'
import { handleDb, videoMetaDb } from '~/lib/idb'
import { pause } from '~/lib/pause'
import { isAndroidApp } from '~/lib/platform'
import { baseNameFor, creatorToSave, downloadNames, subtitleSaveNames, videoExtFor, withCopyNumber } from '~/lib/postDownload'
import { editTagList, postTags } from '~/lib/tags'
import { useLibraryStore } from '~/stores/libraryStore'

/**
 * Save a video from a post, and its scripts, under one name.
 *
 * Into the library folder when there is one, so the pair shows up there with
 * its scripts matched; otherwise into a folder picked once and remembered.
 * A stream in pieces (HLS) is first packaged into one MP4 by the proxy.
 * The video streams through the local proxy straight to disk, so a 4K file
 * never sits in memory; cancelling or failing removes what was written.
 *
 * Every job stays listed in `downloads` (the Downloads list, see
 * DownloadsModal.vue) until it is cleared: running, failed with the reason
 * and a retry, or finished. A cancelled one goes at once: it was stopped on
 * purpose. The list is for this session; the posts downloaded are kept for
 * good by useDownloaded.
 */

export interface DownloadJob {
  /** The key it is listed under (one per video link). */
  key: string
  title: string
  /** The post it came from: a video's own name often says little. */
  topicTitle?: string
  folder: string
  phase: 'scripts' | 'video' | 'done' | 'error'
  /** In the video phase: the proxy is still putting an HLS stream together. */
  packaging?: boolean
  received: number
  total: number | null
  error?: string
  /** When it started, and when it ended (finished or failed). */
  startedAt: number
  endedAt?: number
  /** The video's file name once it is saved. */
  saved?: string
  cancel: () => void
}

// No comma on the export line: unplugin-auto-import's scanner splits there and
// took `DownloadJob` for a second exported value.
type Jobs = Map<string, DownloadJob>
/** Running, failed and finished downloads, by the key the caller gives (one per video link). */
export const downloads = reactive<Jobs>(new Map())

/** What started each listed job, to start it again from the list. Not reactive: it holds the caller's functions. */
const requests = new Map<string, DownloadRequest>()

const DOWNLOADS_KEY = 'downloadsDir'

async function writable(handle: any): Promise<boolean> {
  try {
    let perm = await handle.queryPermission({ mode: 'readwrite' })
    if (perm !== 'granted')
      perm = await handle.requestPermission({ mode: 'readwrite' })
    return perm === 'granted'
  }
  catch {
    return false
  }
}

/** Where to save: the library folder, else the remembered one, else ask. Call from a click. */
async function targetFolder(): Promise<{ dir: FileSystemDirectoryHandle, library: boolean }> {
  const lib = await useLibraryStore().writableFolder()
  if (lib)
    return { dir: lib, library: true }
  let saved = await handleDb.get(DOWNLOADS_KEY).catch(() => undefined) as FileSystemDirectoryHandle | undefined
  if (saved && isAndroidApp)
    saved = (await import('~/lib/android/folders')).reviveTree(saved) as unknown as FileSystemDirectoryHandle
  if (saved && await writable(saved))
    return { dir: saved, library: false }
  if (isAndroidApp) {
    // Android's folder picker, which asks for writing as well.
    const dir = await pickDirectory()
    if (!dir)
      throw new DOMException('Cancelled', 'AbortError')
    if (!await writable(dir))
      throw new Error('Android gave playhound read-only access to that folder. Pick another one.')
    await handleDb.set(DOWNLOADS_KEY, dir).catch(() => {})
    return { dir, library: false }
  }
  const pick = (window as any).showDirectoryPicker
  if (!pick)
    throw new Error('Saving to a folder needs the desktop app, Chrome or Edge')
  const dir: FileSystemDirectoryHandle = await pick({ id: 'playhound-downloads', mode: 'readwrite' })
  await handleDb.set(DOWNLOADS_KEY, dir).catch(() => {})
  return { dir, library: false }
}

async function exists(dir: FileSystemDirectoryHandle, name: string) {
  try {
    await dir.getFileHandle(name)
    return true
  }
  catch {
    return false
  }
}

async function writeFile(dir: FileSystemDirectoryHandle, name: string, data: Blob) {
  const handle = await dir.getFileHandle(name, { create: true })
  const w = await (handle as any).createWritable()
  await w.write(data)
  await w.close()
}

export interface DownloadRequest {
  key: string
  /** The video's title: the name everything is saved under. */
  title: string
  source: StreamSource
  scripts: PostScript[]
  /** Fetch the post's scripts, in the order of `scripts`. */
  fetchScripts: () => Promise<File[]>
  /** The post's tags, given to the saved video (device and length tags are left out). */
  tags?: readonly unknown[]
  /** The post's address, kept as the video's source link. */
  url?: string
  /** Who posted it: the video's creator, unless its saved info or its scripts name one. */
  creator?: string
  /** The forum topic this is from: a finished download marks it downloaded (kept after the job is gone). */
  topicId?: number
  /** The forum topic's title and cover, kept on its downloaded mark so the Downloaded list can show it. */
  topicTitle?: string
  topicImage?: string
  /** The post's subtitle files for this video, saved beside it; fetching them failing costs them, not the download. */
  subtitles?: { filenames: string[], fetch: () => Promise<File[]> }
  /** Told when it has finished or failed (not when cancelled), a retry from the Downloads list included. */
  onEnd?: (job: DownloadJob) => void
}

/** What the scripts' own metadata names: their tags and their creators, in either spelling. */
async function scriptCredits(files: File[]): Promise<{ tags: string[], creators: string[] }> {
  const out = { tags: [] as string[], creators: [] as string[] }
  for (const f of files) {
    try {
      const credits = metaCredits(JSON.parse(await f.text())?.metadata)
      out.tags.push(...credits.tags)
      if (credits.creator)
        out.creators.push(credits.creator)
    }
    catch {}
  }
  return out
}

/**
 * Give the saved video the post's tags, link and poster, in the saved info
 * the library reads on every scan (keyed by file name, like the tags added
 * by hand). The scripts' own metadata tags go in too: once a video has saved
 * tags, they are the list shown, and the scripts' would otherwise vanish.
 * The poster becomes its creator only when nothing names one yet.
 */
async function tagSaved(videoName: string, req: DownloadRequest, files: File[]) {
  const credits = await scriptCredits(files)
  const add = postTags([...(req.tags ?? []), ...credits.tags])
  if (!add.length && !req.url && !req.creator)
    return
  const stored = await videoMetaDb.get(videoName).catch(() => undefined)
  const creator = creatorToSave(req.creator, stored?.creator, credits.creators)
  await videoMetaDb.set(videoName, {
    ...stored,
    tags: editTagList(stored?.tags, add),
    ...(req.url && !stored?.url ? { url: req.url } : {}),
    ...(creator ? { creator } : {}),
  })
}

const stemOf = (name: string) => name.replace(/\.[^.]+$/, '')

/**
 * Write a post's subtitles beside `videoName` in `dir`, never over a file
 * that is there already. Returns the names written; a failed fetch writes
 * none.
 */
async function writeSubtitles(dir: FileSystemDirectoryHandle, videoName: string, filenames: string[], fetchFiles: () => Promise<File[]>): Promise<string[]> {
  let files: File[]
  try {
    files = await fetchFiles()
  }
  catch {
    return []
  }
  const out: string[] = []
  for (const [i, s] of subtitleSaveNames(stemOf(videoName), filenames).entries()) {
    if (!files[i] || await exists(dir, s.saveAs))
      continue
    await writeFile(dir, s.saveAs, files[i])
    out.push(s.saveAs)
  }
  return out
}

/**
 * A downloaded post's subtitles, afterwards: saved beside the video it saved
 * (`videoName`), found in the library folder or the downloads folder. Asks
 * for nothing: a video in neither throws, saying so. Resolves to the names
 * written (none when they were all there already).
 */
export async function saveSubtitlesBeside(topicId: number, videoName: string, filenames: string[], fetchFiles: () => Promise<File[]>): Promise<string[]> {
  const places: FileSystemDirectoryHandle[] = []
  const lib = await useLibraryStore().writableFolder()
  if (lib)
    places.push(lib)
  let saved = await handleDb.get(DOWNLOADS_KEY).catch(() => undefined) as FileSystemDirectoryHandle | undefined
  if (saved && isAndroidApp)
    saved = (await import('~/lib/android/folders')).reviveTree(saved) as unknown as FileSystemDirectoryHandle
  if (saved && await writable(saved))
    places.push(saved)
  let dir: FileSystemDirectoryHandle | null = null
  for (const d of places) {
    if (await exists(d, videoName)) {
      dir = d
      break
    }
  }
  if (!dir)
    throw new Error(`${videoName} isn't in your library folder or your downloads folder any more`)
  const files = await fetchFiles()
  const written = await writeSubtitles(dir, videoName, filenames, async () => files)
  if (written.length) {
    // Keep the post's mark (and when it was downloaded) up to date.
    recordDownload(topicId, { phase: 'done' }, written, downloadedMarks.value[String(topicId)]?.at)
    if (dir === lib)
      void useLibraryStore().rescan()
  }
  return written
}

/**
 * Have the proxy package an HLS source, saying how far it got, and give the
 * finished file's address. Stopping or failing tells the proxy to clear up.
 */
async function packaged(save: string, signal: AbortSignal, onBytes: (bytes: number) => void): Promise<string> {
  try {
    for (;;) {
      const res = await fetch(save, { signal })
      const status = res.ok ? await res.json() : { state: 'error', error: `The proxy answered ${res.status}` }
      if (status.state === 'error')
        throw new Error(status.error ?? 'The stream could not be saved')
      if (status.state === 'ready')
        return `${save}/file`
      onBytes(status.bytes)
      await pause(1000, signal)
      if (signal.aborted)
        throw new DOMException('Cancelled', 'AbortError')
    }
  }
  catch (e) {
    void fetch(save, { method: 'DELETE' }).catch(() => {})
    throw e
  }
}

/** Start a download. Resolves when it is done, failed or cancelled; never throws. */
export async function downloadPost(req: DownloadRequest): Promise<DownloadJob> {
  const abort = new AbortController()
  const job = reactive<DownloadJob>({
    key: req.key,
    title: req.title,
    topicTitle: req.topicTitle,
    folder: '',
    phase: 'scripts',
    received: 0,
    total: req.source.size ?? null,
    startedAt: Date.now(),
    cancel: () => abort.abort(),
  }) as DownloadJob
  downloads.set(req.key, job)
  requests.set(req.key, req)

  const written: string[] = []
  let dir: FileSystemDirectoryHandle | null = null
  try {
    // First, while the click still counts as one: the folder and its permission.
    const target = await targetFolder()
    dir = target.dir
    job.folder = dir.name

    const files = req.scripts.length ? await req.fetchScripts() : []
    if (abort.signal.aborted)
      throw new DOMException('Cancelled', 'AbortError')

    job.phase = 'video'
    const save = req.source.kind === 'hls' ? req.source.save : undefined
    let from = req.source.url
    if (save) {
      job.packaging = true
      from = await packaged(save, abort.signal, bytes => job.received = bytes)
      job.packaging = false
      job.received = 0
    }
    const res = await fetch(from, { signal: abort.signal })
    if (!res.ok || !res.body)
      throw new Error(`The video answered HTTP ${res.status}`)
    const length = Number(res.headers.get('content-length'))
    if (length > 0)
      job.total = length

    const base = baseNameFor(req.title)
    const first = downloadNames(base, videoExtFor(save ? '' : req.title, res.headers.get('content-type')), req.scripts)
    let names = first
    for (let n = 2; await exists(dir, names.video) || (await Promise.all(names.scripts.map(s => exists(dir!, s.saveAs)))).some(Boolean); n++)
      names = withCopyNumber(first, base, n)

    for (const [i, s] of names.scripts.entries()) {
      await writeFile(dir, s.saveAs, files[i])
      written.push(s.saveAs)
    }
    if (req.subtitles?.filenames.length)
      written.push(...await writeSubtitles(dir, names.video, req.subtitles.filenames, req.subtitles.fetch))

    const handle = await dir.getFileHandle(names.video, { create: true })
    written.push(names.video)
    const out = await (handle as any).createWritable()
    // Count bytes as they pass, but only tell Vue a few times a second.
    let received = 0
    let shownAt = 0
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctl) {
        received += chunk.byteLength
        const now = performance.now()
        if (now - shownAt > 250) {
          shownAt = now
          job.received = received
        }
        ctl.enqueue(chunk)
      },
    })
    await res.body.pipeThrough(counter).pipeTo(out, { signal: abort.signal })
    job.received = received
    job.total = received
    job.saved = names.video
    job.endedAt = Date.now()
    job.phase = 'done'
    recordDownload(req.topicId, job, written, undefined, { title: req.topicTitle, image: req.topicImage })
    // A failure here costs the tags, not the download.
    await tagSaved(names.video, req, files).catch(() => {})
    if (target.library)
      void useLibraryStore().rescan()
  }
  catch (e: any) {
    job.phase = 'error'
    // Over, if it was still going: the row shows the error, not the packaging.
    job.packaging = false
    job.endedAt = Date.now()
    job.error = e?.name === 'AbortError' ? 'Cancelled' : (e?.message ?? 'The download failed')
    // Leave nothing half-written behind.
    for (const name of written)
      await dir?.removeEntry(name).catch(() => {})
  }
  if (job.error === 'Cancelled') {
    // Stopped on purpose: off the list (unless it was started again meanwhile).
    if (downloads.get(req.key) === job) {
      downloads.delete(req.key)
      requests.delete(req.key)
    }
  }
  else {
    req.onEnd?.(job)
  }
  return job
}

/**
 * Start a listed download again, as it was first asked for: one that
 * failed, or one that finished, to save it once more. Null when it is still
 * running or no longer listed. Call from a click: it may have to ask for a
 * folder, as the first time.
 */
export function retryDownload(key: string): Promise<DownloadJob> | null {
  const req = requests.get(key)
  const job = downloads.get(key)
  if (!req || !job || job.phase === 'scripts' || job.phase === 'video')
    return null
  return downloadPost(req)
}

/** Take a failed or finished download off the list. A running one stays: cancel it instead. */
export function dismissDownload(key: string) {
  const job = downloads.get(key)
  if (!job || job.phase === 'scripts' || job.phase === 'video')
    return
  downloads.delete(key)
  requests.delete(key)
}

/** Take every finished download off the list; running and failed ones stay. */
export function clearFinishedDownloads() {
  for (const [key, job] of [...downloads]) {
    if (job.phase === 'done')
      dismissDownload(key)
  }
}
