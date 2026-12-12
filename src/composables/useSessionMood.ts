import type { CustomMood, Mood, MoodId, MoodStyle, MoveKind } from '~/lib/sessionMoods'
import { useLocalStorage } from '@vueuse/core'
import { computed, effectScope, ref, watch } from 'vue'
import { KEYS } from '~/lib/persist'
import { cleanCustomMoods, cleanMoodName, cleanMoodStyle, customAsMood, MAX_CUSTOM_MOODS, MOODS, newCustomMood, styleOf } from '~/lib/sessionMoods'
import { useAudioStore } from '~/stores/audio'
import { useMotionStore } from '~/stores/motionStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useSessionEngine } from './useSessionEngine'
import { toast } from './useToast'

/**
 * The moods the user made (lib/sessionMoods), cleaned on every read: from
 * this window's storage, another window's change, or a restored backup.
 */
export const customMoods = useLocalStorage<CustomMood[]>(KEYS.motionMoods.key, [], {
  serializer: {
    read: (v) => {
      try {
        return cleanCustomMoods(JSON.parse(v))
      }
      catch {
        return []
      }
    },
    write: v => JSON.stringify(v),
  },
})

/** The mood the session source moves in (lib/sessionMoods); Balanced is the plain mapping. */
export const sessionMood = useLocalStorage<MoodId>(KEYS.motionMood.key, 'balanced')

/** Every mood the picker shows: the presets, then the user's own. */
export const allMoods = computed<Mood[]>(() => [...MOODS, ...customMoods.value.map(customAsMood)])

const known = (id: unknown) => typeof id === 'string' && allMoods.value.some(m => m.id === id)

// A mood that is gone (deleted, here or in another window) leaves Balanced
// picked, the plain mapping, and so does anything unreadable. While it ran,
// the session source carries on in Balanced: never faster than the mood was
// allowed to be.
if (!known(sessionMood.value))
  sessionMood.value = 'balanced'
effectScope(true).run(() => {
  watch([sessionMood, customMoods], () => {
    if (!known(sessionMood.value))
      sessionMood.value = 'balanced'
  })
})

/** How the picked mood moves, for the motion engine each frame: null for the plain mapping. */
export const sessionStyle = computed<MoodStyle | null>(() => styleOf(sessionMood.value, customMoods.value))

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

  const mood = computed<Mood>(() => allMoods.value.find(m => m.id === sessionMood.value) ?? MOODS[0])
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

  // ─── The user's own moods ───────────────────────────────────────────────────

  /**
   * A new mood of the user's, picked: a copy of the mood `from` (a preset or
   * one of theirs) or, without one, from scratch. Null when there are as
   * many as can be kept.
   */
  function createMood(from?: MoodId): CustomMood | null {
    if (customMoods.value.length >= MAX_CUSTOM_MOODS)
      return null
    const src = from ? allMoods.value.find(m => m.id === from) : undefined
    const made = newCustomMood(src ? { ...src, style: styleOf(src.id, customMoods.value) } : null, allMoods.value.map(m => m.label))
    customMoods.value = [...customMoods.value, made]
    sessionMood.value = made.id
    return made
  }

  /** Change one of the user's moods. Whatever comes in is cleaned, as a load would. */
  function updateMood(id: string, patch: { label?: string, icon?: string, style?: MoodStyle }) {
    customMoods.value = cleanCustomMoods(customMoods.value.map(m => m.id === id
      ? {
          ...m,
          ...(patch.label !== undefined ? { label: cleanMoodName(patch.label) } : {}),
          ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
          ...(patch.style ? { style: cleanMoodStyle(patch.style, m.style) } : {}),
        }
      : m))
  }

  /**
   * Delete one of the user's moods. If it was picked, Balanced is now (and
   * keeps the device moving if it was). Returns what Undo needs.
   */
  function removeMood(id: string): { mood: CustomMood, index: number, picked: boolean } | null {
    const index = customMoods.value.findIndex(m => m.id === id)
    if (index < 0)
      return null
    const removed = { mood: customMoods.value[index], index, picked: sessionMood.value === id }
    customMoods.value = customMoods.value.filter(m => m.id !== id)
    if (removed.picked)
      sessionMood.value = 'balanced'
    return removed
  }

  /** Undo a delete: the mood comes back where it was, picked again if it had been. */
  function restoreMood(r: { mood: CustomMood, index: number, picked: boolean }) {
    if (customMoods.value.some(m => m.id === r.mood.id) || customMoods.value.length >= MAX_CUSTOM_MOODS)
      return
    const next = customMoods.value.slice()
    next.splice(Math.min(r.index, next.length), 0, r.mood)
    customMoods.value = cleanCustomMoods(next)
    if (r.picked)
      sessionMood.value = r.mood.id
  }

  return {
    mood,
    moodId: sessionMood,
    all: allMoods,
    custom: customMoods,
    running,
    doing: moodDoing,
    start,
    stop,
    toggle,
    createMood,
    updateMood,
    removeMood,
    restoreMood,
  }
}
