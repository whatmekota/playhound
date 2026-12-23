import type { Ref } from 'vue'
import type { ExprState, FaceExpression, FaceInputs, FaceMessage, FaceSignals } from '~/lib/faceState'
import { useLocalStorage } from '@vueuse/core'
import { computed, effectScope, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch } from 'vue'
import {
  buildFaceMessage,
  DEFAULT_SIGNALS,
  deriveIntensity,
  FACE_PROTOCOL_VERSION,
  initialExprState,
  isActive,
  shouldSend,
  stepExpression,
} from '~/lib/faceState'
import { sampleEnvelope } from '~/lib/funscriptAnalysis'
import { CELEBRATE_MS, moodTiming, wornExpression } from '~/lib/kerfusLook'
import { KEYS } from '~/lib/persist'
import { momentIntensity, speedDistribution } from '~/lib/scriptIntensity'
import { useAudioStore } from '~/stores/audio'
import { useDeviceStore } from '~/stores/deviceStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useStatsStore } from '~/stores/statsStore'
import { useButtplug } from './useButtplug'
import { faceScreenOpen, faceScreenSettings, faceWindowOpen, hostFaceScreens, publishFaceFrame } from './useFaceScreen'
import { useHandy } from './useHandy'
import { useRemoteStatus } from './useRemoteStatus'
import { analyseActions, scriptAnalysisKey } from './useScriptAnalysis'
import { axisOutput } from './useTCode'

export interface FaceLinkSettings {
  enabled: boolean
  /** Most frames per second, 1-10. */
  rateHz: number
  signals: FaceSignals
}

const DEFAULTS: FaceLinkSettings = { enabled: false, rateHz: 10, signals: { ...DEFAULT_SIGNALS } }

/**
 * How often the stores are sampled. The expression's dwell and the send
 * throttle both run off this, so it is the ceiling, not the send rate.
 */
const SAMPLE_MS = 100

/** A face that said hello or pinged within this long counts as present. */
const FACE_SEEN_MS = 25_000

// ── Singleton ────────────────────────────────────────────────────────────────
// The shell starts this once (via useRemoteHost); the Face panel reads it.

let settings: Ref<FaceLinkSettings> | null = null
let started = false

const preview = shallowRef<FaceMessage | null>(null)
/** The expression worn, after the user's mood settings (which ones he may show). */
const expression = ref<FaceExpression>('calm')
const pendingExpression = ref<FaceExpression | null>(null)
/** A finish is being celebrated on the screen faces. */
const celebrating = ref(false)
const sentCount = ref(0)
const lastSentAt = ref(0)
/** Last time a frame from the face identified itself (see docs/face-protocol.md). */
const faceSeenAt = ref(0)
const now = ref(0)
const previewers = ref(0)
/** A face (useFaceScreen) is listening: a window of its own, or the floating Kerfus. */
const screenOpen = ref(false)
/** A face window of its own is open, for the Face panel's Open / Close button. */
const windowOpen = ref(false)

let lastSent: FaceMessage | null = null
let expr: ExprState = initialExprState(0)
let forceNext = false

function getSettings(): Ref<FaceLinkSettings> {
  settings ??= useLocalStorage<FaceLinkSettings>(KEYS.faceLink.key, DEFAULTS, {
    // Nested, so a new signal added later still gets its default.
    mergeDefaults: (stored, defaults) => ({
      ...defaults,
      ...stored,
      signals: { ...defaults.signals, ...(stored?.signals ?? {}) },
    }),
  })
  return settings
}

function start() {
  if (started)
    return
  started = true

  // Detached: the link lives as long as the app, whichever component first
  // asked for it.
  effectScope(true).run(() => {
    const cfg = getSettings()
    const status = useRemoteStatus()
    const player = usePlayerStore()
    const scripts = useScriptStore()
    const motion = useMotionStore()
    const audio = useAudioStore()
    const safety = useSafetyStore()
    const device = useDeviceStore()
    const bp = useButtplug()
    const handy = useHandy()
    const ctl = useSessionControlStore()
    const stats = useStatsStore()
    /** The user's say in the mood: which expressions, how lively, the reactions. */
    const screen = faceScreenSettings()
    /** A finish is celebrated until then (performance.now()). */
    let celebrateUntil = 0
    watch(() => stats.finishSeq, () => {
      celebrateUntil = performance.now() + CELEBRATE_MS
    })

    /** Each script's sorted speeds, kept as long as its shared analysis is. */
    const distributions = new WeakMap<object, Float64Array>()

    /** How hard the primary script is going around the playhead, against the rest of it. */
    function scriptLevel(): { intensity: number, spm: number } | null {
      const s = scripts.primaryScript ?? scripts.activeScripts[0]
      if (!s || !s.parsed.actions.length)
        return null
      const a = analyseActions(s.parsed.actions, scriptAnalysisKey(s))
      const sample = sampleEnvelope(a.envelope, player.currentTime * 1000 + (s.offsetMs ?? 0))
      if (!sample)
        return null
      let sorted = distributions.get(a)
      if (!sorted) {
        sorted = speedDistribution(a.envelope)
        distributions.set(a, sorted)
      }
      return { intensity: momentIntensity(sample.speed, sorted), spm: sample.spm }
    }

    function snapshot(): FaceInputs {
      const sl = player.isPlaying ? scriptLevel() : null
      return {
        videoPlaying: player.isPlaying,
        title: player.videoPath ?? '',
        panicked: safety.panicked,
        deviceConnected: device.connected || bp.connected.value || handy.connected.value,
        sessionActive: audio.sessionActive.value,
        sessionIntensity: audio.intensity.value,
        sessionPhase: audio.phase.value,
        scriptIntensity: sl?.intensity ?? null,
        scriptSpm: sl?.spm ?? null,
        motionRunning: motion.running,
        motionSpm: motion.currentSpm,
        motionMaxSpm: motion.maxSpm,
        // Only worth following while something is actually moving it.
        strokePos: player.isPlaying || motion.running ? (axisOutput.L0 ?? null) : null,
      }
    }

    /** Somebody besides the desktop is in the room to hear it. */
    const audience = computed(() => status.connected.value && status.peers.value.remotes > 0)

    function tick() {
      const t = performance.now()
      now.value = t
      const input = snapshot()
      const mood = screen.value.mood
      expr = stepExpression(expr, { active: isActive(input), intensity: deriveIntensity(input).value, panic: input.panicked }, t, moodTiming(mood))
      // The mood is applied to what goes out, not to the state: see wornExpression.
      const worn = wornExpression(expr, mood, t < celebrateUntil)
      expression.value = worn.shown
      pendingExpression.value = worn.pending
      celebrating.value = worn.celebrate

      const msg = buildFaceMessage(input, worn.board, cfg.value.signals)
      preview.value = msg

      // A face window gets every frame: it is local, so there is nothing to save.
      screenOpen.value = faceScreenOpen(t)
      windowOpen.value = faceWindowOpen(t)
      if (screenOpen.value)
        publishFaceFrame(buildFaceMessage(input, worn.shown), mood.onEdge && (ctl.phase === 'falling' || ctl.phase === 'holding'), worn.celebrate)

      const send = status.send.value
      if (!cfg.value.enabled || !send || !audience.value)
        return
      if (!shouldSend(lastSent, msg, t, lastSentAt.value, cfg.value.rateHz, forceNext))
        return
      send(msg)
      lastSent = msg
      lastSentAt.value = t
      forceNext = false
      sentCount.value++
    }

    let timer: ReturnType<typeof setInterval> | null = null
    // Faces say hello over a BroadcastChannel (a window on a second
    // monitor, the floating Kerfus); this starts with the shell, so they
    // are heard whenever the app runs.
    hostFaceScreens(() => {
      screenOpen.value = true
    })
    const wanted = computed(() => cfg.value.enabled || previewers.value > 0 || screenOpen.value)
    watch(wanted, (on) => {
      if (on && timer === null) {
        expr = initialExprState(performance.now())
        timer = setInterval(tick, SAMPLE_MS)
        tick()
      }
      else if (!on && timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }, { immediate: true })

    // A face (re)joining asks for state with `hello`: answer at once rather
    // than at the next change. Anything that names itself a face also counts
    // as a sign of life, which is the only way to tell it from a phone.
    status.onMessage((msg) => {
      if (msg?.client === 'face')
        faceSeenAt.value = performance.now()
      if (msg?.type === 'hello')
        forceNext = true
    })

    watch(() => status.peers.value.remotes, (n, was) => {
      if (n > (was ?? 0))
        forceNext = true
      // Nobody listening: the next listener gets a full frame, not a diff.
      if (n === 0)
        lastSent = null
    })
    watch(status.connected, (c) => {
      if (!c)
        lastSent = null
    })

    // Say goodbye when switched off, so a face can go back to reading the
    // plain `state` frame now rather than after a keepalive goes missing.
    watch(() => cfg.value.enabled, (on, was) => {
      if (on) {
        forceNext = true
        return
      }
      if (was && audience.value)
        status.send.value?.({ type: 'face.bye', v: FACE_PROTOCOL_VERSION })
      lastSent = null
    })
  })
}

/**
 * Publishes the session to the CYD face over the remote relay.
 *
 * Rides the phone remote's host socket (see useRemoteStatus): the face is one
 * more remote in the room, so the remote relay must be on for it to hear
 * anything. With no face around this costs a timer and no traffic — frames
 * only go out while some remote is in the room.
 */
export function useFaceLink() {
  start()
  const status = useRemoteStatus()

  const faceSeen = computed(() => faceSeenAt.value > 0 && now.value - faceSeenAt.value < FACE_SEEN_MS)

  /**
   * Keep sampling while a panel shows the preview, even with the link off.
   * Call from a component's setup.
   */
  function watchPreview() {
    let holding = false
    const hold = () => {
      if (!holding) {
        holding = true
        previewers.value++
      }
    }
    const release = () => {
      if (holding) {
        holding = false
        previewers.value--
      }
    }
    onMounted(hold)
    onActivated(hold)
    onDeactivated(release)
    onBeforeUnmount(release)
  }

  return {
    settings: getSettings(),
    preview,
    expression,
    pendingExpression,
    celebrating,
    sentCount,
    lastSentAt,
    now,
    faceSeen,
    screenOpen,
    windowOpen,
    relayConnected: status.connected,
    peers: status.peers,
    watchPreview,
  }
}
