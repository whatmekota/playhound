import type { VideoEntry } from './libraryStore'
import type { Clip, ClipRunState } from '~/lib/clips'
import { useLocalStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { toast } from '~/composables/useToast'
import { clipCue, newRun, runClipId, settleRun, stepRun, withShuffle } from '~/lib/clips'
import { plural } from '~/lib/entryInfo'
import { KEYS } from '~/lib/persist'
import { useClipStore } from './clipStore'
import { useLibraryStore } from './libraryStore'
import { usePlaybackStore } from './playbackStore'
import { usePlayerStore } from './playerStore'

/**
 * Playing clips.
 *
 * One clip plays its video from the clip's start with the A–B loop set to it
 * and on, so it repeats until you do something else.
 *
 * A run (Play all, Play list) plays clips back to back: each from its start
 * to its end, then a cut to the next, whether that is another video or
 * another stretch of the same one. While it runs it owns Next and Previous
 * (a PlaybackTakeover), and the A–B markers show the clip playing, with the
 * loop off; switch the loop on and the run stays on that clip until it is
 * switched off again.
 *
 * It never fights the user. Play something else and the run ends; seek well
 * outside the clip and it steps aside (no more cuts) until Next or Previous
 * brings it back.
 */

/** "Previous" restarts the clip when you are this far into it, as it restarts a video. */
const PREV_RESTART_AFTER = 3
/** Cut on a timer when this close to the end: time updates come only a few times a second. */
const PRECISE_SEC = 0.6
/** Waiting longer than this for a clip's start to be reached gives up waiting. */
const SWITCH_TIMEOUT_MS = 10_000

export interface ClipPrefs {
  /** The list the Clips view shows: a list id, or null for all clips. */
  list: string | null
  shuffle: boolean
  repeat: boolean
}

export const useClipRunStore = defineStore('clipRun', () => {
  const clips = useClipStore()
  const library = useLibraryStore()
  const playback = usePlaybackStore()
  const player = usePlayerStore()

  const prefs = useLocalStorage<ClipPrefs>(KEYS.clipsView.key, { list: null, shuffle: false, repeat: false }, { mergeDefaults: true })

  const run = shallowRef<ClipRunState | null>(null)
  /** What the run plays: "All clips" or the list's name. */
  const label = ref('')
  /** The list it plays, or null for all clips. */
  const listId = ref<string | null>(null)
  /** The user sought away from the clip: no cuts until Next or Previous. */
  const aside = ref(false)

  let switchingSince = 0
  let selfLoad = false
  let lastT = 0
  let cutTimer: ReturnType<typeof setTimeout> | null = null

  const entryByName = computed(() => new Map(library.videos.map(v => [v.name, v])))

  /** The library video a clip is from, or null when it isn't in the library. */
  function entryOf(clip: Clip): VideoEntry | null {
    return entryByName.value.get(clip.videoName) ?? null
  }

  function playable(id: string): boolean {
    const c = clips.byId.get(id)
    return !!c && !!entryOf(c)
  }

  const active = computed(() => !!run.value)
  const currentId = computed(() => (run.value ? runClipId(run.value) ?? null : null))
  const current = computed(() => (currentId.value ? clips.byId.get(currentId.value) ?? null : null))

  /** Where the run is among the clips it can play: "Clip 3 of 12". */
  const position = computed(() => {
    const s = run.value
    if (!s)
      return { at: 0, of: 0 }
    let at = 0
    let of = 0
    s.order.forEach((id, i) => {
      if (!playable(id))
        return
      of++
      if (i <= s.index)
        at++
    })
    return { at, of }
  })

  function clearCutTimer() {
    if (cutTimer !== null) {
      clearTimeout(cutTimer)
      cutTimer = null
    }
  }

  /** The loop end used for a clip: one at the very end would never be reached before the video ends. */
  function loopEndFor(clip: Clip) {
    return player.videoDuration > 1 ? Math.min(clip.end, player.videoDuration - 0.25) : clip.end
  }

  /** Show a clip's range with the A–B markers, the loop on or off. */
  function markClip(clip: Clip, loop: boolean) {
    player.setLoopStart(clip.start)
    player.setLoopEnd(loopEndFor(clip))
    player.loopEnabled = loop
  }

  // ─── One clip ───────────────────────────────────────────────────────────────

  /** Play one clip on repeat: its video from the clip's start, the A–B loop on it. */
  async function playOne(clip: Clip): Promise<boolean> {
    const entry = entryOf(clip)
    if (!entry) {
      toast('That video is not in the library', { detail: clip.videoName, icon: 'i-carbon-unlink', key: 'clip-missing' })
      return false
    }
    stop()
    await playback.playAt(entry, clip.start)
    // Kept unsaved script edits and stayed, or something else started meanwhile.
    if (playback.currentEntry?.name !== entry.name)
      return false
    markClip(clip, true)
    return true
  }

  /**
   * Loop a clip of the video that is playing (the Bookmarks panel): the A–B
   * loop set to it and on, the playhead at its start.
   */
  function loopHere(clip: Clip) {
    stop()
    markClip(clip, true)
    playback.seek(clip.start)
  }

  // ─── Runs ───────────────────────────────────────────────────────────────────

  async function playAt(state: ClipRunState): Promise<boolean> {
    clearCutTimer()
    const clip = clips.byId.get(runClipId(state) ?? '')
    const entry = clip ? entryOf(clip) : null
    if (!clip || !entry)
      return false
    run.value = state
    aside.value = false
    switchingSince = performance.now()
    lastT = player.currentTime
    // Ours until the load is done: playAt awaits (the unsaved-edits check)
    // before it loads, so the track changes after this call returns.
    selfLoad = true
    try {
      await playback.playAt(entry, clip.start)
    }
    finally {
      selfLoad = false
    }
    // Pressed Next again meanwhile: that one's in charge now.
    if (run.value !== state)
      return false
    // Kept unsaved script edits and stayed, or played something else meanwhile.
    if (playback.currentEntry?.name !== entry.name) {
      stop()
      return false
    }
    markClip(clip, false)
    return true
  }

  function takeOver() {
    playback.setTakeover({ label: 'Clips', next, prev })
  }

  /**
   * Play clips back to back, from `first` when given. Shuffle and repeat are
   * the ones last used unless given.
   */
  async function start(ids: string[], o: { label: string, listId?: string | null, first?: string, shuffle?: boolean, repeat?: boolean }): Promise<boolean> {
    const shuffle = o.shuffle ?? prefs.value.shuffle
    const repeat = o.repeat ?? prefs.value.repeat
    const state = settleRun(newRun(ids, { shuffle, repeat, first: o.first }), playable)
    if (!state) {
      toast('Nothing here can play', { detail: 'The videos of these clips are not in the library', icon: 'i-carbon-unlink', key: 'clip-run' })
      return false
    }
    label.value = o.label
    listId.value = o.listId ?? null
    if (shuffle !== prefs.value.shuffle)
      prefs.value = { ...prefs.value, shuffle }
    takeOver()
    const ok = await playAt(state)
    if (ok) {
      const n = position.value.of
      toast(`Playing ${plural(n, 'clip')}`, {
        detail: [o.label, shuffle && 'shuffled', repeat && 'on repeat'].filter(Boolean).join(' · '),
        icon: 'i-carbon-cut',
        key: 'clip-run',
        action: { label: 'Stop', run: () => stop() },
      })
    }
    return ok
  }

  async function next(): Promise<boolean> {
    const s = run.value
    if (!s)
      return false
    const n = stepRun(s, 1, playable)
    if (!n) {
      finish()
      return false
    }
    return playAt(n)
  }

  async function prev(): Promise<boolean> {
    const s = run.value
    if (!s)
      return false
    const clip = current.value
    // Off the clip, or a few seconds into it: back to its start.
    const onIt = !!clip && playback.currentEntry?.name === clip.videoName
    if (clip && onIt && (aside.value || player.currentTime - clip.start > PREV_RESTART_AFTER))
      return playAt(s)
    const p = stepRun(s, -1, playable)
    return p ? playAt(p) : playAt(s)
  }

  /** The last clip ended with repeat off. */
  function finish() {
    playback.pause()
    stop()
    toast('That was the last clip', { detail: label.value, icon: 'i-carbon-cut', key: 'clip-run' })
  }

  /** End the run. The video carries on where it is. */
  function stop() {
    clearCutTimer()
    const clip = current.value
    run.value = null
    aside.value = false
    switchingSince = 0
    if (playback.takeover?.label === 'Clips')
      playback.setTakeover(null)
    // The markers were ours: take them away unless the user has used them since.
    if (clip && !player.loopEnabled && player.loopStart === clip.start && player.loopEnd === loopEndFor(clip))
      player.clearLoop()
  }

  function setShuffle(on: boolean) {
    prefs.value = { ...prefs.value, shuffle: on }
    if (run.value)
      run.value = withShuffle(run.value, on)
  }

  function setRepeat(on: boolean) {
    prefs.value = { ...prefs.value, repeat: on }
    if (run.value)
      run.value = { ...run.value, repeat: on }
  }

  // ─── Following the clip ─────────────────────────────────────────────────────

  watch(() => player.currentTime, (t) => {
    const s = run.value
    const clip = current.value
    if (!s || !clip || aside.value)
      return
    const prevT = lastT
    lastT = t
    const cue = clipCue(clip, prevT, t, switchingSince > 0)
    if (cue === 'switching') {
      if (performance.now() - switchingSince > SWITCH_TIMEOUT_MS)
        switchingSince = 0
      return
    }
    switchingSince = 0
    if (cue === 'away') {
      // Sought away from the clip: the video is the user's until Next or Previous.
      aside.value = true
      clearCutTimer()
      return
    }
    // The loop switched on: stay on this clip until it is switched off.
    if (player.loopEnabled)
      return
    if (cue === 'end') {
      clearCutTimer()
      void next()
      return
    }
    const left = clip.end - t
    if (left < PRECISE_SEC && player.isPlaying) {
      clearCutTimer()
      cutTimer = setTimeout(() => {
        cutTimer = null
        if (run.value === s && !aside.value && !switchingSince && player.isPlaying && !player.loopEnabled)
          void next()
      }, Math.max(0, (left / Math.max(0.1, player.playbackSpeed)) * 1000))
    }
  })

  // Sync, so our own loads can be told apart from the user's.
  watch(() => playback.trackSeq, () => {
    // Something else was played: the run ends, and it plays as it would have.
    if (run.value && !selfLoad)
      stop()
  }, { flush: 'sync' })

  // Paused: no cut on a timer while nothing moves.
  watch(() => player.isPlaying, (on) => {
    if (!on)
      clearCutTimer()
  })

  return {
    prefs,
    run,
    label,
    listId,
    aside,
    active,
    currentId,
    current,
    position,
    entryOf,
    playable,
    playOne,
    loopHere,
    start,
    next,
    prev,
    stop,
    setShuffle,
    setRepeat,
  }
})
