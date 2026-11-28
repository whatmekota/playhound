import type { Directive } from 'vue'
/**
 * Thumbnails, durations and saved metadata for library entries — everything
 * about a video that is slow to learn.
 *
 * Lives here rather than in the library view so the queue, the dock, playlists
 * and the up-next strip can ask for a picture whether or not the library has
 * ever been opened.
 *
 * Decoding a frame means spinning up a <video> element per file, which is the
 * expensive part, so it goes through a small worker pool:
 *
 * - newest request first, so whatever just scrolled into view wins over what
 *   scrolled past a second ago
 * - "lazy" requests (on-screen cards) can be dropped again with `thumbsFor`
 *   once they leave the screen, so a fast fling through thousands of videos
 *   does not leave thousands of decodes behind it
 * - cache hits never touch the pool: an IndexedDB read is cheap
 */
import type { TileAction } from '~/lib/audioTile'
import type { VideoEntry } from '~/stores/libraryStore'
import { useLocalStorage } from '@vueuse/core'
import { reactive, shallowReactive, toRaw } from 'vue'
import { isAndroidApp } from '~/lib/android/detect'
import { isNativeMediaUrl } from '~/lib/android/nativeFile'
import { fileSource, findCover } from '~/lib/audioCover'
import { tileActions, tileColumns, tileHeat, tileHue } from '~/lib/audioTile'
import { hottestMoment } from '~/lib/hotMoment'
import { metaDb, thumbDb, videoMetaDb } from '~/lib/idb'
import { KEYS } from '~/lib/persist'
import { isVrVideo } from '~/lib/tags'
import { frameLayout, looksVrFrame, oneEyeRect } from '~/lib/vrFormat'

const THUMB_W = 320
const THUMB_H = 180
/** Marks a VR video's thumbnail as one eye: those cached before both halves showed are made again. */
const oneEyeKey = (e: VideoEntry) => `eye1:${e.name}`
/** The same for top-bottom VR, whose one eye is the top half (2.2.8): those cut the old way are made again. */
const topEyeKey = (e: VideoEntry) => `eye-tb:${e.name}`
const isTopBottom = (e: VideoEntry) => !!(e.width && e.height) && frameLayout(e.name, e.width!, e.height!, true) === 'tb'

/**
 * A scripted video's picture comes from the hottest moment of its script
 * (lib/hotMoment) rather than near the start. Each thumbnail remembers which
 * it was taken for, so switching this retakes the scripted ones.
 */
export const thumbsHot = useLocalStorage(KEYS.thumbsHot.key, true)
type ThumbFrom = 'hot' | 'early'
const fromKey = (e: VideoEntry) => `thumbFrom:${e.name}`
/** A video with a script; an audio file's picture is its cover or the script drawn. */
const scriptedVideo = (e: VideoEntry) => e.hasScript && e.kind !== 'audio' && !e.remote
const wantFrom = (e: VideoEntry): ThumbFrom => (thumbsHot.value && scriptedVideo(e) ? 'hot' : 'early')
/**
 * Pictures shown while a new one is taken: cached for the other setting, or
 * before there was one. They count as missing, so they are decoded again.
 */
const stale = new Set<string>()
const hasThumb = (e: VideoEntry) => !!e.thumbnailUrl && !stale.has(e.name)
/**
 * Concurrent frame decodes. More than this starves playback of the decoder.
 * On a phone, one: every decode is a <video> with its own buffers, and
 * memory is what gets the WebView's renderer killed.
 */
const WORKERS = isAndroidApp ? 1 : 2
/** Files probed for their length at once (a <video> each, metadata only). */
const DURATION_BATCH = isAndroidApp ? 2 : 6
/** A file that never reports `seeked` (broken index, odd codec) gives up after this. */
const DECODE_TIMEOUT_MS = 15_000

/** Names being decoded right now, for skeleton shimmer. */
export const thumbBusy = shallowReactive(new Set<string>())
/** Names the browser could not decode, so cards show a placeholder instead of retrying forever. */
export const thumbFailed = shallowReactive(new Set<string>())

/** Resolve on the next idle slice (or after `timeout` ms, whichever is first). */
export function whenIdle(timeout = 500): Promise<void> {
  return new Promise((resolve) => {
    if ('requestIdleCallback' in window)
      window.requestIdleCallback(() => resolve(), { timeout })
    else
      setTimeout(resolve, 16)
  })
}

// ─── Thumbnails ────────────────────────────────────────────────────────────────

interface Job {
  /** The entry's name for its thumbnail; clipFrameKey for a clip's frame. */
  key: string
  entry: VideoEntry
  lazy: boolean
  run: () => Promise<void>
  resolve: () => void
}

const waiting: Job[] = []
const inflight = new Map<string, Promise<void>>()
let active = 0

function pump() {
  while (active < WORKERS && waiting.length) {
    // LIFO: the most recent request is the one the user is looking at.
    const job = waiting.pop()!
    active++
    thumbBusy.add(job.key)
    job.run()
      .finally(() => {
        active--
        thumbBusy.delete(job.key)
        inflight.delete(job.key)
        job.resolve()
        pump()
      })
  }
}

function coverRect(sw: number, sh: number, eye: { sx: number, sy: number, sw: number, sh: number } | null = null) {
  // Crop to 16:9 instead of stretching, so portrait clips stay in proportion.
  // VR shows one eye (oneEyeRect), not both and the seam between them.
  const ox = eye?.sx ?? 0
  const oy = eye?.sy ?? 0
  if (eye) {
    sw = eye.sw
    sh = eye.sh
  }
  const target = THUMB_W / THUMB_H
  if (!sw || !sh)
    return { sx: ox, sy: oy, sw, sh }
  if (sw / sh > target) {
    const w = sh * target
    return { sx: ox + (sw - w) / 2, sy: oy, sw: w, sh }
  }
  const h = sw / target
  return { sx: ox, sy: oy + (sh - h) / 2, sw, sh: h }
}

/** Seconds into the video of its script's hottest moment, or null to take the usual early frame. */
async function hotSecondsOf(entry: VideoEntry): Promise<number | null> {
  if (wantFrom(entry) !== 'hot')
    return null
  const main = entry.scriptMatches.find(m => !m.isAlt) ?? entry.scriptMatches[0]
  if (!main)
    return null
  try {
    const ms = hottestMoment(tileActions(await main.file.text()))
    return ms === null ? null : ms / 1000
  }
  catch {
    return null
  }
}

async function decodeFrame(entry: VideoEntry): Promise<void> {
  return decodeFrameAt(entry, await hotSecondsOf(entry))
}

async function decodeFrameAt(entry: VideoEntry, hotSec: number | null): Promise<void> {
  // The script's hottest moment; otherwise skip cold opens and title cards,
  // but stay early enough to be representative.
  const g = await grabFrame(entry, d => (hotSec !== null && hotSec < d - 1 ? hotSec : Math.min(d * 0.12, 60)))
  entry.thumbnailUrl = g.dataUrl
  stale.delete(entry.name)
  void thumbDb.set(entry.name, g.dataUrl).catch(() => {})
  if (scriptedVideo(entry))
    void metaDb.set(fromKey(entry), wantFrom(entry)).catch(() => {})
  if (g.oneEye)
    void metaDb.set(oneEyeKey(entry), 1).catch(() => {})
  if (g.topEye)
    void metaDb.set(topEyeKey(entry), 1).catch(() => {})
}

interface Grab {
  dataUrl: string
  /** Drawn from one eye of a VR frame. */
  oneEye: boolean
  /** …the top one of a top-bottom frame. */
  topEye: boolean
}

/**
 * One frame of a video as a small 16:9 JPEG (one eye of a VR video), from
 * the moment `at` picks once the video's length is known (`fallback` when it
 * never is). Learns the length on the way.
 */
function grabFrame(entry: VideoEntry, at: (duration: number) => number, fallback = 1): Promise<Grab> {
  const url = URL.createObjectURL(entry.file)
  const video = document.createElement('video')
  video.preload = 'auto'
  video.muted = true
  video.playsInline = true

  return new Promise<Grab>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (err?: unknown, grab?: Grab) => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      video.pause()
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
      if (err || !grab)
        reject(err ?? new Error('no frame'))
      else
        resolve(grab)
    }
    timer = setTimeout(() => done(new Error('decode timeout')), DECODE_TIMEOUT_MS)
    // The Android app streams library files from another origin (its media
    // server, with CORS): drawing the frame needs a CORS request.
    if (isNativeMediaUrl(url))
      video.crossOrigin = 'anonymous'

    video.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(video.duration)) {
        setDuration(entry, video.duration)
        video.currentTime = at(video.duration)
      }
      else {
        video.currentTime = fallback
      }
    }, { once: true })
    // `seeked` can fire before the new frame is actually decoded, and a detached
    // element then draws as solid black. Wait for the frame to be presented
    // when the browser can say so, with a short fallback when it cannot.
    video.addEventListener('seeked', () => {
      const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }
      if (typeof v.requestVideoFrameCallback === 'function') {
        let drawn = false
        const draw = () => {
          if (!drawn) {
            drawn = true
            capture()
          }
        }
        v.requestVideoFrameCallback(draw)
        setTimeout(draw, 400)
      }
      else {
        setTimeout(capture, 120)
      }
    }, { once: true })
    function capture() {
      try {
        const c = document.createElement('canvas')
        c.width = THUMB_W
        c.height = THUMB_H
        const vw = video.videoWidth
        const vh = video.videoHeight
        // Sound but no picture: a codec this browser can't decode (HEVC
        // without the graphics card's decoder, MPEG-4 Part 2, ProRes). A
        // failure, so the card shows the crossed-out camera and its codec,
        // not a black frame.
        if (!vw || !vh) {
          done(new Error('no picture'))
          return
        }
        const oneEye = isVrVideo(entry) || looksVrFrame(entry.name, vw, vh)
        const eye = oneEye ? oneEyeRect(entry.name, vw, vh, true) : null
        const r = coverRect(vw, vh, eye)
        c.getContext('2d')!.drawImage(video, r.sx, r.sy, r.sw, r.sh, 0, 0, THUMB_W, THUMB_H)
        done(undefined, { dataUrl: c.toDataURL('image/jpeg', 0.72), oneEye, topEye: oneEye && eye!.sh < vh })
      }
      catch (err) {
        done(err)
      }
    }
    video.addEventListener('error', () => done(new Error('decode error')), { once: true })
    video.src = url
  })
}

// ─── Audio files ───────────────────────────────────────────────────────────────
// No frame to grab: the cover embedded in the file when there is one, else a
// tile drawn from the script (see audioTile.ts).

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob)
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('bad cover'))
    img.src = url
  }).finally(() => URL.revokeObjectURL(url)) as Promise<HTMLImageElement>
}

/** A square cover in a 16:9 card: itself in the middle, a blurred copy behind. */
function drawCover(g: CanvasRenderingContext2D, img: HTMLImageElement) {
  const iw = img.naturalWidth || 1
  const ih = img.naturalHeight || 1
  const fill = Math.max(THUMB_W / iw, THUMB_H / ih)
  g.save()
  g.filter = 'blur(14px) brightness(0.55)'
  g.drawImage(img, (THUMB_W - iw * fill) / 2 - 20, (THUMB_H - ih * fill) / 2 - 20, iw * fill + 40, ih * fill + 40)
  g.restore()
  const fit = Math.min(THUMB_W / iw, THUMB_H / ih)
  const w = iw * fit
  const h = ih * fit
  g.drawImage(img, (THUMB_W - w) / 2, (THUMB_H - h) / 2, w, h)
}

/** The script, drawn: a stroke line and a speed band on the track's own colour. */
function drawScriptTile(g: CanvasRenderingContext2D, name: string, actions: TileAction[], durationMs?: number) {
  const hue = tileHue(name)
  const bg = g.createLinearGradient(0, 0, THUMB_W, THUMB_H)
  bg.addColorStop(0, `hsl(${hue} 45% 18%)`)
  bg.addColorStop(1, `hsl(${(hue + 40) % 360} 55% 9%)`)
  g.fillStyle = bg
  g.fillRect(0, 0, THUMB_W, THUMB_H)
  const cols = THUMB_W / 2
  const { pos, speed } = tileColumns(actions, cols, durationMs)
  const band = 14
  for (let c = 0; c < cols; c++) {
    if (speed[c] < 2)
      continue
    g.fillStyle = tileHeat(speed[c])
    g.fillRect(c * 2, THUMB_H - band, 2.5, band)
  }
  const top = 22
  const h = THUMB_H - band - top - 16
  g.lineWidth = 1.6
  g.lineJoin = 'round'
  g.strokeStyle = `hsl(${hue} 90% 82% / 0.85)`
  g.beginPath()
  let pen = false
  for (let c = 0; c < cols; c++) {
    const p = pos[c]
    if (Number.isNaN(p)) {
      pen = false
      continue
    }
    const x = c * 2 + 1
    const y = top + h * (1 - p / 100)
    if (pen)
      g.lineTo(x, y)
    else
      g.moveTo(x, y)
    pen = true
  }
  g.stroke()
}

async function audioThumb(entry: VideoEntry): Promise<void> {
  void ensureDuration(entry)
  const c = document.createElement('canvas')
  c.width = THUMB_W
  c.height = THUMB_H
  const g = c.getContext('2d')!
  const art = await findCover(fileSource(entry.file))
  let drawn = false
  if (art) {
    try {
      drawCover(g, await loadImage(new Blob([art.data as BlobPart], { type: art.mime })))
      drawn = true
    }
    catch {
      // A picture the browser cannot read: draw the script instead.
    }
  }
  if (!drawn) {
    const main = entry.scriptMatches.find(m => !m.isAlt) ?? entry.scriptMatches[0]
    const actions = main ? tileActions(await main.file.text().catch(() => '')) : []
    drawScriptTile(g, entry.name, actions, entry.duration ? entry.duration * 1000 : undefined)
  }
  const dataUrl = c.toDataURL('image/jpeg', 0.8)
  entry.thumbnailUrl = dataUrl
  void thumbDb.set(entry.name, dataUrl).catch(() => {})
}

async function fromCache(entry: VideoEntry): Promise<boolean> {
  try {
    const cached = await thumbDb.get(entry.name)
    if (cached && isVrVideo(entry) && !await metaDb.get(oneEyeKey(entry)))
      return false
    if (cached && isTopBottom(entry) && !await metaDb.get(topEyeKey(entry)))
      return false
    // Taken for the other setting (or before there was one): shown until
    // the new one is ready.
    if (cached && scriptedVideo(entry) && ((await metaDb.get<ThumbFrom>(fromKey(entry))) ?? 'early') !== wantFrom(entry)) {
      entry.thumbnailUrl ??= cached
      stale.add(entry.name)
      return false
    }
    if (cached) {
      entry.thumbnailUrl = cached
      return true
    }
  }
  catch {
    // storage unavailable — fall through and decode
  }
  return false
}

/** Take an entry's picture: a frame, or for sound a cover or a tile. */
function takeThumb(entry: VideoEntry): Promise<void> {
  return (entry.kind === 'audio' ? audioThumb(entry) : decodeFrame(entry))
    .catch(() => void thumbFailed.add(entry.name))
}

/**
 * Make sure `entry.thumbnailUrl` is set: from the cache if possible, otherwise
 * by decoding a frame. Safe to call repeatedly; concurrent calls share one job.
 *
 * `lazy` marks a request that only matters while the card is on screen, so
 * `thumbsFor` may drop it again.
 */
export function ensureThumb(entry: VideoEntry, opts: { lazy?: boolean } = {}): Promise<void> {
  // A video from another app has no file to take a frame from: its source's picture or none.
  if (hasThumb(entry) || entry.remote || thumbFailed.has(entry.name))
    return Promise.resolve()
  const running = inflight.get(entry.name)
  if (running) {
    // An eager request upgrades a lazy one that is still waiting, so it survives scrolling.
    if (!opts.lazy) {
      const job = waiting.find(j => j.key === entry.name)
      if (job)
        job.lazy = false
    }
    return running
  }

  const p = (async () => {
    if (await fromCache(entry)) {
      inflight.delete(entry.name)
      return
    }
    await new Promise<void>((resolve) => {
      waiting.push({ key: entry.name, entry, lazy: !!opts.lazy, run: () => takeThumb(entry), resolve })
      pump()
    })
  })()
  inflight.set(entry.name, p)
  return p
}

/** Ask for many at once without waiting (queue rows, playlist covers). */
export function prefetchThumbs(entries: VideoEntry[]) {
  for (const e of entries)
    void ensureThumb(e)
}

/** What each windowed list has on screen, so one list scrolling never drops another's requests. */
const onScreen = new Map<string, VideoEntry[]>()

/**
 * "These are on screen now." Requests their thumbnails and drops any lazy
 * request for something that has scrolled away and not started decoding yet.
 *
 * `source` names the list asking (the library view and the drawer panel can
 * both be showing); an empty list withdraws that list's requests.
 */
export function thumbsFor(entries: VideoEntry[], source = 'library') {
  onScreen.set(source, entries)
  const keep = new Set<string>()
  for (const list of onScreen.values()) {
    for (const e of list)
      keep.add(e.name)
  }
  for (let i = waiting.length - 1; i >= 0; i--) {
    const job = waiting[i]
    if (job.lazy && !keep.has(job.entry.name)) {
      waiting.splice(i, 1)
      inflight.delete(job.key)
      job.resolve()
    }
  }
  // Request in reverse so the first card on screen ends up at the top of the LIFO stack.
  for (let i = entries.length - 1; i >= 0; i--)
    void ensureThumb(entries[i], { lazy: true })
}

// One observer for every lazily thumbnailed row in the app.
const lazyTargets = new WeakMap<Element, VideoEntry>()
let lazyObserver: IntersectionObserver | null = null

function observer() {
  lazyObserver ??= new IntersectionObserver((records) => {
    for (const r of records) {
      if (!r.isIntersecting)
        continue
      const entry = lazyTargets.get(r.target)
      if (entry)
        void ensureThumb(entry)
      lazyObserver!.unobserve(r.target)
      lazyTargets.delete(r.target)
    }
  }, { rootMargin: '300px 0px' })
  return lazyObserver
}

function watchLazy(el: HTMLElement, entry: VideoEntry | null | undefined) {
  if (lazyTargets.get(el) === entry)
    return
  observer().unobserve(el)
  lazyTargets.delete(el)
  if (entry && !hasThumb(entry)) {
    lazyTargets.set(el, entry)
    observer().observe(el)
  }
}

/**
 * `v-lazy-thumb="entry"` on a row's thumbnail box: asks for the picture once
 * the row comes within a screen of the viewport, so long lists (queue,
 * playlists) only decode what anyone is going to see.
 */
export const vLazyThumb: Directive<HTMLElement, VideoEntry | null | undefined> = {
  mounted: (el, b) => watchLazy(el, b.value),
  updated: (el, b) => watchLazy(el, b.value),
  unmounted: (el) => {
    lazyObserver?.unobserve(el)
    lazyTargets.delete(el)
  },
}

/** Pull every already-cached thumbnail into memory. Cheap; never decodes. */
export async function warmCachedThumbs(entries: VideoEntry[]) {
  const BATCH = 64
  const todo = entries.filter(e => !e.thumbnailUrl)
  for (let i = 0; i < todo.length; i += BATCH) {
    await Promise.all(todo.slice(i, i + BATCH).map(fromCache))
    await whenIdle(300)
  }
}

// ─── Clips ─────────────────────────────────────────────────────────────────────
// A frame at each clip's start (stores/clipStore.ts), through the same pool
// as thumbnails and cached beside them, by clip.

/** Frames at clips' starts, by clipFrameKey, once taken or read back. */
export const clipFrames = shallowReactive(new Map<string, string>())
const clipFrameFailed = new Set<string>()

/** A clip's frame changes with its start, should that ever move. */
export const clipFrameKey = (clip: { id: string, start: number }) => `clip:${clip.id}@${Math.round(clip.start * 1000)}`

/**
 * Make sure there is a frame for a clip in `clipFrames`: from the cache, or
 * taken from its video. Sound and videos from other apps have none (show
 * the video's own picture instead).
 */
export function ensureClipFrame(entry: VideoEntry, clip: { id: string, start: number }): Promise<void> {
  const key = clipFrameKey(clip)
  if (clipFrames.has(key) || clipFrameFailed.has(key) || entry.remote || entry.kind === 'audio')
    return Promise.resolve()
  const running = inflight.get(key)
  if (running)
    return running
  const p = (async () => {
    try {
      const cached = await thumbDb.get(key)
      if (cached) {
        clipFrames.set(key, cached)
        inflight.delete(key)
        return
      }
    }
    catch {}
    const run = () => grabFrame(entry, d => Math.min(clip.start, Math.max(0, d - 0.1)), clip.start)
      .then((g) => {
        clipFrames.set(key, g.dataUrl)
        void thumbDb.set(key, g.dataUrl).catch(() => {})
      })
      .catch(() => void clipFrameFailed.add(key))
    await new Promise<void>((resolve) => {
      waiting.push({ key, entry, lazy: false, run, resolve })
      pump()
    })
  })()
  inflight.set(key, p)
  return p
}

/** A clip was deleted: its frame goes too. */
export function forgetClipFrame(clip: { id: string, start: number }) {
  const key = clipFrameKey(clip)
  clipFrames.delete(key)
  void thumbDb.del(key).catch(() => {})
}

// ─── Bulk generation ───────────────────────────────────────────────────────────

/** Progress of "generate every thumbnail", for whichever view wants to show it. */
export const thumbJob = reactive({ running: false, done: 0, total: 0 })
let jobCancelled = false

/** Decode every missing thumbnail, one idle slice at a time. */
export async function generateAllThumbs(entries: VideoEntry[]) {
  if (thumbJob.running)
    return
  const todo = entries.filter(e => !hasThumb(e) && !thumbFailed.has(e.name) && !e.remote)
  if (!todo.length)
    return
  jobCancelled = false
  Object.assign(thumbJob, { running: true, done: 0, total: todo.length })
  try {
    // A couple at a time keeps both workers busy without flooding the pool,
    // which would push on-screen requests behind the whole backlog.
    for (let i = 0; i < todo.length; i += WORKERS) {
      if (jobCancelled)
        break
      await Promise.all(todo.slice(i, i + WORKERS).map(e => ensureThumb(e)))
      thumbJob.done = Math.min(todo.length, i + WORKERS)
      await whenIdle(800)
    }
  }
  finally {
    thumbJob.running = false
  }
}

export function cancelGenerateAll() {
  jobCancelled = true
}

/**
 * The hottest-moment setting changed: every scripted video's picture is
 * taken again, keeping the old one on screen meanwhile, starting with
 * whatever lists show now.
 */
export function retakeScriptedThumbs(entries: VideoEntry[]) {
  for (const e of entries) {
    if (scriptedVideo(e) && e.thumbnailUrl)
      stale.add(e.name)
  }
  for (const list of onScreen.values()) {
    for (let i = list.length - 1; i >= 0; i--)
      void ensureThumb(list[i], { lazy: true })
  }
}

// ─── Durations ─────────────────────────────────────────────────────────────────

const durationKey = (e: VideoEntry) => `dur:${e.name}|${e.file.size}|${e.file.lastModified}`
const sizeKey = (e: VideoEntry) => `dim:${e.name}|${e.file.size}|${e.file.lastModified}`

function setSize(entry: VideoEntry, w: number, h: number) {
  if (!(w > 0) || !(h > 0) || (entry.width === w && entry.height === h))
    return
  entry.width = w
  entry.height = h
  void metaDb.set(sizeKey(entry), [w, h]).catch(() => {})
}
const durInflight = new Map<string, Promise<void>>()

function setDuration(entry: VideoEntry, secs: number) {
  if (entry.duration === secs)
    return
  entry.duration = secs
  void metaDb.set(durationKey(entry), secs).catch(() => {})
}

function probeDuration(entry: VideoEntry): Promise<void> {
  const url = URL.createObjectURL(entry.file)
  const video = document.createElement('video')
  video.preload = 'metadata'
  video.muted = true
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = () => {
      clearTimeout(timer)
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
      resolve()
    }
    timer = setTimeout(done, DECODE_TIMEOUT_MS)
    video.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(video.duration))
        setDuration(entry, video.duration)
      setSize(entry, video.videoWidth, video.videoHeight)
      done()
    }, { once: true })
    video.addEventListener('error', done, { once: true })
    video.src = url
  })
}

/**
 * Make sure `entry.duration` is known. Remembered per file (name, size, mtime)
 * so sorting by length works straight away on the next visit.
 */
export function ensureDuration(entry: VideoEntry): Promise<void> {
  // A video from another app: its length is what the source said, or unknown until it plays.
  if (entry.duration !== null || entry.remote)
    return Promise.resolve()
  const running = durInflight.get(entry.name)
  if (running)
    return running
  const p = (async () => {
    try {
      const cached = await metaDb.get<number>(durationKey(entry))
      if (typeof cached === 'number' && Number.isFinite(cached)) {
        entry.duration = cached
        return
      }
    }
    catch {}
    await probeDuration(entry)
  })().finally(() => durInflight.delete(entry.name))
  durInflight.set(entry.name, p)
  return p
}

/**
 * Its length and picture size, read from the file if they aren't known yet
 * (remembered per file, like the duration). A provided video's are what its
 * source said. Sound alone has no size.
 */
export async function ensureMediaInfo(entry: VideoEntry): Promise<void> {
  if (entry.remote || entry.kind === 'audio')
    return ensureDuration(entry)
  if (entry.duration !== null && entry.width)
    return
  try {
    const cached = await metaDb.get<[number, number]>(sizeKey(entry))
    if (Array.isArray(cached))
      setSize(entry, cached[0], cached[1])
  }
  catch {}
  if (entry.duration !== null && entry.width)
    return
  if (entry.duration === null)
    await ensureDuration(entry)
  if (!entry.width)
    await probeDuration(entry)
}

/** Durations for a short list (a playlist, the queue), a few at a time. */
export async function ensureDurations(entries: VideoEntry[]) {
  const BATCH = DURATION_BATCH
  const todo = entries.filter(e => e.duration === null)
  for (let i = 0; i < todo.length; i += BATCH)
    await Promise.all(todo.slice(i, i + BATCH).map(ensureDuration))
}

let durationRun = 0
/**
 * Entries whose file gave no length when tried in the background. The
 * library keeps its entries when a folder changes, and each change starts
 * this again: a file that cannot be read should not be tried every time.
 */
const noDuration = new WeakSet<VideoEntry>()

/** Fill in every missing duration in the background. A newer call supersedes an older one. */
export async function loadDurations(entries: VideoEntry[]) {
  const run = ++durationRun
  const BATCH = DURATION_BATCH
  const todo = entries.filter(e => e.duration === null && !noDuration.has(toRaw(e)))
  for (let i = 0; i < todo.length; i += BATCH) {
    if (run !== durationRun)
      return
    await whenIdle(200)
    await Promise.all(todo.slice(i, i + BATCH).map(async (e) => {
      await ensureDuration(e)
      if (e.duration === null)
        noDuration.add(toRaw(e))
    }))
  }
}

// ─── Saved metadata ───────────────────────────────────────────────────────────

/**
 * Entries already looked up and found to have no saved info. The library
 * keeps its entries when it reads a folder again, so without this every new
 * file would look up the thousands of others once more.
 */
const noUserMeta = new WeakSet<VideoEntry>()

/** Load each entry's user-edited info (tags, rating…) from IndexedDB. */
export async function loadUserMeta(entries: VideoEntry[]) {
  const BATCH = 64
  const todo = entries.filter(e => !e.userMeta && !noUserMeta.has(toRaw(e)))
  for (let i = 0; i < todo.length; i += BATCH) {
    await Promise.all(todo.slice(i, i + BATCH).map(async (e) => {
      try {
        const stored = await videoMetaDb.get(e.name)
        if (stored)
          e.userMeta = stored
        else
          noUserMeta.add(toRaw(e))
      }
      catch {}
    }))
  }
}

let hydratedStamp = -1

/**
 * Everything a fresh library needs in the background: saved info first (smart
 * playlists filter on it), then durations. Thumbnails stay on demand.
 * Keyed on `library.loadedAt`, so calling it from several views is free.
 */
export async function hydrateLibrary(entries: VideoEntry[], stamp: number) {
  if (stamp === hydratedStamp || !entries.length)
    return
  hydratedStamp = stamp
  await loadUserMeta(entries)
  void loadDurations(entries)
}
