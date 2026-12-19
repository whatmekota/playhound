import type { EdgeVibe } from '~/lib/edging'
import { useLocalStorage } from '@vueuse/core'
/**
 * In-the-moment control over a session: the edge button and the intensity knob.
 *
 * Everything that produces stimulation reads from here — script playback, the
 * motion generator, vibrators, sound and visuals — and everything that can ask
 * for a change writes here: the keyboard, the gamepad, the phone remote, a
 * heart-rate guard, a programme. Keeping it in one small store is what lets
 * those be built independently and still agree.
 *
 * Two outputs matter to consumers:
 *
 * - `holdBack` (0–1): how much to back off right now because of an edge. 1 is
 *   "almost nothing", 0 is normal. It rises fast when an edge is called, holds
 *   through the cooldown, then eases back over the rebuild.
 * - `intensityScale` (0.1–2): the user's knob. Scripts are compressed and
 *   slowed by it, generated motion and vibration are scaled by it. Past 1
 *   it stretches a script's strokes (lib/scriptScale); everything else
 *   stays at full there.
 *
 * `effectiveIntensity` combines the two for consumers that only want one
 * number. The dynamics (rise, hold, rebuild) live in src/lib/edging.ts so they
 * can be tested without a clock.
 */
import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { createEdgeEnvelope, EDGE_PRESETS, vibeLevel } from '~/lib/edging'
import { KEYS } from '~/lib/persist'
import { MAX_INTENSITY, MIN_INTENSITY } from '~/lib/scriptScale'
import { MAX_FINISH_BACK } from '~/lib/sessionLog'

export type EdgeSource = 'key' | 'gamepad' | 'remote' | 'headset' | 'heart' | 'programme' | 'ui' | 'plugin' | 'rule'

/**
 * Who turned the intensity knob last. Rules, plugins and heart-rate steering
 * say so; anything that doesn't (the slider, keys, the phone, the gamepad,
 * the headset) is the user's own hand.
 */
export type KnobHand = 'you' | 'rule' | 'plugin' | 'heart'

/** "I came", as marked (C, the phone, the dock). */
export interface FinishMark {
  /** Wall clock, ms. */
  at: number
  videoTime: number | null
  videoName: string | null
}

export interface EdgeEvent {
  /** Wall clock, ms. */
  at: number
  /** Where in the video it happened, seconds, when a video was playing. */
  videoTime: number | null
  videoName: string | null
  source: EdgeSource
}

export interface EdgeSettings {
  /** Edges at all: off, nothing calls one (the key, the buttons, the phone, a rule, a programme, the heart-rate guard). */
  enabled: boolean
  /** Seconds to fall to the hold level once called. */
  fallSec: number
  /** Seconds to hold right back after an edge is called. */
  cooldownSec: number
  /** Seconds to ease back up to normal afterwards. */
  rebuildSec: number
  /** How far down an edge takes things: 0.85 leaves 15%, 1 stops. */
  depth: number
  /** What vibration does meanwhile: backs off too (as it always did), keeps going, or goes up. */
  vibe: EdgeVibe
}

const BACK_OFF = EDGE_PRESETS[0]
export const DEFAULT_EDGE: EdgeSettings = { enabled: true, fallSec: BACK_OFF.fallSec, cooldownSec: BACK_OFF.cooldownSec, rebuildSec: BACK_OFF.rebuildSec, depth: BACK_OFF.depth, vibe: 'follow' }

export const useSessionControlStore = defineStore('sessionControl', () => {
  const settings = useLocalStorage<EdgeSettings>(KEYS.edgeSettings.key, { ...DEFAULT_EDGE }, { mergeDefaults: true })
  const intensityScale = useLocalStorage<number>(KEYS.intensityScale.key, 1)
  /**
   * How many seconds earlier than the key or button a finish is marked
   * (Settings → Edges and finishes): nobody reaches the keyboard on time.
   */
  const finishBackStored = useLocalStorage<number>(KEYS.finishBack.key, 0)
  const finishBackSec = computed({
    get: () => {
      const v = Number(finishBackStored.value)
      return Number.isFinite(v) ? Math.min(MAX_FINISH_BACK, Math.max(0, Math.round(v))) : 0
    },
    set: (v: number) => { finishBackStored.value = Math.min(MAX_FINISH_BACK, Math.max(0, Math.round(Number(v) || 0))) },
  })
  /** Who turned the knob last; set just before the knob changes, so a watcher of the knob can tell. */
  const knobBy = ref<KnobHand>('you')

  const envelope = createEdgeEnvelope()
  const soft = createEdgeEnvelope()
  const softTiming = () => ({ cooldownSec: 0, rebuildSec: 2, depth: settings.value.depth })
  /** Edges called this session (since the app started or the log was cleared). */
  const edges = ref<EdgeEvent[]>([])
  /** 0–1, updated by tick(). */
  const holdBack = ref(0)
  const softHold = ref(0)
  /** Which part of the edge we are in, for the UI. */
  const phase = ref<'idle' | 'falling' | 'holding' | 'rebuilding'>('idle')
  /** Seconds left in the current hold + rebuild, for a countdown. */
  const remainingSec = ref(0)

  const effectiveIntensity = computed(() =>
    Math.max(0, Math.min(1, intensityScale.value)) * (1 - holdBack.value))
  /**
   * What vibrators are scaled by: the same as effectiveIntensity, unless
   * Settings → Edges has vibration keep going or go up during an edge.
   */
  const vibeIntensity = computed(() => vibeLevel(intensityScale.value, holdBack.value, settings.value.vibe))

  /**
   * Call an edge. Calling again while one is running restarts the hold —
   * "still close" — rather than stacking.
   */
  function edge(source: EdgeSource, ctx: { videoTime?: number | null, videoName?: string | null } = {}) {
    if (!settings.value.enabled)
      return
    envelope.trigger(performance.now(), settings.value)
    edges.value.push({
      at: Date.now(),
      videoTime: ctx.videoTime ?? null,
      videoName: ctx.videoName ?? null,
      source,
    })
    tick()
  }

  /** End the hold early and start rebuilding now. */
  function release() {
    envelope.release(performance.now(), settings.value)
    tick()
  }

  /** Cancel any edge immediately (panic, stop). */
  function reset() {
    envelope.reset()
    soft.reset()
    tick()
  }

  /** Advance the envelope; the shell calls this every frame. Cheap when idle. */
  function tick(now = performance.now()) {
    const s = envelope.sample(now, settings.value)
    holdBack.value = s.holdBack
    softHold.value = soft.sample(now, softTiming()).holdBack
    phase.value = s.phase
    remainingSec.value = s.remainingSec
  }

  function softStart(now = performance.now()) {
    soft.startAtDepth(now, softTiming())
    tick(now)
  }

  function setIntensityScale(v: number, by: KnobHand = 'you') {
    knobBy.value = by
    intensityScale.value = Math.max(MIN_INTENSITY, Math.min(MAX_INTENSITY, Math.round(v * 100) / 100))
  }

  function nudgeIntensity(delta: number) {
    setIntensityScale(intensityScale.value + delta)
  }

  function clearLog() {
    edges.value = []
  }

  // Switched off while one runs: it ends at once.
  watch(() => settings.value.enabled, (on) => {
    if (!on) {
      envelope.reset()
      tick()
    }
  })

  /** The last "I came", for whoever wants to know (a partner's plugin). */
  const lastFinish = shallowRef<FinishMark | null>(null)
  function noteFinish(m: FinishMark) {
    lastFinish.value = m
  }

  return {
    settings,
    intensityScale,
    finishBackSec,
    knobBy,
    edges,
    holdBack,
    softHold,
    phase,
    remainingSec,
    effectiveIntensity,
    vibeIntensity,
    edge,
    softStart,
    release,
    reset,
    tick,
    setIntensityScale,
    nudgeIntensity,
    clearLog,
    lastFinish,
    noteFinish,
  }
})
