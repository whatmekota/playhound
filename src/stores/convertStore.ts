import type { VideoEntry } from './libraryStore'
import type { FfmpegStatus } from '~/lib/browserApi'
/**
 * Converting videos that can't play here (WMV, AVI, MPEG-2, HEVC the
 * graphics card can't decode) to H.264 MP4, in the desktop app, with
 * ffmpeg (desktop/ffmpeg.mjs). One at a time, in the background; the
 * dialog (ConvertModal) shows the queue.
 *
 * Each converted file takes the original's name with .mp4, so its scripts
 * still pair with it, and the original goes to the Recycle Bin. What
 * playhound keeps by the video's name goes with it (stores/videoRename), and
 * a video that is playing is let go of for the swap and picked up again.
 */
import { defineStore } from 'pinia'
import { computed, reactive, ref, toRaw } from 'vue'
import { toast } from '~/composables/useToast'
import { desktop, rememberPath } from '~/lib/browserApi'
import { codecNotes, noteFor } from '~/lib/codecNotes'
import { plural } from '~/lib/entryInfo'
import { mayLeave } from '~/lib/leaveGuard'
import { thumbFailed } from '~/lib/thumbs'
import { useLibraryStore } from './libraryStore'
import { usePlaybackStore } from './playbackStore'
import { carryVideoData } from './videoRename'

export type ConvertState = 'waiting' | 'converting' | 'done' | 'failed' | 'stopped'

export interface ConvertJob {
  entry: VideoEntry
  /** Its file name when it was added (a converted entry takes the new one). */
  name: string
  /** What it is ("WMV", "HEVC"), when known. */
  short: string | null
  state: ConvertState
  /** 0–1 while converting; null when ffmpeg can't tell. */
  fraction: number | null
  /** Times real time. */
  speed: number | null
  /** The converted file's name. */
  newName?: string
  /** Why it failed, or what to know about one that worked. */
  note?: string
}

const sameEntry = (a: VideoEntry | null | undefined, b: VideoEntry) => !!a && toRaw(a) === toRaw(b)

const message = (err: unknown) => (err as Error)?.message ?? String(err)

export const useConvertStore = defineStore('convert', () => {
  const library = useLibraryStore()
  const playback = usePlaybackStore()
  const api = desktop?.convert ?? null

  /** The desktop app can convert (2.3.4 and newer). */
  const available = !!api
  const ffmpeg = ref<FfmpegStatus | null>(null)
  const fetching = ref(false)
  const jobs = ref<ConvertJob[]>([])
  const running = ref(false)
  /** The dialog is open. */
  const open = ref(false)
  /** Looking through the library for videos that can't play. */
  const scan = reactive({ running: false, done: 0, total: 0 })
  let stopScan = false
  /** Stop was pressed: nothing more starts. Set from outside the loop that reads it. */
  const halt = { now: false }

  api?.onProgress((_path, fraction, speed) => {
    const job = jobs.value.find(j => j.state === 'converting')
    if (job) {
      job.fraction = fraction
      job.speed = speed
    }
  })

  const waiting = computed(() => jobs.value.filter(j => j.state === 'waiting'))
  const current = computed(() => jobs.value.find(j => j.state === 'converting') ?? null)
  const doneCount = computed(() => jobs.value.filter(j => j.state === 'done').length)

  /** Whether this video can be converted from here: a video file in a library folder, in the desktop app. */
  function canConvert(entry: VideoEntry | null | undefined): entry is VideoEntry {
    return available && !!entry && entry.kind !== 'audio' && library.canChangeFiles(entry) && !!library.diskPathOfFile(entry.file)
  }

  const queued = (e: VideoEntry) => jobs.value.some(j => sameEntry(j.entry, e) && (j.state === 'waiting' || j.state === 'converting'))

  function add(entries: readonly VideoEntry[]) {
    for (const e of entries) {
      if (canConvert(e) && !queued(e))
        jobs.value.push({ entry: e, name: e.name, short: codecNotes.get(e.name)?.short ?? null, state: 'waiting', fraction: null, speed: null })
    }
  }

  async function refresh() {
    if (api)
      ffmpeg.value = await api.status().catch(() => null)
  }

  /** Fetch the official ffmpeg build (on the user's say-so). */
  async function getFfmpeg(): Promise<boolean> {
    if (!api)
      return false
    fetching.value = true
    try {
      const r = await api.install()
      if ('error' in r)
        throw new Error(r.error)
      ffmpeg.value = r
      toast.success('ffmpeg is ready', { detail: r.version ?? undefined, icon: 'i-carbon-checkmark' })
      return true
    }
    catch (err) {
      toast.error('Could not get ffmpeg', { detail: message(err) })
      return false
    }
    finally {
      fetching.value = false
    }
  }

  /** The dialog, with these videos added to the queue (to start from there). */
  function openFor(entries: readonly VideoEntry[]) {
    add(entries)
    open.value = true
    void refresh()
  }

  /**
   * The dialog, after looking through the library for videos that can't
   * play here. A video with a thumbnail plays, so only the others are read:
   * the start of each file, which says what is in it.
   */
  async function openScan() {
    open.value = true
    void refresh()
    if (scan.running)
      return
    const todo = library.videos.filter(e => canConvert(e) && !e.thumbnailUrl && !queued(e))
    Object.assign(scan, { running: true, done: 0, total: todo.length })
    stopScan = false
    try {
      for (const e of todo) {
        if (stopScan)
          break
        let note = codecNotes.get(e.name)
        if (note === undefined) {
          note = await noteFor(e.file)
          codecNotes.set(e.name, note)
        }
        if (note && !queued(e))
          add([e])
        scan.done++
      }
    }
    finally {
      scan.running = false
    }
  }

  function remove(job: ConvertJob) {
    if (job.state !== 'converting')
      jobs.value = jobs.value.filter(j => j !== job)
  }

  function fail(job: ConvertJob, why: string) {
    job.state = 'failed'
    job.note = why
  }

  /** Convert one; the job says how it went. */
  async function runOne(job: ConvertJob) {
    const entry = job.entry
    const path = canConvert(entry) ? library.diskPathOfFile(entry.file) : ''
    if (!api || !path)
      return fail(job, 'playhound can\'t find this file on disk any more')
    // Its folder, to read the new file through afterwards.
    const spot = await library.handleOf(entry.file)
    job.state = 'converting'
    job.fraction = 0
    const r = await api.run(path)
    if (r.error !== undefined) {
      if (r.code === 'cancelled') {
        job.state = 'stopped'
        return
      }
      return fail(job, r.error)
    }

    // A file in use may refuse to move: one that plays is let go of for the swap.
    const playing = sameEntry(playback.currentEntry, entry)
    if (playing && !await mayLeave('Swap in the converted video')) {
      await api.discard(path)
      job.state = 'stopped'
      job.note = 'Not swapped in, for your unsaved script edits'
      return
    }
    const was = playing ? playback.releaseCurrent() : null
    const done = await api.finish(path)
    if (done.name === undefined) {
      if (was)
        await playback.reopen(was)
      return fail(job, done.error)
    }

    job.newName = done.name
    job.state = 'done'
    job.fraction = 1
    for (const n of [job.name, done.name]) {
      thumbFailed.delete(n)
      codecNotes.delete(n)
    }
    let file: File | null = null
    try {
      if (spot) {
        file = await (await spot.dir.getFileHandle(done.name)).getFile()
        rememberPath(file, spot.path.replace(/[^/]*$/, done.name))
      }
    }
    catch {}

    if (done.keptOriginal) {
      // Both are there now; the folder's watching (or a rescan) brings the new one in.
      job.note = `The original couldn't go to the Recycle Bin (${done.error || 'it said no'}), so the converted copy is “${done.name}” beside it.`
      if (was)
        await playback.reopen(was)
      return
    }
    await carryVideoData(job.name, done.name)
    if (file) {
      // What the library knew of the old file's picture doesn't hold for the new one.
      entry.width = undefined
      entry.height = undefined
      entry.thumbnailUrl = null
      await library.filesChanged(new Map([[toRaw(entry).file, file]]), entry)
      if (was)
        await playback.reopen(was)
    }
  }

  /** Convert everything waiting, one by one (fetching ffmpeg first, from the dialog's button that says so). */
  async function start() {
    if (running.value || !api || !waiting.value.length)
      return
    if (!ffmpeg.value?.installed)
      await refresh()
    if (!ffmpeg.value?.installed && !await getFfmpeg())
      return
    running.value = true
    halt.now = false
    let ok = 0
    const failed: ConvertJob[] = []
    try {
      for (let job = waiting.value[0]; job && !halt.now; job = waiting.value[0]) {
        try {
          await runOne(job)
        }
        catch (err) {
          fail(job, message(err))
        }
        if (job.state === 'done')
          ok++
        else if (job.state === 'failed')
          failed.push(job)
      }
    }
    finally {
      running.value = false
      if (halt.now) {
        for (const j of waiting.value)
          j.state = 'stopped'
      }
    }
    const show = { label: 'Show', run: () => (open.value = true) }
    if (failed.length) {
      toast.warn(ok ? `Converted ${ok} of ${plural(ok + failed.length, 'video')}` : 'Could not convert', {
        detail: failed.map(j => `${j.name}: ${j.note}`).join('\n'),
        wrap: true,
        duration: 12_000,
        action: show,
        key: 'convert',
      })
    }
    else if (ok) {
      toast.success(`Converted ${plural(ok, 'video')}`, { detail: 'The originals are in the Recycle Bin.', icon: 'i-carbon-checkmark', action: open.value ? undefined : show, key: 'convert' })
    }
  }

  /** Stop: the one converting is thrown away, the rest stay as they are. */
  function stop() {
    halt.now = true
    stopScan = true
    api?.cancel()
  }

  /** Close the dialog: what is converting carries on; what was only picked is let go. */
  function close() {
    open.value = false
    stopScan = true
    if (running.value) {
      toast('Converting in the background', { icon: 'i-carbon-renew', action: { label: 'Show', run: () => (open.value = true) }, key: 'convert' })
      return
    }
    jobs.value = []
  }

  return { available, ffmpeg, fetching, jobs, running, open, scan, waiting, current, doneCount, canConvert, refresh, getFfmpeg, openFor, openScan, remove, start, stop, close }
})
