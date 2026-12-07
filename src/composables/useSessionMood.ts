import type { MoodId, MoveKind } from '~/lib/sessionMoods'
import { useLocalStorage } from '@vueuse/core'
import { computed, effectScope, ref, watch } from 'vue'
import { KEYS } from '~/lib/persist'
import { isMoodId, moodById } from '~/lib/sessionMoods'
import { useAudioStore } from '~/stores/audio'
import { useMotionStore } from '~/stores/motionStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useSessionEngine } from './useSessionEngine'
import { toast } from './useToast'

/** The mood the session source moves in (lib/sessionMoods); Balanced is the plain mapping. */
export const sessionMood = useLocalStorage<MoodId>(KEYS.motionMood.key, 'balanced')
if (!isMoodId(sessionMood.value))
  sessionMood.value = 'balanced'

/** What the mood is doing right now, written by the motion engine; null while no mood shapes the motion. */
export const moodDoing = ref<MoveKind | null>(null)

/** The session under the mood is one we started, and keeps going until stopped. */
let ownSession = false
/** The binaural beat before our session moved it, put back afterwards. */
let beatBefore: number | null = null
let wired = false

/**
 * "No script? Let playhound move it": the session motion source in a mood,
 * started and stopped in one go, for watching anything (a video without a
 * script, nothing at all, a web page). It needs a session to follow, so if
 * none is running (Binaural's, or a programme's arc) it starts one of its
 * own, without the tone, and starts it again each time it ends. A playing
 * script still leads, as with every generated source.
 */
export function useSessionMood() {
  const motion = useMotionStore()
  const audio = useAudioStore()
  const safety = useSafetyStore()
  const engine = useSessionEngine()

  const mood = computed(() => moodById(sessionMood.value))
  const running = computed(() => motion.enabled && motion.source === 'session')

  function endOwnSession() {
    if (ownSession && engine.isRunning())
      engine.stopSession()
    // Without the tone, the session only moved the beat setting; put it back.
    if (ownSession && beatBefore !== null && !audio.isPlaying.value)
      audio.beatDelta.value = beatBefore
    ownSession = false
    beatBefore = null
  }

  function wire() {
    if (wired)
      return
    wired = true
    engine.on('sessionEnd', () => {
      // Through a panic too: resuming carries on where it was.
      if (ownSession && (running.value || safety.panicked))
        engine.startSession()
      else
        endOwnSession()
    })
    effectScope(true).run(() => {
      // Stopped some other way (the panel, the gamepad, the idle stop,
      // another source): our session goes too. Not a panic: resume restores.
      watch(running, (on) => {
        if (!on && !safety.panicked)
          endOwnSession()
      })
      // The cover lifted with everything left stopped (after the app lock).
      watch(() => safety.panicked, (p) => {
        if (!p && !running.value)
          endOwnSession()
      })
    })
  }

  function start(id?: MoodId) {
    if (id)
      sessionMood.value = id
    if (safety.panicked) {
      toast.warn('Panic is on', { detail: 'Resume first, then let playhound move it.', key: 'mood' })
      return
    }
    // The user starting a mood is a Start: plugins a stop held may move again.
    motion.allowPlugins()
    wire()
    motion.source = 'session'
    if (!audio.sessionActive.value) {
      beatBefore = audio.beatDelta.value
      engine.startSession()
      ownSession = true
    }
    motion.enabled = true
  }

  function stop() {
    // A Stop like any other: plugins stay off until the user starts again.
    motion.stopMotion()
    endOwnSession()
  }

  /** Start, or stop; with a mood, switch to it if another is running. */
  function toggle(id?: MoodId) {
    if (running.value && (!id || id === sessionMood.value))
      stop()
    else
      start(id)
  }

  return { mood, moodId: sessionMood, running, doing: moodDoing, start, stop, toggle }
}
