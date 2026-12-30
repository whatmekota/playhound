import type { HaveFile } from '~/lib/alreadyHave'
import type { JobPhase } from '~/lib/downloadJobs'
import type { RouteInfo, RouteMode } from '~/lib/downloadRoutes'
import type { PostScript } from '~/lib/postScripts'
import type { DownloadHead, PieceInfo, RoutePlanner, ThreadInfo } from '~/lib/segmentedDownload'
import type { StreamSource } from '~/lib/streamHosts'
import { reactive, ref, watch } from 'vue'
import { downloadedMarks, recordDownload } from '~/composables/useDownloaded'
import { downloadPrefs, setDownloadPrefs } from '~/composables/useDownloadPrefs'
import { findHave, haveKey, isVideoName, sameNameOther, sizeFromHead } from '~/lib/alreadyHave'
import { pickDirectory } from '~/lib/browserApi'
import { metaCredits } from '~/lib/chapterIndex'
import { isActive, isRunning } from '~/lib/downloadJobs'
import { plannerFor } from '~/lib/downloadRoutes'
import { handleDb, videoMetaDb } from '~/lib/idb'
import { pause } from '~/lib/pause'
import { KEYS } from '~/lib/persist'
import { isAndroidApp } from '~/lib/platform'
import { baseNameFor, creatorToSave, downloadNames, subtitleSaveNames, videoExtFor, withCopyNumber } from '~/lib/postDownload'
import { DiskWriteError, DownloadChangedError, HttpStatusError, RateLimiter, SegmentedDownload, Slots } from '~/lib/segmentedDownload'
import { editTagList, postTags } from '~/lib/tags'
import { useLibraryStore } from '~/stores/libraryStore'

/**
 * Save a video from a post, and its scripts, under one name.
 *
 * Into the library folder when there is one, so the pair shows up there with
 * its scripts matched; otherwise into a folder picked once and remembered.
 * A stream in pieces (HLS) is first packaged into one MP4 by the proxy.
 *
 * The video comes over several connections at once (segmentedDownload.ts),
 * through the local proxy straight to disk, so a 4K file never sits in
 * memory. It is written as "<name>.part" and renamed once it is all there,
 * so the library never lists half a video. Downloads take turns, as many at
 * a time as Downloads → At the same time says, and all together keep to the
 * speed limit there.
 *
 * A download that fails part-way keeps what came (the part file and the
 * scripts) and can be resumed from there; so can one paused on purpose.
 * That works as long as playhound stays open: the open file is what is kept.
 * Cancelling, discarding, or a failure there is nothing to resume from
 * removes what was written.
 *
 * In the desktop app, a video bound for the library folder is downloaded by
 * the backend instead (server/downloads.mjs, `/downloads` on the proxy):
 * straight to disk from Node, never through the page, so it keeps going
 * while the page is closed or reloaded, and a download that was running when
 * playhound closed goes on at the next start. The page writes the scripts,
 * hands the video over, and follows it (`mirror`). Elsewhere (the Android
 * app, a folder whose place on disk isn't known, an older proxy) the page
 * downloads it itself as above.
 *
 * Every job stays listed in `downloads` (the Downloads page, see
 * DownloadsView.vue) until it is cleared: running, waiting its turn, paused,
 * failed with the reason, or finished. A cancelled one goes at once: it was
 * stopped on purpose. The list is for this session; the posts downloaded are
 * kept for good by useDownloaded.
 */

export interface DownloadJob {
  /** The key it is listed under (one per video link). */
  key: string
  title: string
  /** The post it came from: a video's own name often says little. */
  topicTitle?: string
  /** That post's address, to go back to it. */
  postUrl?: string
  folder: string
  phase: JobPhase
  /** In the video phase: the proxy is still putting an HLS stream together. */
  packaging?: boolean
  /** Come in so far, held in memory included. */
  received: number
  total: number | null
  /** On disk, in order from the start: where Resume goes on from. */
  written: number
  /** Bytes already on disk when this run began (a resume), drawn as done on the map. */
  resumedFrom: number
  /** Bytes a second, while it runs. */
  speed: number
  /** Its connections, while it runs (the last ones seen, after). */
  threads: ThreadInfo[]
  /** The file's pieces and how far each is, for the map on the Downloads page. */
  pieces: PieceInfo[]
  /** The host answers for parts of the file: more than one connection, and resuming without starting over. */
  ranges: boolean
  /** Which route its connections take, in words, when one is picked (Downloads → Route). */
  route: string | null
  /** The route all its connections are on now (null: spread over several, or the proxy's own choice). Backend only. */
  routeId?: string | null
  /** Its own route, set on its card; null: as Downloads → Route says. Backend only. */
  routePick?: RouteMode | null
  /** Waiting its turn: its place in the queue, 1 first. */
  queuePosition?: number
  /** Waiting for its host's free transfer quota to reset (MEGA's, used up on every route): when it goes on, and whose. Backend only. */
  waitUntil?: number
  waitFor?: string
  /** A failed one kept what came, and Resume goes on from there. (A paused one always can.) */
  resumable: boolean
  error?: string
  /** When it started, and when it ended (finished or failed). */
  startedAt: number
  endedAt?: number
  /** Time spent downloading the video, pauses left out: for the average speed of a finished one. */
  activeMs: number
  /** The video's file name once it is saved. */
  saved?: string
  /**
   * The video was there already (lib/alreadyHave): where, matched by name and
   * size or by name alone (the host gave no size), and the scripts written
   * beside it. Nothing was downloaded; "Download anyway" fetches it again.
   */
  had?: { where: string, by: 'size' | 'name', scripts: number }
  /** Downloaded by the backend: it keeps going with the page closed. */
  background?: boolean
  /** Something worth knowing the backend said ("The part file was gone: started over"). */
  note?: string
  /** The backend's run: connections opened, and the pieces they carried (each thread keeps one connection). */
  connections?: number
  requests?: number
  /** The backend is checking the finished file before giving it its name: how far, and at what. */
  verifying?: boolean
  verifyProgress?: number
  verifyStep?: string | null
  /** What the check found, once it passed ("complete, 18 spots match the source, SHA-256 matches"). */
  verified?: { coverage: boolean, spots: number, hash: string | null, hashFrom: string | null, container: string | null, notes: string[], text: string } | null
  /** False when it can't be started again from here: download it from the post. */
  retryable?: boolean
  /**
   * A slow step with no bytes to count: the browser putting what came into the
   * file (`saving`, at the end; `pausing`), opening a part file again keeping
   * its data (`reopening`), or the backend copying the file to its name
   * (`copying`, with how far).
   */
  finishing?: { step: 'saving' | 'pausing' | 'reopening' | 'copying', since: number, progress?: number } | null
  cancel: () => void
  pause: () => void
}

// No comma on the export line: unplugin-auto-import's scanner splits there and
// took `DownloadJob` for a second exported value.
type Jobs = Map<string, DownloadJob>
/** Running, waiting, paused, failed and finished downloads, by the key the caller gives (one per video link). */
export const downloads = reactive<Jobs>(new Map())

/** What started each listed job, to start it again from the list. Not reactive: it holds the caller's functions. */
const requests = new Map<string, DownloadRequest>()

/**
 * What a job holds between runs, so a resume goes on where it stopped: the
 * folder, the names, the open part file, how much of it is written. Not
 * reactive.
 */
interface JobContext {
  req: DownloadRequest
  source: StreamSource
  abort: AbortController
  /** Why it is being stopped, when on purpose. */
  stop: 'cancel' | 'pause' | null
  dir: FileSystemDirectoryHandle | null
  library: boolean
  /** The scripts, once fetched. */
  files: File[] | null
  names: { video: string, scripts: { saveAs: string }[] } | null
  /** The video's name while it downloads: "<name>.part". */
  part: string | null
  writer: WritableStreamDefaultWriter<Uint8Array> | null
  /** Every file written for it, to remove if it is cancelled or discarded. */
  written: string[]
  head: DownloadHead | null
  /** Bytes of the video on disk, in order. */
  offset: number
  /** Counts the runs (a resume is another), so a run that was overtaken says nothing at its end. */
  runs: number
  /** Handed to the backend: the folder's place on disk, and the backend's id once it has it. */
  backend: { dir: string, id: string | null } | null
  /** Listed again after playhound restarted, or imported: its folder from IndexedDB or the library, its scripts maybe from the post. */
  restored?: boolean
  /** Its address came from a proxy that is gone (a restart): the link is asked again before it goes on. */
  staleSource?: boolean
  /** The video's first byte as asked once (probeHead): its type and size. */
  probed?: { type: string | null, size: number | null }
}
const contexts = new Map<string, JobContext>()

const abortError = () => new DOMException('Cancelled', 'AbortError')

// ─── Shared by every download ────────────────────────────────────────────────

/** The speed limit, for all of them together. */
const limiter = new RateLimiter()
/**
 * Connections to the proxy for downloads, all of them together: the browser
 * keeps six open to one address. Downloads use 127.0.0.1, and everything else
 * (the forum, streams, link resolving) localhost: two addresses to the
 * browser, so a busy download never leaves the forum waiting for a
 * connection, which used to show as a post that never loaded.
 */
const connections = new Slots(6)
/** Turns: how many videos download at the same time. */
const turns = new Slots(downloadPrefs.value.maxActive)
/** Keys waiting for a turn, first first. */
const queued: string[] = []

watch(() => downloadPrefs.value.speedLimit, bps => limiter.setLimit(bps), { immediate: true })
watch(() => downloadPrefs.value.maxActive, n => turns.setMax(n))

function numberQueue() {
  queued.forEach((key, i) => {
    const job = downloads.get(key)
    if (job)
      job.queuePosition = i + 1
  })
}

/** While Pause downloads is on: resolves when it is off again, or the download is stopped. */
function untilGoing(signal: AbortSignal): Promise<void> {
  if (!downloadPrefs.value.paused)
    return Promise.resolve()
  return new Promise((resolve) => {
    const unwatch = watch(() => downloadPrefs.value.paused, (p) => {
      if (!p)
        done()
    })
    function done() {
      unwatch()
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

/** Wait for a turn; resolves with the function that gives it back. Shows "waiting" only when it really waits. */
async function takeTurn(job: DownloadJob, signal: AbortSignal): Promise<() => void> {
  // Pause downloads holds the queue: it waits its turn until they go on.
  if (downloadPrefs.value.paused) {
    job.phase = 'queued'
    queued.push(job.key)
    numberQueue()
    try {
      await untilGoing(signal)
    }
    finally {
      queued.splice(queued.indexOf(job.key), 1)
      job.queuePosition = undefined
      numberQueue()
    }
  }
  if (turns.inUse < turns.size)
    return turns.acquire(signal)
  job.phase = 'queued'
  queued.push(job.key)
  numberQueue()
  try {
    return await turns.acquire(signal)
  }
  finally {
    queued.splice(queued.indexOf(job.key), 1)
    job.queuePosition = undefined
    numberQueue()
  }
}

/** The proxy's address for downloads: 127.0.0.1 rather than localhost, a connection pool of their own (see `connections`). */
export function downloadAddress(url: string): string {
  return url.replace(/^http:\/\/localhost:7071(?=\/|$)/, 'http://127.0.0.1:7071')
}

/** The address with `?via=` for one route; unchanged for the proxy's own choice. */
export function viaRoute(url: string, route: string | null): string {
  return route ? `${url}${url.includes('?') ? '&' : '?'}via=${encodeURIComponent(route)}` : url
}

/** Route names by id (Direct, a proxy profile's name), as the proxy gave them, for the connections on the Downloads page. */
export const routeNames: Map<string, string> = reactive(new Map())

/** A host's free transfer quota, used up on one route until it resets (MEGA's 509), as the backend reports it. */
export interface HostQuota {
  host: string
  /** "MEGA" */
  label: string
  /** The route's id ('*': the only way out), and its name. */
  way: string
  wayLabel: string | null
  /** The reset the host named. */
  until: number
  /** When the route is tried again before then (MEGA's quota is a rolling window), or null. */
  checkAt?: number | null
  message?: string
}

/** A host's quota, in words for a tag's tip: on which routes it is used up, until when, and when each is tried again. */
export function quotaTip(qs: HostQuota[]): string {
  const at = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return `${qs[0]?.label ?? 'The host'}'s free transfer quota is used up ${qs.map(q => `${q.wayLabel ? `on ${q.wayLabel}` : 'here'} until ${at(q.until)}${q.checkAt ? ` (tried again at ${at(q.checkAt)})` : ''}`).join(', ')}`
}

/** The routes some host's quota is used up on now, for the Downloads page. */
export const downloadQuotas = ref<HostQuota[]>([])

/** The routes the proxy offers, for the route pickers on the Downloads page: empty until loadDownloadRoutes(), or where there are none. */
export const downloadRoutes = ref<RouteInfo[]>([])

/** Ask the proxy which routes it offers now (Settings → Network), for the pickers. */
export async function loadDownloadRoutes(): Promise<RouteInfo[]> {
  if (isAndroidApp)
    return []
  downloadRoutes.value = await askRoutes() ?? []
  return downloadRoutes.value
}

/** Asked once for downloads starting close together; a proxy that does not answer soon is taken as offering none. */
const ROUTES_FRESH_MS = 15_000
const ROUTES_WAIT_MS = 3000
let routesAsked: { at: number, routes: Promise<RouteInfo[] | null> } | null = null

/**
 * The routes the proxy offers for downloads (GET /routes); null where it
 * offers none (an older proxy, the Android app, no answer in 3 s). Never
 * holds a download up: null at once when it is paused or cancelled meanwhile.
 */
function offeredRoutes(signal: AbortSignal): Promise<RouteInfo[] | null> {
  if (isAndroidApp)
    return Promise.resolve(null)
  if (!routesAsked || Date.now() - routesAsked.at > ROUTES_FRESH_MS)
    routesAsked = { at: Date.now(), routes: askRoutes() }
  const asked = routesAsked.routes
  return new Promise((resolve) => {
    const stop = () => resolve(null)
    if (signal.aborted)
      return stop()
    signal.addEventListener('abort', stop, { once: true })
    void asked.then((routes) => {
      signal.removeEventListener('abort', stop)
      resolve(routes)
    })
  })
}

async function askRoutes(): Promise<RouteInfo[] | null> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ROUTES_WAIT_MS)
  try {
    const res = await fetch('http://127.0.0.1:7071/routes', { signal: ctl.signal })
    if (!res.ok)
      return null
    const body = await res.json()
    const list = Array.isArray(body?.routes) ? body.routes : []
    const routes = list
      .filter((r: any) => typeof r?.id === 'string' && r.id)
      .map((r: any) => ({ id: r.id as string, label: typeof r.label === 'string' && r.label ? r.label : r.id, ok: typeof r.ok === 'boolean' ? r.ok : null }))
    for (const r of routes)
      routeNames.set(r.id, r.label)
    return routes.length ? routes : null
  }
  catch {
    return null
  }
  finally {
    clearTimeout(timer)
  }
}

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
  /** Download anyway: no looking for a copy that is there already (lib/alreadyHave). */
  anyway?: boolean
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
  /**
   * A fresh address for the same video, for a resume after the first one
   * expired (the proxy keeps an address a few hours): resolve the link again.
   */
  refreshSource?: () => Promise<StreamSource>
  /**
   * The link it came from, for the backend to resolve again once the address
   * expired (after a restart, say): the item by its title, the source by its
   * label and height.
   */
  link?: { url: string, itemTitle?: string, sourceLabel?: string, height?: number, item?: number }
  /** Told when it has finished or failed (not when cancelled or paused), a retry or resume from the Downloads page included. */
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
async function tagSaved(videoName: string, req: Pick<DownloadRequest, 'tags' | 'url' | 'creator'>, files: File[]) {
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

// ─── Downloads in the backend (server/downloads.mjs) ─────────────────────────

const BACKEND = 'http://127.0.0.1:7071/downloads'

/** What the page gives a backend download, to show it and finish it after a reload or a restart. */
interface BackendMeta {
  clientKey: string
  title: string
  topicTitle?: string
  folder: string
  topicId?: number
  topicImage?: string
  url?: string
  tags?: unknown[]
  creator?: string
  /** The files written beside the video (scripts, subtitles), for the downloaded mark. */
  files: string[]
  library: boolean
}

/** A download as the backend reports it (GET /downloads). */
interface BackendJob {
  id: string
  phase: 'queued' | 'video' | 'paused' | 'done' | 'error'
  packaging: boolean
  received: number
  total: number | null
  written: number
  resumedFrom: number
  speed: number
  threads: (ThreadInfo & { routeLabel?: string | null })[]
  pieces: PieceInfo[]
  ranges: boolean
  route: string | null
  routeId?: string | null
  routePick?: RouteMode | null
  queuePosition?: number
  waitUntil?: number
  waitFor?: string
  resumable: boolean
  error?: string
  note?: string
  verifying?: boolean
  verifyProgress?: number
  verifyStep?: string | null
  verified?: DownloadJob['verified']
  finishing?: { step: string, progress: number } | null
  connections?: number
  requests?: number
  name?: string
  part?: string
  saved?: string
  startedAt: number | null
  endedAt?: number
  activeMs: number
  handled: boolean
  meta: BackendMeta | null
}

const SETTLED = new Set<BackendJob['phase']>(['done', 'error', 'paused'])

/** Its /media key, for a source the proxy serves; null for anything else. */
function mediaKey(source: StreamSource): string | null {
  return /^http:\/\/(?:localhost|127\.0\.0\.1):7071\/media\/([\w-]+)/.exec(source.url)?.[1] ?? null
}

/** The library folder's place on disk (the desktop app finds it); null when unknown or ambiguous. */
function libraryFolderPath(dir: FileSystemDirectoryHandle): string | null {
  const lib = useLibraryStore() as { folders?: string[], rootPaths?: (string | null)[] }
  const labels = lib.folders ?? []
  const i = labels.indexOf(dir.name)
  // Two folders of the same name are labelled "Name", "Name (2)": which one this is can't be told.
  if (i < 0 || labels.includes(`${dir.name} (2)`))
    return null
  return lib.rootPaths?.[i] ?? null
}

async function listBackend(): Promise<{ jobs: BackendJob[], quotas?: HostQuota[] } | null> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ROUTES_WAIT_MS)
  try {
    const res = await fetch(BACKEND, { signal: ctl.signal })
    if (!res.ok)
      return null
    const body = await res.json()
    return Array.isArray(body?.jobs) ? body : null
  }
  catch {
    return null
  }
  finally {
    clearTimeout(timer)
  }
}

let backendAsked: { at: number, up: Promise<boolean> } | null = null

/** Whether this proxy downloads in the backend; asked again after a while. */
function backendUp(): Promise<boolean> {
  if (isAndroidApp)
    return Promise.resolve(false)
  if (!backendAsked || Date.now() - backendAsked.at > 30_000)
    backendAsked = { at: Date.now(), up: listBackend().then(l => !!l) }
  return backendAsked.up
}

async function backendCall<T>(path: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BACKEND}${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const out = await res.json().catch(() => ({}))
  if (!res.ok)
    throw Object.assign(new Error(out?.error ?? `playhound's backend answered ${res.status}`), { status: res.status, body: out })
  return out as T
}

/** Where the backend saves this one, or null when the page has to (see the top of this file). */
async function backendTarget(target: { dir: FileSystemDirectoryHandle, library: boolean }, source: StreamSource): Promise<{ dir: string, id: null } | null> {
  if (isAndroidApp || !target.library || !mediaKey(source) || (source.kind === 'hls' && !source.save))
    return null
  const dir = libraryFolderPath(target.dir)
  return dir && await backendUp() ? { dir, id: null } : null
}

function pushPrefs() {
  return backendCall('/prefs', 'PUT', { ...downloadPrefs.value }).catch(() => {})
}
watch(downloadPrefs, () => {
  void backendUp().then(up => up && pushPrefs())
}, { deep: true })

/** The backend's id for a listed job, by its key. */
const backendIds = new Map<string, string>()
/** Backend jobs taken off the list here (cancelled, dismissed) that the backend may still list for a moment: never brought back. */
const droppedIds = new Set<string>()
const backendIdOf = (key: string) => contexts.get(key)?.backend?.id ?? backendIds.get(key) ?? null

/** Runs waiting for their backend job to settle (finished, failed, paused), by id; null when it is gone (cancelled). */
const settleWaiters = new Map<string, (s: BackendJob | null) => void>()
/** Finished ones whose marks, tags and rescan are under way: never twice. */
const finishing = new Set<string>()

function mirror(job: DownloadJob, s: BackendJob) {
  job.phase = s.phase
  job.packaging = s.packaging
  job.received = s.received
  job.total = s.total
  job.written = s.written
  job.resumedFrom = s.resumedFrom
  job.speed = s.speed
  job.threads = s.threads
  job.pieces = s.pieces
  job.ranges = s.ranges
  job.route = s.route
  job.routeId = s.routeId ?? null
  job.routePick = s.routePick ?? null
  job.connections = s.connections
  job.requests = s.requests
  job.queuePosition = s.queuePosition
  job.waitUntil = s.waitUntil
  job.waitFor = s.waitFor
  job.resumable = s.resumable
  job.error = s.error
  job.note = s.note
  job.verifying = s.verifying
  job.verifyProgress = s.verifyProgress
  job.verifyStep = s.verifyStep
  job.verified = s.verified ?? null
  job.finishing = s.finishing ? { step: 'copying', since: job.finishing?.since ?? Date.now(), progress: s.finishing.progress } : null
  job.endedAt = s.endedAt
  job.activeMs = s.activeMs
  job.background = true
  if (s.saved)
    job.saved = s.saved
  for (const t of s.threads) {
    if (t.route && t.routeLabel)
      routeNames.set(t.route, t.routeLabel)
  }
}

/** A backend download the page did not start this time (a reload, a restart): listed as it is. */
/** What the backend keeps of the downloads listed from it, for an export. */
const backendMeta = new Map<string, BackendMeta>()
const backendNames = new Map<string, string>()
/** And their part files: not always "<name>.part" (two videos of one name). */
const backendParts = new Map<string, string>()

/** The address of the post a download is from: the one kept with it, or its topic's on EroScripts. */
export function postUrlOf(from: { url?: string, topicId?: number }): string | undefined {
  if (from.url && /^https?:\/\//i.test(from.url))
    return from.url
  return from.topicId ? `https://discuss.eroscripts.com/t/${from.topicId}` : undefined
}

function restoredJob(s: BackendJob, meta: BackendMeta): DownloadJob {
  const key = meta.clientKey
  backendMeta.set(key, meta)
  if (s.name)
    backendNames.set(key, s.name)
  if (s.part)
    backendParts.set(key, s.part)
  const job = reactive<DownloadJob>({
    key,
    title: meta.title,
    topicTitle: meta.topicTitle,
    postUrl: postUrlOf(meta),
    folder: meta.folder,
    phase: s.phase,
    received: 0,
    total: null,
    written: 0,
    resumedFrom: 0,
    speed: 0,
    threads: [],
    pieces: [],
    ranges: false,
    route: null,
    resumable: false,
    startedAt: s.startedAt ?? Date.now(),
    activeMs: 0,
    background: true,
    cancel: () => cancelDownload(key),
    pause: () => pauseDownload(key),
  }) as DownloadJob
  downloads.set(key, job)
  backendIds.set(key, s.id)
  return job
}

/** What follows a finished download, once: the post's mark, the video's tags, the library's rescan. */
async function finishBackend(job: DownloadJob, s: BackendJob, files: File[] | null) {
  if (finishing.has(s.id) || !s.saved)
    return
  finishing.add(s.id)
  const meta = s.meta
  job.saved = s.saved
  job.phase = 'done'
  if (meta) {
    recordDownload(meta.topicId, job, [...meta.files, s.saved], undefined, { title: meta.topicTitle, image: meta.topicImage })
    await tagSaved(s.saved, { tags: meta.tags, url: meta.url, creator: meta.creator }, files ?? []).catch(() => {})
    if (meta.library)
      void useLibraryStore().rescan()
  }
  void backendCall(`/${s.id}/ack`, 'POST').catch(() => {})
}

let pollTimer: ReturnType<typeof setTimeout> | null = null
let polling = false
let pollAgain = false
let lostPolls = 0

function pollSoon(ms = 400) {
  if (pollTimer)
    return
  pollTimer = setTimeout(() => {
    pollTimer = null
    void pollBackend()
  }, ms)
}

/** Copy what the backend says into the list; keep at it while any backend download runs. */
async function pollBackend(): Promise<void> {
  if (polling) {
    pollAgain = true
    return
  }
  polling = true
  try {
    const list = await listBackend()
    if (!list) {
      // A backend that stopped answering (playhound's proxy went away): the runs waiting on it are told.
      if (++lostPolls >= 5) {
        for (const [id, done] of settleWaiters) {
          settleWaiters.delete(id)
          const key = [...backendIds].find(([, v]) => v === id)?.[0]
          const job = key ? downloads.get(key) : undefined
          // The row says so too, instead of "Downloading" at its last speed.
          if (job)
            Object.assign(job, { phase: 'error', error: 'playhound\'s backend stopped answering', resumable: true, speed: 0 })
          done(job ? { ...(job as any), id, phase: 'error', error: 'playhound\'s backend stopped answering', resumable: true, handled: false, meta: null, startedAt: job.startedAt } : null)
        }
      }
      // Kept at, slowly, while the list has backend downloads: the backend coming back is noticed.
      if (settleWaiters.size || [...downloads.keys()].some(k => backendIdOf(k)))
        pollSoon(lostPolls >= 5 ? 10_000 : 2000)
      return
    }
    lostPolls = 0
    downloadQuotas.value = Array.isArray(list.quotas) ? list.quotas : []
    const seen = new Set<string>()
    // A post's video downloaded again leaves the older one listed there under the same key: the newest is the one shown.
    const newest = new Map<string, BackendJob>()
    for (const s of list.jobs) {
      const k = s.meta?.clientKey
      if (k && !droppedIds.has(s.id) && (newest.get(k)?.startedAt ?? -1) <= (s.startedAt ?? 0))
        newest.set(k, s)
    }
    for (const s of list.jobs) {
      seen.add(s.id)
      if (droppedIds.has(s.id))
        continue
      const meta = s.meta
      if (!meta?.clientKey)
        continue
      let job = downloads.get(meta.clientKey)
      if (job && backendIdOf(meta.clientKey) !== s.id) {
        // The key went to a newer download meanwhile: that one is listed.
        continue
      }
      if (!job && newest.get(meta.clientKey)?.id !== s.id)
        continue
      job ??= restoredJob(s, meta)
      mirror(job, s)
      const waiter = settleWaiters.get(s.id)
      if (waiter) {
        if (SETTLED.has(s.phase)) {
          settleWaiters.delete(s.id)
          waiter(s)
        }
        continue
      }
      // Finished while no page was following it (a reload, a restart).
      if (s.phase === 'done' && !s.handled)
        void finishBackend(job, s, null)
    }
    for (const [id, done] of settleWaiters) {
      if (!seen.has(id)) {
        settleWaiters.delete(id)
        done(null)
      }
    }
    for (const id of droppedIds) {
      if (!seen.has(id))
        droppedIds.delete(id)
    }
    // Listed here from the backend, but gone from its list (taken off elsewhere): off this list too.
    for (const [key, job] of [...downloads]) {
      const id = backendIdOf(key)
      if (id && !seen.has(id) && !settleWaiters.has(id) && !contexts.get(key)?.backend)
        dropJob(job)
    }
    // Quick while something moves; slowly while every waiting one waits for a quota (or quotas are only listed),
    // so their tags and times stay right without asking several times a second for hours.
    if (settleWaiters.size || list.jobs.some(j => (j.phase === 'queued' && !j.waitUntil) || j.phase === 'video'))
      pollSoon(400)
    else if (list.jobs.some(j => j.phase === 'queued') || downloadQuotas.value.length)
      pollSoon(15_000)
  }
  finally {
    polling = false
    if (pollAgain) {
      pollAgain = false
      pollSoon(0)
    }
  }
}

function waitSettled(id: string): Promise<BackendJob | null> {
  return new Promise((resolve) => {
    settleWaiters.set(id, resolve)
    pollSoon(150)
  })
}

/** Off the list for good (cancelled), unless another download took its key meanwhile. */
function dropJob(job: DownloadJob) {
  if (downloads.get(job.key) !== job)
    return
  const id = backendIdOf(job.key)
  if (id)
    droppedIds.add(id)
  downloads.delete(job.key)
  requests.delete(job.key)
  contexts.delete(job.key)
  backendIds.delete(job.key)
}

/** The video's first byte, asked once: its Content-Type and its size; nulls when they can't be had. */
async function probeHead(ctx: JobContext, signal: AbortSignal, refreshed = false): Promise<{ type: string | null, size: number | null }> {
  if (ctx.probed)
    return ctx.probed
  if (ctx.source.kind === 'hls')
    return { type: 'video/mp4', size: null }
  try {
    const res = await fetch(downloadAddress(ctx.source.url), { signal, headers: { Range: 'bytes=0-0' } })
    void res.body?.cancel().catch(() => {})
    if (!refreshed && ctx.req.refreshSource && [403, 404, 410].includes(res.status)) {
      ctx.source = await ctx.req.refreshSource()
      return probeHead(ctx, signal, true)
    }
    ctx.probed = res.ok ? { type: res.headers.get('content-type'), size: sizeFromHead(res.status, res.headers) } : { type: null, size: null }
    return ctx.probed
  }
  catch (e: any) {
    if (e?.name === 'AbortError')
      throw e
    return { type: null, size: null }
  }
}

/** The video's Content-Type, from its first byte, for the extension when the title has none; null when it can't be had. */
async function probeType(ctx: JobContext, signal: AbortSignal): Promise<string | null> {
  if (ctx.source.kind === 'hls')
    return 'video/mp4'
  // The title names its extension already: nothing to ask.
  if (videoExtFor(ctx.req.title, 'video/webm') === videoExtFor(ctx.req.title, null))
    return null
  return (await probeHead(ctx, signal)).type
}

// ─── Already downloaded ──────────────────────────────────────────────────────

/** Videos named like `title` in the folder it saves to, and anywhere in the library. */
async function haveCandidates(dir: FileSystemDirectoryHandle, title: string): Promise<HaveFile[]> {
  const key = haveKey(title)
  const out: HaveFile[] = []
  try {
    for await (const [name, handle] of (dir as any).entries() as AsyncIterable<[string, FileSystemHandle]>) {
      if (handle.kind !== 'file' || !isVideoName(name) || haveKey(name) !== key)
        continue
      const size = await (handle as FileSystemFileHandle).getFile().then(f => f.size, () => null)
      out.push({ name, size, where: `${dir.name}/${name}`, here: true })
    }
  }
  catch {}
  for (const v of useLibraryStore().videos) {
    if (v.remote || haveKey(v.name) !== key)
      continue
    out.push({ name: v.name, size: v.file?.size || null, where: v.path || v.name, here: false })
  }
  return out
}

/**
 * Before anything is fetched: whether this video is there already, by name
 * and size (lib/alreadyHave). When it is, the job ends here, done, with the
 * post's missing scripts written beside it if it is in this folder. One of
 * the same name and another size is left alone, and this one is saved
 * beside it as "Name (2)", as before.
 */
async function endIfHad(job: DownloadJob, ctx: JobContext, signal: AbortSignal): Promise<boolean> {
  const dir = ctx.dir!
  const files = await haveCandidates(dir, ctx.req.title)
  // Nothing of that name anywhere: the video isn't asked about.
  if (!files.length)
    return false
  const size = ctx.source.size ?? (await probeHead(ctx, signal)).size
  if (signal.aborted)
    throw abortError()
  const hit = findHave(files, ctx.req.title, size)
  if (!hit) {
    const other = sameNameOther(files, ctx.req.title, size)
    if (other)
      job.note = `${other.where} has the same name but another size (${formatSize(other.size ?? 0)}), so this one is saved as a copy beside it`
    return false
  }
  let wrote = 0
  if (hit.file.here && ctx.req.scripts.length) {
    job.phase = 'scripts'
    ctx.files ??= await ctx.req.fetchScripts()
    if (signal.aborted)
      throw abortError()
    const ext = /\.[^.]+$/.exec(hit.file.name)?.[0] ?? ''
    const names = downloadNames(hit.file.name.slice(0, hit.file.name.length - ext.length), ext, ctx.req.scripts)
    for (const [i, sc] of names.scripts.entries()) {
      if (!ctx.files[i] || await exists(dir, sc.saveAs))
        continue
      await writeFile(dir, sc.saveAs, ctx.files[i])
      ctx.written.push(sc.saveAs)
      wrote++
    }
  }
  job.had = { where: hit.file.where, by: hit.by, scripts: wrote }
  job.saved = hit.file.name
  job.total = hit.file.size ?? job.total
  job.speed = 0
  job.endedAt = Date.now()
  job.phase = 'done'
  recordDownload(ctx.req.topicId, job, [hit.file.name, ...ctx.written], undefined, { title: ctx.req.topicTitle, image: ctx.req.topicImage })
  if (wrote && ctx.library)
    void useLibraryStore().rescan()
  return true
}

function formatSize(bytes: number) {
  return bytes >= 1 << 30 ? `${(bytes / (1 << 30)).toFixed(1)} GB` : `${(bytes / (1 << 20)).toFixed(1)} MB`
}

/**
 * Run a job in the backend: the first time, the scripts are fetched and
 * written and the video handed over; after a pause or a failure that kept
 * what came, the backend is told to go on. Then it is followed to its end.
 */
async function runBackendJob(job: DownloadJob, ctx: JobContext, run: number): Promise<DownloadJob> {
  const back = ctx.backend!
  const req = ctx.req
  const signal = ctx.abort.signal
  job.background = true
  let end: BackendJob | null
  try {
    if (!back.id) {
      if (!ctx.files) {
        job.phase = 'scripts'
        ctx.files = req.scripts.length ? await req.fetchScripts() : []
        if (signal.aborted)
          throw abortError()
      }
      const dir = ctx.dir!
      // Listed again after a restart or imported with its names: the same names, going on from its part file.
      const resumePart = !!ctx.names && !!ctx.part
      let names = ctx.names
      if (!names) {
        names = await freeNames(dir, req, videoExtFor(ctx.source.kind === 'hls' ? '' : req.title, await probeType(ctx, signal)))
        ctx.names = names
        for (const [i, s] of names.scripts.entries()) {
          await writeFile(dir, s.saveAs, ctx.files[i])
          ctx.written.push(s.saveAs)
        }
        if (req.subtitles?.filenames.length)
          ctx.written.push(...await writeSubtitles(dir, names.video, req.subtitles.filenames, req.subtitles.fetch))
      }
      if (signal.aborted)
        throw abortError()
      job.phase = 'video'
      await pushPrefs()
      const meta: BackendMeta = {
        clientKey: job.key,
        title: job.title,
        topicTitle: req.topicTitle,
        folder: job.folder,
        topicId: req.topicId,
        topicImage: req.topicImage,
        url: req.url,
        tags: req.tags ? [...req.tags] : undefined,
        creator: req.creator,
        files: ctx.written.filter(n => n !== ctx.part),
        library: ctx.library,
      }
      let s: BackendJob
      try {
        s = await backendCall<BackendJob>('', 'POST', {
          key: mediaKey(ctx.source),
          dir: back.dir,
          name: names.video,
          size: ctx.source.size ?? undefined,
          hls: ctx.source.kind === 'hls',
          link: req.link,
          files: ctx.written.filter(n => n !== ctx.part),
          // Taken over in place: its own part name, and Chromium's swap beside it dropped (nothing here writes it).
          resumePart,
          ...(resumePart ? { part: ctx.part, dropSwap: !!ctx.restored } : {}),
          meta,
          // "Download anyway": a second copy on purpose, beside the one there.
          anyway: !!req.anyway,
        })
      }
      catch (e: any) {
        if (!e?.body?.duplicate || !e.body.job)
          throw e
        // The same video from the same link is on the list already, or saved and there: what was written for a
        // second copy ("Name (2)") goes, and this follows that one instead.
        await discardFiles(ctx)
        ctx.written = []
        s = e.body.job as BackendJob
        if (s.phase === 'done')
          job.had = { where: `${s.saved ?? s.name} in ${job.folder}`, by: 'name', scripts: 0 }
        else
          job.note = e.message
      }
      back.id = s.id
      backendIds.set(job.key, s.id)
      mirror(job, s)
      // Paused or cancelled while it was being handed over: the backend is told.
      if (ctx.stop)
        void backendCall(`/${s.id}/${ctx.stop}`, 'POST').catch(() => {})
    }
    else {
      mirror(job, await backendCall<BackendJob>(`/${back.id}/resume`, 'POST'))
    }
    end = await waitSettled(back.id)
  }
  catch (e: any) {
    job.speed = 0
    job.endedAt = Date.now()
    if (e?.name === 'AbortError' && ctx.stop === 'pause') {
      job.phase = 'paused'
      job.resumable = true
      return job
    }
    if (!back.id)
      await discardFiles(ctx)
    if (e?.name === 'AbortError') {
      dropJob(job)
      return job
    }
    job.phase = 'error'
    job.error = e?.message ?? 'The download failed'
    if (ctx.runs === run)
      req.onEnd?.(job)
    return job
  }
  // Resumed again meanwhile: that run speaks for the job now.
  if (ctx.runs !== run)
    return job
  if (!end) {
    dropJob(job)
    return job
  }
  if (end.phase === 'done')
    await finishBackend(job, end, ctx.files)
  if (end.phase !== 'paused')
    req.onEnd?.(job)
  return job
}

/** Follow a backend download the page did not start this time, after telling it to go on (or start over). */
async function followRestored(job: DownloadJob, id: string, action: 'resume' | 'restart'): Promise<DownloadJob> {
  try {
    mirror(job, await backendCall<BackendJob>(`/${id}/${action}`, 'POST'))
  }
  catch (e: any) {
    job.phase = 'error'
    job.error = e?.message ?? 'The download could not go on'
    return job
  }
  const end = await waitSettled(id)
  if (!end)
    dropJob(job)
  else if (end.phase === 'done')
    await finishBackend(job, end, null)
  return job
}

/**
 * The backend's downloads into the list: at startup (one running when
 * playhound closed goes on by itself there, and one that finished while no
 * page followed it gets its marks and tags here), and after a reload.
 */
export async function syncBackendDownloads() {
  if (!await backendUp())
    return
  await pushPrefs()
  await pollBackend()
}

if (!isAndroidApp && import.meta.env.MODE !== 'test')
  setTimeout(() => void syncBackendDownloads(), 1500)

// ─── A job ───────────────────────────────────────────────────────────────────

/** Rename the finished part file to its own name; a copy where the folder can't rename. */
async function renameInto(dir: FileSystemDirectoryHandle, from: string, to: string) {
  const handle: any = await dir.getFileHandle(from)
  if (typeof handle.move === 'function') {
    try {
      await handle.move(to)
      return
    }
    catch {}
  }
  const file: File = await handle.getFile()
  const out = await (await dir.getFileHandle(to, { create: true }) as any).createWritable()
  await file.stream().pipeTo(out)
  await dir.removeEntry(from)
}

/** Remove what was written for a job, the open part file included. */
async function discardFiles(ctx: JobContext) {
  const writer = ctx.writer
  ctx.writer = null
  await writer?.abort().catch(() => {})
  for (const name of ctx.written)
    await ctx.dir?.removeEntry(name).catch(() => {})
  ctx.written = []
  ctx.names = null
  ctx.part = null
  ctx.head = null
  ctx.offset = 0
  ctx.files = null
}

/** The video's connections as the page shows them, copied into the job a few times a second. */
function showEngine(job: DownloadJob, engine: SegmentedDownload, planner: RoutePlanner) {
  const s = engine.snapshot()
  job.received = s.received
  job.total = s.total
  job.written = s.written
  job.speed = s.speed
  job.threads = s.threads
  job.pieces = s.pieces
  job.ranges = s.ranges
  job.route = planner.describe?.() ?? null
}

/** The video's and the scripts' names, free in `dir`: "Name (2)…" when any of them is taken (a part file included). */
async function freeNames(dir: FileSystemDirectoryHandle, req: DownloadRequest, ext: string) {
  const base = baseNameFor(req.title)
  const first = downloadNames(base, ext, req.scripts)
  let names = first
  const taken = async (n: typeof first) => await exists(dir, n.video) || await exists(dir, `${n.video}.part`)
    || (await Promise.all(n.scripts.map(s => exists(dir, s.saveAs)))).some(Boolean)
  for (let n = 2; await taken(names); n++)
    names = withCopyNumber(first, base, n)
  return names
}

/** Something took the video's name while it came: the next free one, for it and the scripts this download wrote. */
async function keepNameFree(ctx: JobContext) {
  const dir = ctx.dir!
  const old = ctx.names!
  if (!await exists(dir, old.video))
    return
  const names = await freeNames(dir, ctx.req, /\.[^.]+$/.exec(old.video)?.[0] ?? '')
  for (const [i, s] of old.scripts.entries()) {
    const to = names.scripts[i]?.saveAs
    if (!to || !ctx.written.includes(s.saveAs) || !await exists(dir, s.saveAs))
      continue
    await renameInto(dir, s.saveAs, to)
    ctx.written = ctx.written.map(n => (n === s.saveAs ? to : n))
  }
  ctx.names = names
}

/** Download the video into its part file, from where it stopped; then give it its name. */
async function saveVideo(job: DownloadJob, ctx: JobContext, refreshed = false): Promise<void> {
  const signal = ctx.abort.signal
  const req = ctx.req
  const save = ctx.source.kind === 'hls' ? ctx.source.save : undefined
  // A packaged stream's file can be fetched once only: one connection, no second try, no resume.
  const oneShot = !!save
  let from = downloadAddress(ctx.source.url)
  if (save) {
    job.packaging = true
    from = await packaged(downloadAddress(save), signal, bytes => job.received = bytes)
    job.packaging = false
    job.received = 0
  }
  // Going on with a part file closed before (a pause, a failure, a restart): opened again where it stops.
  if (!ctx.writer && ctx.part) {
    if (ctx.offset > 0 && !oneShot && canReopen()) {
      job.finishing = { step: 'reopening', since: Date.now() }
      try {
        const again = await reopenPart(ctx.dir!, ctx.part, ctx.offset)
        ctx.writer = again.writer
        ctx.offset = again.at
      }
      catch (e: any) {
        if (e?.name !== 'NotFoundError')
          throw e
        ctx.offset = 0
        ctx.head = null
        job.note = 'The part file was gone: started over.'
      }
      finally {
        job.finishing = null
      }
    }
    else {
      ctx.offset = 0
      ctx.head = null
    }
  }
  const prefs = downloadPrefs.value
  // Asked for in every mode: the names say which way each connection went, even when the proxy chose.
  const offered = oneShot ? null : await offeredRoutes(signal)
  const planner = plannerFor(prefs.route, oneShot ? null : offered)
  const engine = new SegmentedDownload(
    (r, s) => fetch(viaRoute(from, r.route), { signal: s, headers: { Range: `bytes=${r.start}-${r.end ?? ''}` } }),
    {
      threads: oneShot ? 1 : prefs.threads,
      signal,
      startAt: ctx.offset,
      expect: ctx.head ?? undefined,
      retries: oneShot ? 0 : undefined,
      limiter,
      slots: connections,
      routes: planner,
    },
  )
  job.resumedFrom = ctx.offset
  job.threads = []
  job.pieces = []
  let head: DownloadHead
  try {
    head = await engine.open()
  }
  catch (e) {
    // The proxy keeps an address a few hours, and some hosts sign theirs for less: ask for a new one, once.
    if (!refreshed && req.refreshSource && e instanceof HttpStatusError && [403, 404, 410].includes(e.status)) {
      ctx.source = await req.refreshSource()
      return saveVideo(job, ctx, true)
    }
    throw e
  }
  job.ranges = head.ranges
  if (head.total)
    job.total = head.total

  try {
    await openPart()
  }
  catch (e) {
    // Its first connection is open already: let go, or it holds one of the few for good.
    engine.close()
    throw e
  }

  async function openPart() {
    if (ctx.writer)
      return
    const dir = ctx.dir!
    if (!ctx.names) {
      // The first run: names, and the scripts beside it.
      const names = await freeNames(dir, req, videoExtFor(save ? '' : req.title, head.type))
      ctx.names = names
      const files = ctx.files ?? []
      for (const [i, s] of names.scripts.entries()) {
        await writeFile(dir, s.saveAs, files[i])
        ctx.written.push(s.saveAs)
      }
      if (req.subtitles?.filenames.length)
        ctx.written.push(...await writeSubtitles(dir, names.video, req.subtitles.filenames, req.subtitles.fetch))
    }
    // The part file, from its first byte (a stream that can't go on from the middle starts over here too).
    ctx.part = `${ctx.names.video}.part`
    const handle = await dir.getFileHandle(ctx.part, { create: true })
    if (!ctx.written.includes(ctx.part))
      ctx.written.push(ctx.part)
    ctx.writer = (await (handle as any).createWritable() as WritableStream<Uint8Array>).getWriter()
    ctx.head = head
    keepJobs(true)
  }

  const writer = ctx.writer!
  const began = Date.now()
  const timer = setInterval(() => showEngine(job, engine, planner), 250)
  try {
    await engine.run({ write: chunk => writer.write(chunk) })
  }
  finally {
    clearInterval(timer)
    showEngine(job, engine, planner)
    ctx.offset = engine.written
    job.activeMs += Date.now() - began
  }
  ctx.writer = null
  // Every byte is here. The browser reads the file through as it closes it, and again as it renames it:
  // minutes on a network drive, with nothing to count. Pause and Cancel wait it out (all of it came).
  job.speed = 0
  job.finishing = { step: 'saving', since: Date.now() }
  try {
    await writer.close()
    await keepNameFree(ctx)
    await renameInto(ctx.dir!, ctx.part!, ctx.names!.video)
  }
  finally {
    job.finishing = null
  }
  ctx.written = ctx.written.map(n => (n === ctx.part ? ctx.names!.video : n))
  ctx.part = null
  job.total = engine.written
  job.received = engine.written
  job.speed = 0
}

/** Run a job: from the start, or on from where a pause or a failure left it. Never throws. */
async function runJob(job: DownloadJob, ctx: JobContext): Promise<DownloadJob> {
  const run = ++ctx.runs
  ctx.abort = new AbortController()
  ctx.stop = null
  const signal = ctx.abort.signal
  job.error = undefined
  job.endedAt = undefined
  job.resumable = false
  // Running from here on (a resume included), so Pause and Cancel apply while it gets going.
  job.phase = ctx.files ? 'video' : 'scripts'
  let release: (() => void) | null = null
  try {
    if (!ctx.dir) {
      // First, while the click still counts as one: the folder and its permission.
      const target = await targetFolder()
      ctx.dir = target.dir
      ctx.library = target.library
      job.folder = target.dir.name
      ctx.backend = await backendTarget(target, ctx.source)
    }
    // Listed again after a restart: its folder from IndexedDB, which may need asking again (this is a click).
    if (ctx.restored && !ctx.backend && ctx.dir && !await writable(ctx.dir))
      throw new Error('playhound may not write to that folder any more. Allow it, then Resume')
    // Its address died with the proxy that gave it: the link asked again, the same video picked.
    if (ctx.staleSource) {
      if (ctx.req.link) {
        ctx.source = await sourceFromLink(ctx.req.link, ctx.source)
        ctx.req.source = ctx.source
      }
      ctx.staleSource = false
    }
    await ensureScripts(job, ctx)
    // The first run of a new one: is the video there already (same name and size)? Then nothing is fetched.
    if (!ctx.names && !ctx.restored && !ctx.req.anyway && ctx.dir && await endIfHad(job, ctx, signal)) {
      ctx.req.onEnd?.(job)
      return job
    }
    // The backend takes turns itself, and ends the job its own way.
    if (ctx.backend)
      return await runBackendJob(job, ctx, run)
    release = await takeTurn(job, signal)
    if (!ctx.files) {
      job.phase = 'scripts'
      ctx.files = ctx.req.scripts.length ? await ctx.req.fetchScripts() : []
      if (signal.aborted)
        throw abortError()
    }
    job.phase = 'video'
    await saveVideo(job, ctx)
    job.saved = ctx.names!.video
    job.endedAt = Date.now()
    job.phase = 'done'
    recordDownload(ctx.req.topicId, job, ctx.written, undefined, { title: ctx.req.topicTitle, image: ctx.req.topicImage })
    // A failure here costs the tags, not the download.
    await tagSaved(ctx.names!.video, ctx.req, ctx.files ?? []).catch(() => {})
    if (ctx.library)
      void useLibraryStore().rescan()
  }
  catch (e: any) {
    // Over, if it was still going: the row shows why, not the packaging.
    job.packaging = false
    job.speed = 0
    job.endedAt = Date.now()
    const aborted = e?.name === 'AbortError'
    if (aborted && ctx.stop === 'pause') {
      // A packaged stream can't go on from the middle: it starts again on Resume (the scripts are kept).
      if (ctx.source.kind === 'hls' && ctx.writer) {
        const writer = ctx.writer
        ctx.writer = null
        await writer.abort().catch(() => {})
        if (ctx.part)
          await ctx.dir?.removeEntry(ctx.part).catch(() => {})
        ctx.written = ctx.written.filter(n => n !== ctx.part)
        ctx.part = null
        ctx.offset = 0
        job.written = 0
      }
      else if (ctx.writer && canReopen()) {
        // Into the file now, so it outlasts playhound closing; Resume opens it again.
        job.finishing = { step: 'pausing', since: Date.now() }
        await closePart(ctx).finally(() => job.finishing = null)
      }
      job.phase = 'paused'
      job.resumable = true
    }
    else if (aborted) {
      job.phase = 'error'
      job.error = 'Cancelled'
      await discardFiles(ctx)
    }
    else {
      job.phase = 'error'
      job.error = e instanceof DiskWriteError || e instanceof DownloadChangedError ? e.message : (e?.message ?? 'The download failed')
      // What came can be gone on from if the part file is still there and the file is the same.
      const keep = (!!ctx.writer || (canReopen() && !!ctx.part)) && ctx.offset > 0 && ctx.source.kind !== 'hls'
        && !(e instanceof DiskWriteError) && !(e instanceof DownloadChangedError)
      if (keep) {
        job.resumable = true
        job.written = ctx.offset
        if (canReopen())
          await closePart(ctx)
      }
      else {
        // Leave nothing half-written behind.
        await discardFiles(ctx)
        job.written = 0
      }
    }
  }
  finally {
    release?.()
    keepJobs(true)
  }
  // Resumed again while this one was clearing up: that run speaks for the job now.
  if (ctx.runs !== run)
    return job
  if (job.error === 'Cancelled') {
    // Stopped on purpose: off the list (unless it was started again meanwhile).
    if (downloads.get(job.key) === job) {
      downloads.delete(job.key)
      requests.delete(job.key)
      contexts.delete(job.key)
    }
  }
  else if (job.phase !== 'paused') {
    ctx.req.onEnd?.(job)
  }
  return job
}

/** Start a download. Resolves when it is done, failed, paused or cancelled; never throws. */
export async function downloadPost(req: DownloadRequest): Promise<DownloadJob> {
  // One under this key that kept what came (paused, or failed with its bytes kept) goes on from there: a new one
  // would hide it, with its part file left behind on the disk.
  const had = downloads.get(req.key)
  if (had && !req.anyway && (had.phase === 'paused' || (had.phase === 'error' && had.resumable))) {
    const going = resumeDownload(req.key)
    if (going)
      return going
  }
  // The backend job listed under this key before is not this one: its state must not be taken for the new one's.
  backendIds.delete(req.key)
  const ctx: JobContext = {
    req,
    source: req.source,
    abort: new AbortController(),
    stop: null,
    dir: null,
    library: false,
    files: null,
    names: null,
    part: null,
    writer: null,
    written: [],
    head: null,
    offset: 0,
    runs: 0,
    backend: null,
  }
  const job = reactive<DownloadJob>({
    key: req.key,
    title: req.title,
    topicTitle: req.topicTitle,
    postUrl: postUrlOf(req),
    folder: '',
    phase: 'scripts',
    received: 0,
    total: req.source.size ?? null,
    written: 0,
    resumedFrom: 0,
    speed: 0,
    threads: [],
    pieces: [],
    ranges: false,
    route: null,
    resumable: false,
    startedAt: Date.now(),
    activeMs: 0,
    cancel: () => cancelDownload(req.key),
    pause: () => pauseDownload(req.key),
  }) as DownloadJob
  // One that was there under this key (a finished or failed one) gives way; its files stay as they are.
  downloads.set(req.key, job)
  requests.set(req.key, req)
  contexts.set(req.key, ctx)
  return runJob(job, ctx)
}

/** One that was there already (`had`): fetch it after all, saved beside the other as "Name (2)". */
export function downloadAnyway(key: string): Promise<DownloadJob> | null {
  const req = requests.get(key)
  if (!req || !downloads.get(key)?.had)
    return null
  return downloadPost({ ...req, anyway: true })
}

/** Pause a running or waiting download: what came is kept, and Resume goes on from there. */
/**
 * One backend download's own route (automatic, one route, every route), or
 * null to go as Downloads → Route says. A running one moves to it at once.
 * (Exported below without its parameters on the line: unplugin-auto-import
 * reads names after a comma on an `export` line as more exports.)
 */
async function routeOfDownload(key: string, route: RouteMode | null): Promise<void> {
  const job = downloads.get(key)
  const id = backendIdOf(key)
  if (!job || !id)
    return
  const s = await backendCall<BackendJob>(`/${id}/route`, 'PUT', { route })
  mirror(job, s)
  pollSoon(100)
}
export const setDownloadRoute = routeOfDownload

export function pauseDownload(key: string) {
  const job = downloads.get(key)
  const ctx = contexts.get(key)
  const id = backendIdOf(key)
  // Every byte came and the browser is putting the file together: nothing to pause.
  if (job?.finishing?.step === 'saving')
    return
  if (job && id && isActive(job)) {
    void backendCall(`/${id}/pause`, 'POST').catch(() => {})
    pollSoon(100)
    return
  }
  if (!job || !ctx || !isActive(job))
    return
  ctx.stop = 'pause'
  ctx.abort.abort()
}

/**
 * Go on with a paused download, or a failed one that kept what came, from
 * where it stopped. Null when there is nothing to resume.
 */
export function resumeDownload(key: string): Promise<DownloadJob> | null {
  const job = downloads.get(key)
  const ctx = contexts.get(key)
  if (!job || !(job.phase === 'paused' || (job.phase === 'error' && job.resumable)))
    return null
  if (ctx)
    return runJob(job, ctx)
  // Listed from the backend after a reload or a restart.
  const id = backendIds.get(key)
  return id ? followRestored(job, id, 'resume') : null
}

/** Stop a download for good and remove what it wrote: running, waiting, paused or a kept failed one. */
export function cancelDownload(key: string) {
  const job = downloads.get(key)
  const ctx = contexts.get(key)
  const id = backendIdOf(key)
  // Never throw away a file that came whole: it is being saved.
  if (job?.finishing?.step === 'saving')
    return
  if (job && id) {
    // The backend removes the part and the files written beside it.
    if (job.phase === 'done')
      return
    void backendCall(`/${id}/cancel`, 'POST').catch(() => {})
    dropJob(job)
    pollSoon(100)
    return
  }
  if (!job || !ctx)
    return
  if (isActive(job)) {
    ctx.stop = 'cancel'
    ctx.abort.abort()
    return
  }
  if (job.phase === 'done')
    return
  void discardFiles(ctx)
  downloads.delete(key)
  requests.delete(key)
  contexts.delete(key)
}

/**
 * Start a listed download again from the beginning, as it was first asked
 * for: one that failed (what it kept is removed first), or one that
 * finished, to save it once more. Null when it is still running or waiting,
 * paused (resume that), or no longer listed. Call from a click: it may have
 * to ask for a folder, as the first time.
 */
export function retryDownload(key: string): Promise<DownloadJob> | null {
  const req = requests.get(key)
  const job = downloads.get(key)
  const ctx = contexts.get(key)
  const id = backendIdOf(key)
  // A failed backend download goes on from what it kept, else starts over in the backend, with the scripts it has.
  if (job && id && job.phase === 'error')
    return followRestored(job, id, job.resumable ? 'resume' : 'restart').then(j => (j.phase !== 'paused' ? (req?.onEnd?.(j), j) : j))
  if (!req || !job || isActive(job) || job.phase === 'paused')
    return null
  // Listed after a restart: its scripts can't be fetched again from here, so they stay and the video starts over.
  if (ctx?.restored) {
    if (job.retryable === false)
      return null
    return startOver(job, ctx)
  }
  if (job.phase === 'error' && ctx)
    void discardFiles(ctx)
  return downloadPost(req)
}

/**
 * Take a download off the list. A failed or paused one that kept what came
 * has that removed (it would be half a video); a finished one's files stay.
 * A running or waiting one stays: cancel it instead.
 */
export function dismissDownload(key: string) {
  const job = downloads.get(key)
  if (!job || isActive(job))
    return
  const id = backendIdOf(key)
  if (id) {
    // Off the backend's list too; an unfinished one's files go there.
    void backendCall(`/${id}`, 'DELETE').catch(() => {})
    dropJob(job)
    return
  }
  const ctx = contexts.get(key)
  if (ctx && job.phase !== 'done')
    void discardFiles(ctx)
  downloads.delete(key)
  requests.delete(key)
  contexts.delete(key)
}

/** Take every finished download off the list; the others stay. */
export function clearFinishedDownloads() {
  for (const [key, job] of [...downloads]) {
    if (job.phase === 'done')
      dismissDownload(key)
  }
}

/** Pause every running and waiting download. */
export function pauseAllDownloads() {
  for (const [key, job] of [...downloads]) {
    if (isActive(job))
      pauseDownload(key)
  }
}

/** Resume every paused download (they take turns as usual). */
export function resumeAllDownloads() {
  for (const [key, job] of [...downloads]) {
    if (job.phase === 'paused')
      void resumeDownload(key)
  }
}

/**
 * Every failed download again: one that kept what came goes on from there,
 * the others start over. They take turns as usual. Returns how many went.
 */
export function retryAllDownloads(): number {
  let n = 0
  for (const [key, job] of [...downloads]) {
    if (job.phase !== 'error')
      continue
    const again = job.resumable ? resumeDownload(key) : retryDownload(key)
    if (again) {
      n++
      again.catch(() => {})
    }
  }
  return n
}

/** Downloads the page itself runs that Pause downloads stopped: they go on when it is off. */
const heldByPause = new Set<string>()

/**
 * Pause downloads, or let them go on. Not Pause all: the backend holds its
 * queue, each download keeping its state, and the running ones go back to
 * the front of the queue; the page's own running ones pause and go on after.
 */
export function setDownloadsPaused(on: boolean) {
  setDownloadPrefs({ paused: on })
  if (on) {
    for (const [key, job] of [...downloads]) {
      if (isRunning(job) && !job.background && !backendIdOf(key)) {
        heldByPause.add(key)
        pauseDownload(key)
      }
    }
  }
  else {
    for (const key of [...heldByPause]) {
      heldByPause.delete(key)
      if (downloads.get(key)?.phase === 'paused')
        void resumeDownload(key)
    }
  }
  pollSoon(100)
}

/** A waiting backend download to place `to` in the queue (0: next to start). */
async function placeInQueue(key: string, to: number): Promise<void> {
  const job = downloads.get(key)
  const id = backendIdOf(key)
  if (!job || !id || job.phase !== 'queued')
    return
  mirror(job, await backendCall<BackendJob>(`/${id}/move`, 'POST', { to }))
  pollSoon(50)
}
// Exported without its parameters on the line: unplugin-auto-import reads names after a comma there as exports.
export const moveDownload = placeInQueue

// ─── Kept when playhound closes (the page's own downloads) ───────────────────

/**
 * The downloads this page saves itself (the Android app, a folder outside the
 * library: the backend keeps its own list, server/downloads.mjs) are kept in
 * localStorage, their folder in IndexedDB, so the list and how far each got
 * come back after a restart.
 *
 * Going on from the middle needs the part file to hold what came: Chromium
 * puts what a writable is given into the file only when it closes, so a pause
 * or a kept failure closes it, and Resume opens it again keeping its data
 * (`reopenPart`). A download playhound closed on while it ran goes on from
 * what reached the disk: the part's own size, checked again on Resume.
 * Android's folders write from empty only: what was kept is listed with its
 * amount, and Start over fetches it again.
 */
interface KeptJob {
  key: string
  title: string
  topicTitle?: string
  topicId?: number
  topicImage?: string
  url?: string
  creator?: string
  tags?: readonly unknown[]
  folder: string
  phase: JobPhase
  written: number
  total: number | null
  ranges: boolean
  resumable: boolean
  error?: string
  saved?: string
  startedAt: number
  endedAt?: number
  activeMs: number
  source: StreamSource
  link?: DownloadRequest['link']
  scripts: PostScript[]
  library: boolean
  /** Its scripts were written and its names chosen: going on needs nothing more of the post. */
  names: JobContext['names']
  part: string | null
  /** Every file written for it (the part included), to remove if it is discarded. */
  files: string[]
  head: DownloadHead | null
}

const handleKey = (key: string) => `download-job:${key}`
/** The jobs whose folder is in IndexedDB, to take out once they leave the list. */
const handlesKept = new Set<string>()

/** Whether a part file can be opened again keeping what it holds (Chromium can; Android writes from empty). */
function canReopen() {
  return !isAndroidApp
}

/** Close the part file, so Chromium puts what came into it: a pause or a failure that keeps it. */
async function closePart(ctx: JobContext) {
  const writer = ctx.writer
  ctx.writer = null
  await writer?.close().catch(() => {})
}

/** The part file opened again where it stops, at `offset` or its own size if that is less. */
async function reopenPart(dir: FileSystemDirectoryHandle, part: string, offset: number) {
  const handle = await dir.getFileHandle(part) as any
  const size: number = (await handle.getFile()).size
  const at = Math.min(offset, size)
  const stream = await handle.createWritable({ keepExistingData: true })
  await stream.truncate(at)
  await stream.seek(at)
  return { writer: stream.getWriter() as WritableStreamDefaultWriter<Uint8Array>, at }
}

/**
 * The same video and quality, from the link asked for again: for a resume
 * whose proxy address died with a restart. The item by its title, else by its
 * size (a folder share whose order changed), else by its place; the source by
 * label and height, else by size.
 */
async function sourceFromLink(link: NonNullable<DownloadRequest['link']>, old: StreamSource): Promise<StreamSource> {
  const { resolveStream } = await import('~/composables/useStreams')
  const r = await resolveStream(link.url)
  const size = old.size
  const item = (link.itemTitle ? r.items.find(it => it.title === link.itemTitle) : undefined)
    ?? (size ? r.items.find(it => it.size === size || it.sources.some(x => x.size === size)) : undefined)
    ?? r.items[link.item ?? 0]
  const sources = item?.sources ?? []
  const fresh = sources.find(x => x.label === (link.sourceLabel ?? old.label) && x.height === (link.height ?? old.height))
    ?? (size ? sources.find(x => x.size === size) : undefined)
    ?? sources[0]
  if (!fresh)
    throw new Error('The link no longer has this video')
  return { ...fresh, size: fresh.size ?? size }
}

/** The link a job's key names ("https://gofile.io/d/abc#0": the link, and the video's place in it). */
function linkFromKey(key: string, source?: StreamSource): DownloadRequest['link'] {
  const m = /^(https?:\/\/.+)#(\d+)$/.exec(key)
  if (m)
    return { url: m[1], item: Number(m[2]), sourceLabel: source?.label, height: source?.height }
  return /^https?:\/\//.test(key) ? { url: key, sourceLabel: source?.label, height: source?.height } : undefined
}

/**
 * The post's scripts by their file names, for a download listed again or
 * imported whose scripts are not beside it: the forum is read by the
 * EroScripts page, which sets this. In the order asked; undefined for one the
 * post no longer has.
 */
type PostScriptFetcher = (topicId: number, filenames: string[]) => Promise<(File | undefined)[]>
let postScriptFetcher: PostScriptFetcher | null = null
export function setPostScriptFetcher(fn: PostScriptFetcher | null) {
  postScriptFetcher = fn
}

/** The scripts from the post; null when they can't be had (no post, the forum not open, a failure). */
async function scriptsFromPost(req: DownloadRequest, filenames: string[]): Promise<(File | undefined)[] | null> {
  if (!postScriptFetcher || !req.topicId || !filenames.length)
    return null
  try {
    return await postScriptFetcher(req.topicId, filenames)
  }
  catch {
    return null
  }
}

/** A download listed again or imported with its names: the scripts that are not beside the video come again from the post. */
async function ensureScripts(job: DownloadJob, ctx: JobContext) {
  if (!ctx.restored || !ctx.names || !ctx.dir || !ctx.names.scripts.length)
    return
  const dir = ctx.dir
  const missing: number[] = []
  for (const [i, sc] of ctx.names.scripts.entries()) {
    if (!await exists(dir, sc.saveAs))
      missing.push(i)
  }
  if (!missing.length)
    return
  const got = await scriptsFromPost(ctx.req, missing.map(i => ctx.req.scripts[i]?.filename ?? ctx.names!.scripts[i].saveAs))
  let wrote = 0
  for (const [n, i] of missing.entries()) {
    const file = got?.[n]
    if (!file)
      continue
    const name = ctx.names.scripts[i].saveAs
    await writeFile(dir, name, file)
    if (!ctx.written.includes(name))
      ctx.written.push(name)
    wrote++
  }
  if (wrote < missing.length)
    job.note = `${missing.length - wrote} of its scripts could not be fetched from the post${postScriptFetcher ? '' : ' (open EroScripts once, then Start over to get them)'}. The video goes on without them.`
}

function keptOf(job: DownloadJob, ctx: JobContext): KeptJob {
  const r = ctx.req
  return {
    key: job.key,
    title: job.title,
    topicTitle: r.topicTitle,
    topicId: r.topicId,
    topicImage: r.topicImage,
    url: r.url,
    creator: r.creator,
    tags: r.tags,
    folder: job.folder,
    phase: job.phase,
    // While it runs, what went to the part file in order (on disk once it closes).
    written: isActive(job) ? job.written : ctx.offset || job.written,
    total: job.total,
    ranges: job.ranges,
    resumable: job.resumable,
    error: job.error,
    saved: job.saved,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    activeMs: job.activeMs,
    source: { label: ctx.source.label, height: ctx.source.height, size: ctx.source.size, kind: ctx.source.kind, url: ctx.source.url, ...(ctx.source.save ? { save: ctx.source.save } : {}) },
    link: r.link,
    scripts: r.scripts,
    library: ctx.library,
    names: ctx.names,
    // The backend's part file is "<name>.part" beside the video.
    part: ctx.part ?? (ctx.backend && ctx.names && job.phase !== 'done' ? backendParts.get(job.key) ?? `${ctx.names.video}.part` : null),
    files: ctx.written,
    head: ctx.head,
  }
}

/** Whether this tab keeps the page's own list: one tab does, or two would write the same part files. */
let keepsList = true

function writeKept() {
  if (!keepsList)
    return
  const list: KeptJob[] = []
  const keys = new Set<string>()
  for (const [key, job] of downloads) {
    const ctx = contexts.get(key)
    if (!ctx || ctx.backend || backendIds.has(key))
      continue
    list.push(keptOf(job, ctx))
    keys.add(key)
    if (ctx.dir && !handlesKept.has(key)) {
      handlesKept.add(key)
      void handleDb.set(handleKey(key), ctx.dir).catch(() => handlesKept.delete(key))
    }
  }
  for (const key of [...handlesKept]) {
    if (!keys.has(key)) {
      handlesKept.delete(key)
      void handleDb.del(handleKey(key)).catch(() => {})
    }
  }
  try {
    const text = JSON.stringify(list)
    if (localStorage.getItem(KEYS.downloadJobs.key) !== text)
      localStorage.setItem(KEYS.downloadJobs.key, text)
  }
  catch {}
}

let keepTimer: ReturnType<typeof setTimeout> | null = null
/** Keep the list: at most once a second, or `now`. */
function keepJobs(now = false) {
  if (now) {
    if (keepTimer)
      clearTimeout(keepTimer)
    keepTimer = null
    writeKept()
    return
  }
  keepTimer ??= setTimeout(() => {
    keepTimer = null
    writeKept()
  }, 1000)
}

const fmt = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.max(0, Math.round(b / 1024 ** 2))} MB`)

/**
 * One kept or imported download put on the list. A running or waiting one
 * comes back paused where it got to; one that never started comes back paused
 * too, its scripts to come from the post. Its folder: the library's own again
 * (it may be found anew), else the one kept in IndexedDB, else, for an
 * import, the one Resume asks for. Its address is asked again from the link
 * before it goes on. Null when it could not be listed.
 */
async function listKept(k: KeptJob, imported: boolean): Promise<DownloadJob | null> {
  if (!k?.key || !k.source || downloads.has(k.key))
    return null
  let dir: FileSystemDirectoryHandle | undefined
  if (!k.library && !imported) {
    dir = await handleDb.get(handleKey(k.key)).catch(() => undefined) as FileSystemDirectoryHandle | undefined
    if (dir && isAndroidApp)
      dir = (await import('~/lib/android/folders')).reviveTree(dir) as unknown as FileSystemDirectoryHandle
    if (dir)
      handlesKept.add(k.key)
  }
  const link = k.link ?? linkFromKey(k.key, k.source)
  const started = !!k.names
  const req: DownloadRequest = {
    key: k.key,
    title: k.title,
    source: k.source,
    scripts: k.scripts ?? [],
    // Not fetched yet: from the post (the ones it no longer has are left out).
    fetchScripts: async () => {
      const got = await scriptsFromPost(req, req.scripts.map(x => x.filename))
      if (!got) {
        req.scripts = []
        const listed = downloads.get(k.key)
        if (listed)
          listed.note = `Its scripts could not be fetched from the post${postScriptFetcher ? '' : ' (open EroScripts once, then Start over to get them)'}. The video goes on without them.`
        return []
      }
      req.scripts = req.scripts.filter((_, i) => got[i])
      return got.filter((f): f is File => !!f)
    },
    tags: k.tags,
    url: k.url,
    creator: k.creator,
    topicId: k.topicId,
    topicTitle: k.topicTitle,
    topicImage: k.topicImage,
    link,
    refreshSource: link ? () => sourceFromLink(link, k.source) : undefined,
  }
  const ctx: JobContext = {
    req,
    source: k.source,
    abort: new AbortController(),
    stop: null,
    dir: dir ?? null,
    library: !!k.library,
    files: started ? [] : null,
    names: k.names,
    part: k.part,
    writer: null,
    // Removed when it's cancelled: from a list made elsewhere, only its part file, never scripts that may be a finished video's.
    written: imported ? (k.files ?? []).filter(f => f === k.part) : k.files ?? [],
    head: k.head,
    offset: k.written || 0,
    runs: 0,
    backend: null,
    restored: true,
    staleSource: k.phase !== 'done',
  }
  const job = reactive<DownloadJob>({
    key: k.key,
    title: k.title,
    topicTitle: k.topicTitle,
    postUrl: postUrlOf(k),
    folder: k.folder,
    phase: k.phase,
    received: k.written || 0,
    total: k.total,
    written: k.written || 0,
    resumedFrom: 0,
    speed: 0,
    threads: [],
    pieces: [],
    ranges: !!k.ranges,
    route: null,
    resumable: !!k.resumable,
    error: k.error,
    saved: k.saved,
    startedAt: k.startedAt || Date.now(),
    endedAt: k.endedAt,
    activeMs: k.activeMs || 0,
    cancel: () => cancelDownload(k.key),
    pause: () => pauseDownload(k.key),
  }) as DownloadJob
  const goesOn = isActive(k) || k.phase === 'paused' || imported
  const amount = `${fmt(job.written)}${job.total ? ` of ${fmt(job.total)}` : ''}`
  if (k.phase === 'done') {
    job.received = job.total ?? job.written
  }
  else if (!k.library && !dir && !imported && started) {
    job.phase = 'error'
    job.resumable = false
    job.retryable = false
    job.error = 'The folder it was saving to is no longer known. Download it again from the post.'
  }
  else if (!canReopen() && k.part && job.written > 0 && (goesOn || k.resumable)) {
    job.phase = 'error'
    job.resumable = false
    job.error = `Stopped at ${amount} when playhound closed. Android can't go on writing a file from the middle, so Start over fetches it again`
  }
  else if (goesOn) {
    job.phase = 'paused'
    job.resumable = true
    job.error = undefined
    job.endedAt ??= Date.now()
    if (isActive(k) && started)
      job.note = 'playhound closed while this was saving: Resume goes on from what reached the disk.'
  }
  if (!started && job.phase === 'paused') {
    job.written = job.received = 0
    ctx.offset = 0
  }
  downloads.set(k.key, job)
  requests.set(k.key, req)
  contexts.set(k.key, ctx)
  return job
}

/**
 * The page's own downloads as they were when playhound closed: finished ones
 * listed, paused and failed ones as they were, a running, waiting or not yet
 * started one paused where it got to. Resolves to how many came back.
 */
export async function restoreBrowserJobs(): Promise<number> {
  let list: KeptJob[] = []
  try {
    list = JSON.parse(localStorage.getItem(KEYS.downloadJobs.key) ?? '[]')
  }
  catch {}
  if (!Array.isArray(list))
    return 0
  let count = 0
  for (const k of list) {
    const job = await listKept(k, false)
    if (!job)
      continue
    count++
    // What the part file holds, when the folder can be read without asking: the amount on the card.
    const ctx = contexts.get(k.key)!
    if (ctx.dir && ctx.part && job.phase === 'paused') {
      void partSize(ctx.dir, ctx.part).then((size) => {
        if (size === null || job.phase !== 'paused')
          return
        ctx.offset = Math.min(ctx.offset, size)
        job.written = job.received = ctx.offset
      })
    }
  }
  if (count)
    keepJobs()
  return count
}

/** An export of the list (`exportDownloads`), the kept list itself, or the list an earlier build exported. */
interface OldExport {
  job: { key: string, title: string, topicTitle?: string, folder?: string, phase: JobPhase, received?: number, total?: number | null, written?: number, resumable?: boolean, startedAt?: number, endedAt?: number, activeMs?: number, ranges?: boolean }
  request: { key: string, title: string, source: StreamSource, scripts?: PostScript[], tags?: readonly unknown[], url?: string, creator?: string, topicId?: number, topicTitle?: string, topicImage?: string, link?: DownloadRequest['link'] }
  context?: { dir?: { name?: string } | null, library?: boolean, names?: { video: string, scripts: { filename?: string, saveAs: string }[] } | null, part?: string | null, offset?: number }
}

function fromOldExport(e: OldExport): KeptJob | null {
  const j = e?.job
  const r = e?.request
  if (!j?.key || !r?.source)
    return null
  const c = e.context ?? {}
  const names = c.names ? { video: c.names.video, scripts: (c.names.scripts ?? []).map(x => ({ saveAs: x.saveAs })) } : null
  return {
    key: j.key,
    title: j.title ?? r.title,
    topicTitle: j.topicTitle ?? r.topicTitle,
    topicId: r.topicId,
    topicImage: r.topicImage,
    url: r.url,
    creator: r.creator,
    tags: r.tags,
    folder: j.folder || c.dir?.name || '',
    phase: j.phase,
    written: c.offset ?? j.written ?? 0,
    total: j.total ?? r.source.size ?? null,
    ranges: !!j.ranges,
    resumable: !!j.resumable,
    startedAt: j.startedAt ?? Date.now(),
    endedAt: j.endedAt,
    activeMs: j.activeMs ?? 0,
    source: r.source,
    link: r.link,
    scripts: r.scripts ?? [],
    library: !!c.library,
    names,
    part: c.part ?? null,
    files: names ? [...names.scripts.map(x => x.saveAs), ...(c.part ? [c.part] : [])] : [],
    head: null,
  }
}

/**
 * Put an exported list on this one: this page's export (`exportDownloads`),
 * the kept list as it is, or the list an earlier build kept in memory
 * ({ exportedAt, jobs: [{ job, request, context }] }). Every one comes in
 * paused; a finished one is left out when its file is there (and when that
 * can't be told). Keys already listed are left out. One with a part file goes
 * on from what the file holds on disk, the scripts that are not beside it come
 * again from the post, and its address is asked again from its link. Into the
 * library's folder when it was saved there; else Resume asks for the folder.
 * Call it from a click: the library's folder may need its permission asked.
 */
export async function importDownloads(data: unknown): Promise<{ added: number, skipped: number }> {
  const raw: unknown[] = Array.isArray(data) ? data : Array.isArray((data as any)?.jobs) ? (data as any).jobs : []
  const list = raw.map(x => ((x as any)?.job && (x as any)?.request ? fromOldExport(x as OldExport) : x as KeptJob))
  let added = 0
  let skipped = 0
  let lib: FileSystemDirectoryHandle | null | undefined
  const library = async () => (lib === undefined ? (lib = await useLibraryStore().writableFolder().catch(() => null) ?? null) : lib)
  for (const k of list) {
    if (!k?.key || !k.source || downloads.has(k.key)) {
      skipped++
      continue
    }
    const dir = k.library ? await library() : null
    if (k.phase === 'done') {
      const name = k.saved ?? k.names?.video
      if (!dir || !name || await exists(dir, name)) {
        skipped++
        continue
      }
      // Finished, but its file is not there: fetched again.
      k.names = null
      k.part = null
      k.files = []
      k.written = 0
    }
    // Finished since the list was made: its video is there and its part file gone.
    else if (dir && k.names?.video && await exists(dir, k.names.video) && !(k.part && await exists(dir, k.part))) {
      skipped++
      continue
    }
    // What the part file holds on disk, not what was counted: that may be more than reached it.
    // A ".keep" beside it (what Chromium held, saved) counts when it holds more: the backend takes it over.
    if (dir && k.part) {
      const [part, keep] = await Promise.all([partSize(dir, k.part), partSize(dir, `${k.part}.keep`)])
      k.written = Math.max(part ?? 0, keep ?? 0)
    }
    else if (k.library && k.part) {
      k.written = 0
    }
    const job = await listKept({ ...k, phase: k.phase === 'done' ? 'paused' : k.phase }, true)
    if (!job) {
      skipped++
      continue
    }
    if (dir)
      job.folder = dir.name
    added++
  }
  if (added)
    keepJobs(true)
  return { added, skipped }
}

/** The whole list, for `importDownloads` elsewhere or after a reinstall: this page's own downloads and the backend's. */
export function exportDownloads(): { exportedAt: string, version: 2, jobs: KeptJob[] } {
  const jobs: KeptJob[] = []
  for (const [key, job] of downloads) {
    const ctx = contexts.get(key)
    if (ctx) {
      jobs.push(keptOf(job, ctx))
      continue
    }
    // Listed from the backend after a reload: what its meta says.
    const meta = backendMeta.get(key)
    if (!meta)
      continue
    const video = job.saved ?? backendNames.get(key) ?? job.title
    jobs.push({
      key,
      title: job.title,
      topicTitle: meta.topicTitle,
      topicId: meta.topicId,
      topicImage: meta.topicImage,
      url: meta.url,
      creator: meta.creator,
      tags: meta.tags,
      folder: job.folder,
      phase: job.phase,
      written: job.written,
      total: job.total,
      ranges: job.ranges,
      resumable: job.resumable,
      error: job.error,
      saved: job.saved,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      activeMs: job.activeMs,
      source: { label: '', height: 0, size: job.total, kind: 'file', url: '' },
      link: linkFromKey(key),
      scripts: [],
      library: meta.library,
      names: { video, scripts: meta.files.map(saveAs => ({ saveAs })) },
      part: job.phase === 'done' ? null : backendParts.get(key) ?? `${video}.part`,
      files: [...meta.files],
      head: null,
    })
  }
  return { exportedAt: new Date().toISOString(), version: 2, jobs }
}

/** A part file's size, when its folder may be read without asking; null when it can't be told. */
async function partSize(dir: FileSystemDirectoryHandle, part: string): Promise<number | null> {
  try {
    if ('queryPermission' in dir && await (dir as any).queryPermission({ mode: 'read' }) !== 'granted')
      return null
    return (await (await dir.getFileHandle(part)).getFile()).size
  }
  catch (e: any) {
    return e?.name === 'NotFoundError' ? 0 : null
  }
}

/** Start a restored download over: the video fetched again, the scripts beside it kept. */
function startOver(job: DownloadJob, ctx: JobContext): Promise<DownloadJob> {
  const part = ctx.part
  if (part) {
    void ctx.dir?.removeEntry(part).catch(() => {})
    ctx.written = ctx.written.filter(n => n !== part)
  }
  ctx.part = null
  ctx.offset = 0
  ctx.head = null
  ctx.writer = null
  job.written = 0
  job.received = 0
  job.note = undefined
  return runJob(job, ctx)
}

watch(downloads, () => keepJobs(), { deep: true })
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', (e) => {
    if (e.persisted)
      return
    keepJobs(true)
    // Best effort, as the page goes: each running one paused, which closes its part file so what came reaches the disk.
    for (const [key, job] of downloads) {
      const ctx = contexts.get(key)
      if (ctx && !ctx.backend && isActive(job) && canReopen()) {
        ctx.stop = 'pause'
        ctx.abort.abort()
      }
    }
  })
}
if (import.meta.env.MODE !== 'test') {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    keepsList = false
    // Held for as long as this page is open; another tab waits its turn.
    void navigator.locks.request('playhound-downloads', async () => {
      keepsList = true
      await restoreBrowserJobs()
      return new Promise<never>(() => {})
    })
  }
  else {
    void restoreBrowserJobs()
  }
}
