import type { VideoEntry } from './libraryStore'
/**
 * Scripts made from the music for many videos at once (one at a time for the
 * playing video: composables/useSoundtrack). One by one in the background;
 * the dialog (MusicScriptsModal) shows the queue. Each script is saved beside
 * its video under the video's name, never over a file that's there.
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { useAutoDirector } from '~/composables/useAutoDirector'
import { analyseSoundtrack, forgetSoundtrack, scriptFromSoundtrack, soundtrackError } from '~/composables/useSoundtrack'
import { toast } from '~/composables/useToast'
import { plural } from '~/lib/entryInfo'
import { fileExists, writeTextFile } from '~/lib/scriptFiles'
import { useLibraryStore } from './libraryStore'

export type MusicScriptState = 'waiting' | 'working' | 'done' | 'skipped' | 'failed' | 'stopped'

export interface MusicScriptJob {
  entry: VideoEntry
  state: MusicScriptState
  /** What was made, or why nothing was. */
  note?: string
}

export const useMusicScriptStore = defineStore('musicScripts', () => {
  const library = useLibraryStore()

  const jobs = ref<MusicScriptJob[]>([])
  const running = ref(false)
  const open = ref(false)
  /** Stop was pressed: nothing more is saved or starts. */
  const halt = { now: false }

  const waiting = computed(() => jobs.value.filter(j => j.state === 'waiting'))
  const settled = computed(() => jobs.value.filter(j => j.state !== 'waiting' && j.state !== 'working').length)
  const count = (s: MusicScriptState) => jobs.value.filter(j => j.state === s).length

  /** A video without a script, in a library folder a file can be saved to. */
  function canScript(e: VideoEntry): boolean {
    return !e.hasScript && library.canChangeFiles(e)
  }

  /** The dialog, with those of these videos that have no script (all of the library's by default). */
  function openFor(entries: readonly VideoEntry[] = library.videos) {
    if (!running.value)
      jobs.value = []
    const have = new Set(jobs.value.map(j => j.entry.file))
    const fresh = entries.filter(e => canScript(e) && !have.has(e.file))
    jobs.value = [...jobs.value, ...fresh.map((entry): MusicScriptJob => ({ entry, state: 'waiting' }))]
    open.value = true
  }

  function settle(job: MusicScriptJob, state: MusicScriptState, note?: string) {
    job.state = state
    job.note = note
  }

  async function runOne(job: MusicScriptJob) {
    const { entry } = job
    job.state = 'working'
    const dir = await library.writableDirOf(entry.file)
    if (!dir)
      return settle(job, 'failed', 'playhound can\'t save into this folder')
    const base = entry.file.name.replace(/\.[^.]+$/, '')
    const name = `${base}.funscript`
    if (await fileExists(dir, name))
      return settle(job, 'skipped', 'There is a script beside it already')
    const a = await analyseSoundtrack(entry.file, { durationHint: entry.duration ?? undefined })
    const why = a ? '' : soundtrackError(entry.file)
    forgetSoundtrack(entry.file)
    if (halt.now)
      return settle(job, 'stopped')
    if (!a)
      return settle(job, 'failed', why)
    const made = scriptFromSoundtrack(a, base)
    if (!made)
      return settle(job, 'skipped', 'No steady beat to follow')
    // The analysis can take a while: look again before writing.
    if (await fileExists(dir, name))
      return settle(job, 'skipped', 'There is a script beside it already')
    await writeTextFile(dir, name, made.json)
    settle(job, 'done', `${made.count.toLocaleString()} actions at ${Math.round(a.bpm)} bpm`)
  }

  async function start() {
    if (running.value || !waiting.value.length)
      return
    running.value = true
    halt.now = false
    const before = count('done')
    try {
      for (let job = waiting.value[0]; job && !halt.now; job = waiting.value[0]) {
        try {
          await runOne(job)
        }
        catch (err) {
          settle(job, 'failed', (err as Error)?.message ?? String(err))
        }
      }
    }
    finally {
      for (const j of waiting.value)
        j.state = 'stopped'
      running.value = false
    }
    const made = count('done') - before
    if (made) {
      // Into the library now, whether or not it's being watched, and ready for the director.
      await library.rescanFresh()
      void useAutoDirector().sweep()
    }
    const left = count('skipped') + count('failed')
    toast[made ? 'success' : 'warn'](made ? `${plural(made, 'script')} made from the music` : 'No scripts made', {
      detail: left ? `${plural(left, 'video')} left without one` : undefined,
      icon: 'i-carbon-music',
      action: open.value ? undefined : { label: 'Show', run: () => (open.value = true) },
      key: 'music-scripts',
    })
  }

  function stop() {
    halt.now = true
  }

  /** Close the dialog: what runs carries on; what was only picked is let go. */
  function close() {
    open.value = false
    if (running.value)
      toast('Making scripts in the background', { icon: 'i-carbon-music', action: { label: 'Show', run: () => (open.value = true) }, key: 'music-scripts' })
    else
      jobs.value = []
  }

  return { jobs, running, open, waiting, settled, canScript, openFor, start, stop, close }
})
