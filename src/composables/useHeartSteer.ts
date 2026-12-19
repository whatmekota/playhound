import type { HeartSteerSettings, SteerStatus } from '~/lib/heartSteer'
import { useLocalStorage } from '@vueuse/core'
import { effectScope, reactive, readonly, watch } from 'vue'
import { createSteerState, defaultSteer, normaliseSteer, STEER_LOST_MS, stepSteer } from '~/lib/heartSteer'
import { KEYS } from '~/lib/persist'
import { usePluginStore } from '~/stores/pluginStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { onHeartReading, useHeartRate } from './useHeartRate'
import { ruleMovingKnob } from './useRules'
import { toast } from './useToast'

/**
 * Heart rate steering the intensity knob (Device → Heart rate → Steer
 * intensity). The deciding is in lib/heartSteer (pure, tested), including who
 * it gives way to and why; this feeds it the readings, the clock and the
 * other hands on the knob, and writes what it says.
 *
 * The mode and its ranges are remembered. A mode left on is armed at the next
 * launch, but nothing moves until a reading with a resting rate behind it
 * arrives, and a toast says when it takes the knob. Panic, a hand on the
 * knob or a lost heart rate switch the mode back to off, so it is only ever
 * armed at launch if it was steering when the app closed.
 */

const TICK_MS = 250

const settings = useLocalStorage<HeartSteerSettings>(KEYS.heartSteer.key, defaultSteer(), {
  mergeDefaults: stored => normaliseSteer(stored),
})

const live = reactive({
  status: 'off' as SteerStatus,
  /** Where it is heading (smoothed); null before the first reading. */
  target: null as number | null,
  /** The plugin holding the knob, by name, while status is 'plugin'. */
  holder: null as string | null,
})

let started = false

function setup() {
  useHeartRate()
  const ctl = useSessionControlStore()
  const safety = useSafetyStore()
  const plugins = usePluginStore()

  let state = createSteerState()
  /** The latest arousal with a resting rate behind it, and when (performance.now()). */
  let reading: { arousal: number, at: number } | null = null
  let manual = false
  let timer: ReturnType<typeof setInterval> | null = null

  onHeartReading((r) => {
    if (r.baseline !== null)
      reading = { arousal: r.arousal, at: performance.now() }
  })

  // The user's own hand on the knob: whatever writes it without saying who.
  watch(() => ctl.intensityScale, () => {
    if (ctl.knobBy === 'you')
      manual = true
  }, { flush: 'sync' })

  const pct = (v: number) => `${Math.round(v * 100)}%`

  function tick() {
    const s = settings.value
    if (s.mode === 'off')
      return
    const holder = plugins.knobHolder()
    const step = stepSteer(state, {
      now: performance.now(),
      mode: s.mode,
      range: s[s.mode],
      knob: ctl.intensityScale,
      arousal: reading?.arousal ?? null,
      readingAt: reading?.at ?? null,
      panic: safety.panicked ? safety.cause : null,
      manual,
      plugin: holder !== null,
      edge: ctl.phase !== 'idle',
      rule: ruleMovingKnob(),
      speed: s.speed,
    })
    manual = false
    state = step.state
    live.status = state.status
    live.target = state.target
    live.holder = holder === null ? null : (plugins.plugins.find(p => p.manifest.id === holder)?.manifest.name ?? holder)

    if (step.write !== null)
      ctl.setIntensityScale(step.write, 'heart')
    if (step.started) {
      toast('Heart rate is steering intensity', {
        detail: `${s.mode === 'calm' ? 'Down' : 'Up'} as your arousal rises. Move the knob yourself to take it back.`,
        icon: 'i-carbon-favorite',
        key: 'heart-steer',
        wrap: true,
      })
    }
    if (step.stop) {
      settings.value = { ...settings.value, mode: 'off' }
      // A panic says enough on its own.
      if (step.stop === 'manual')
        toast('Heart-rate steering off', { detail: 'You moved the knob, so it is yours again.', icon: 'i-carbon-favorite', key: 'heart-steer' })
      else if (step.stop === 'lost')
        toast.warn('Heart-rate steering off', { detail: `No heart rate for ${STEER_LOST_MS / 1000} s. Intensity stays at ${pct(ctl.intensityScale)}.`, icon: 'i-carbon-favorite', key: 'heart-steer', wrap: true })
    }
  }

  watch(() => settings.value.mode, (mode) => {
    if (timer !== null)
      clearInterval(timer)
    timer = null
    state = createSteerState()
    manual = false
    live.status = mode === 'off' ? 'off' : 'waiting'
    live.target = null
    live.holder = null
    if (mode !== 'off') {
      timer = setInterval(tick, TICK_MS)
      tick()
    }
  }, { immediate: true })

  // Panic: off at once, not at the next tick.
  watch(() => safety.panicked, p => p && tick(), { flush: 'sync' })
}

export function useHeartSteer() {
  if (!started) {
    started = true
    effectScope(true).run(setup)
  }
  return { settings, steer: readonly(live) }
}
