import type { ScriptSummary } from '~/lib/idb'
import type { VideoEntry } from '~/stores/libraryStore'
import { useLocalStorage } from '@vueuse/core'
import { computed, ref, shallowRef } from 'vue'
import { parseFunscriptContent } from '~/lib/funscriptParser'
import { summaryDb } from '~/lib/idb'
import { pickWeighted, preferenceScore } from '~/lib/insights'
import { sameKindAs } from '~/lib/mediaFiles'
import { KEYS } from '~/lib/persist'
import { meanSpeedToIntensity } from '~/lib/scriptIntensity'
import { useAudioStore } from '~/stores/audio'
import { useLibraryStore } from '~/stores/libraryStore'
import { useQueueStore } from '~/stores/queueStore'
import { useStatsStore } from '~/stores/statsStore'
import { analyseActions, analysisKey } from './useScriptAnalysis'

/** How many candidates to consider before picking, so it does not become a loop. */
const SHORTLIST = 5

/** How many of the last played videos the director avoids repeating. */
const RECENT_AVOID = 20

/** Analyse at most this many scripts at once during a library sweep. */
const SWEEP_CONCURRENCY = 3

// Shared so the toggle and the sweep progress read the same state everywhere.
const userEnabled = useLocalStorage('ph:director.enabled', false)
/**
 * Set while a programme runs: the intensity it wants right now. It turns the
 * director on for the duration without touching the user's own switch, so
 * nothing has to be put back afterwards, and it lets the pick follow the plan
 * even when the script (not the plan) is what is writing session intensity.
 */
const steer = ref<number | null>(null)
/**
 * Also set by a programme, while it plays whole videos from playlists: the
 * videos (by name) the phase in progress may pick from. Null for any. With
 * no `steer` (a shuffled programme) the pick is at random among them.
 */
const only = shallowRef<ReadonlySet<string> | null>(null)
/**
 * Also set by a programme, while it plays whole videos: the videos (by name)
 * never to pick (its never-use list). Unlike `only` it works on the whole
 * library too, and it does not turn the director on by itself.
 */
const avoid = shallowRef<ReadonlySet<string> | null>(null)
const enabled = computed({
  get: () => userEnabled.value || steer.value !== null || only.value !== null,
  set: (v: boolean) => { userEnabled.value = v },
})
/**
 * Within the shortlist, lean towards videos that have gone well before (see
 * preferenceScore in lib/insights). Off by default: it narrows what you see.
 */
const prefer = useLocalStorage(KEYS.directorPrefer.key, false)
/**
 * Pick from the videos without a script too, as often as their share of the
 * library. Not while a programme steers: its pace needs a script.
 */
const unscripted = useLocalStorage(KEYS.directorUnscripted.key, false)
const sweeping = ref(false)
const sweepDone = ref(0)
const sweepTotal = ref(0)
const summaries = ref<Record<string, ScriptSummary>>({})
let loaded = false

/**
 * Picks what to play next by matching a script's shape to where the session
 * currently is — gentle scripts while it is building, busier ones at the peak —
 * instead of shuffling blindly.
 *
 * Summaries are cached in IndexedDB, so a library only has to be analysed once,
 * and anything not yet analysed simply does not compete rather than blocking.
 */
export function useAutoDirector() {
  const library = useLibraryStore()
  const audio = useAudioStore()
  const queue = useQueueStore()

  async function ensureLoaded() {
    if (loaded)
      return
    try {
      summaries.value = await summaryDb.all()
    }
    catch {
      summaries.value = {}
    }
    loaded = true
  }

  /** Analyse one entry's primary script and cache the result. */
  async function summarise(entry: VideoEntry): Promise<ScriptSummary | null> {
    const match = entry.scriptMatches.find(m => !m.isAlt) ?? entry.scriptMatches[0]
    if (!match)
      return null

    const cached = summaries.value[entry.name]
    if (cached)
      return cached

    try {
      const text = await match.file.text()
      const parsed = parseFunscriptContent(text, match.file.name, entry.name)
      const axis = parsed.axes.find(a => a.channel === 'L0') ?? parsed.axes[0]
      if (!axis || axis.actions.length < 4)
        return null

      const a = analyseActions(
        axis.actions,
        analysisKey(match.file.name, axis.channel, axis.actions.length),
      )
      const summary: ScriptSummary = {
        meanSpeed: a.meanSpeed,
        meanSpm: a.meanSpm,
        peakSpeed: a.peakSpeed,
        durationMs: a.durationMs,
        actionCount: axis.actions.length,
      }
      summaries.value[entry.name] = summary
      void summaryDb.set(entry.name, summary)
      return summary
    }
    catch {
      return null
    }
  }

  /** Analyse the whole library in the background, a few at a time. */
  async function sweep(onProgress?: (done: number, total: number) => void) {
    if (sweeping.value)
      return
    await ensureLoaded()

    const todo = library.videos.filter(v => v.hasScript && !summaries.value[v.name])
    sweeping.value = true
    sweepTotal.value = todo.length
    sweepDone.value = 0

    try {
      for (let i = 0; i < todo.length; i += SWEEP_CONCURRENCY) {
        if (!sweeping.value)
          break
        await Promise.all(todo.slice(i, i + SWEEP_CONCURRENCY).map(summarise))
        sweepDone.value = Math.min(todo.length, i + SWEEP_CONCURRENCY)
        onProgress?.(sweepDone.value, todo.length)
        // Yield so the sweep never blocks playback or the UI.
        await new Promise(r => setTimeout(r, 0))
      }
    }
    finally {
      sweeping.value = false
    }
  }

  function cancelSweep() {
    sweeping.value = false
  }

  /**
   * Choose the next video whose shape best fits the current session intensity.
   * Picks at random from a shortlist rather than always the single best match,
   * so a session does not become deterministic.
   */
  function pickNext(exclude?: string): VideoEntry | null {
    const target = steer.value ?? audio.intensity.value
    // Matching on pace alone keeps landing on the same few videos over a long
    // session, so leave out what played recently while there is anything else.
    const recent = new Set(queue.history.slice(-RECENT_AVOID).map(q => q.entry.name))
    const freshest = (list: VideoEntry[]) => {
      const fresh = list.filter(v => !recent.has(v.name))
      return fresh.length ? fresh : list
    }
    let pool: VideoEntry[]
    const allowed = only.value
    const never = avoid.value
    if (allowed) {
      // A programme's playlists: only theirs, the one playing again before
      // anything else. Shuffled, or none of them analysed yet, any of them.
      const inPool = library.videos.filter(v => v.hasScript && allowed.has(v.name) && !never?.has(v.name))
      const others = sameKindAs(inPool.filter(v => v.name !== exclude), exclude)
      const choice = freshest(others.length ? others : inPool)
      pool = choice.filter(v => summaries.value[v.name])
      if (steer.value === null || !pool.length)
        return choice[Math.floor(Math.random() * choice.length)] ?? null
    }
    else {
      // Stay with what is playing: videos after a video, audio after audio.
      const loose = unscripted.value && steer.value === null
      pool = freshest(sameKindAs(library.videos.filter(v =>
        v.name !== exclude && !never?.has(v.name) && (v.hasScript ? summaries.value[v.name] : loose),
      ), exclude))
      if (loose) {
        // One without a script has no pace to match: it comes up by chance, the others by pace.
        const drawn = pool[Math.floor(Math.random() * pool.length)]
        if (drawn && !drawn.hasScript)
          return drawn
        pool = pool.filter(v => v.hasScript)
      }
    }
    if (!pool.length)
      return null

    const scored = pool
      .map((v) => {
        const s = summaries.value[v.name]
        return { v, delta: Math.abs(meanSpeedToIntensity(s.meanSpeed) - target) }
      })
      .sort((a, b) => a.delta - b.delta)
      .slice(0, SHORTLIST)

    if (prefer.value) {
      const stats = useStatsStore()
      return pickWeighted(scored, s => preferenceScore(stats.stats[s.v.name]), Math.random())?.v ?? null
    }
    return scored[Math.floor(Math.random() * scored.length)]?.v ?? null
  }

  /** How many library videos the director can currently choose between. */
  function readyCount(): number {
    return library.videos.filter(v => v.hasScript && summaries.value[v.name]).length
  }

  void ensureLoaded()

  return {
    enabled,
    userEnabled,
    prefer,
    unscripted,
    steer,
    only,
    avoid,
    sweeping,
    sweepDone,
    sweepTotal,
    summaries,
    summarise,
    sweep,
    cancelSweep,
    pickNext,
    readyCount,
  }
}
