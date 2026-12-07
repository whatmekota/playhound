import type { AxisLink, LinkPreset } from '~/lib/axisLink'
import type { MusicPace, StrokeAnchor } from '~/lib/musicMotion'
import type { HeldAxis } from '~/plugins/api13'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { defaultLinks, sanitizeLinkPresets, sanitizeLinks } from '~/lib/axisLink'
import { MUSIC_PACES, STROKE_ANCHORS } from '~/lib/musicMotion'
import { stillAxisRun } from '~/plugins/api13'

/**
 * Where the device's stroke position comes from.
 *
 * - `funscript` — the loaded script, driven by video playback (useVideoSync)
 * - `session`   — generated from the session engine's phase/intensity
 * - `beat`      — generated, phase-locked to the binaural beat
 * - `manual`    — generated, driven directly by the sliders below
 */
export type MotionSourceId = 'funscript' | 'session' | 'beat' | 'pulse' | 'music' | 'manual'

export const MOTION_SOURCES: { id: MotionSourceId, label: string, hint: string }[] = [
  { id: 'funscript', label: 'Script', hint: 'Follow the loaded funscript' },
  { id: 'session', label: 'Session', hint: 'Generated from session phase and intensity' },
  { id: 'beat', label: 'Beat', hint: 'Generated, locked to the binaural beat' },
  { id: 'pulse', label: 'Pulse', hint: 'Locked in phase to the audible session pulse' },
  { id: 'music', label: 'Music', hint: 'Locked to the beat of the video soundtrack' },
  { id: 'manual', label: 'Manual', hint: 'Generated, driven by the controls here' },
]

/** Waveform used to turn the stroke phase into a position. */
export type StrokeShape = 'sine' | 'ease' | 'pulse' | 'saw' | 'sharp'

/** What keeps a plugin off the device: the user stopped it, a Stop holds all, or the app lock does. */
export type PluginBlock = 'stopped' | 'stop' | 'lock'

/** The speed ceiling's range: up to CEILING_MAX normally, CEILING_MAX_UNLOCKED once the user unlocks it. */
export const CEILING_MAX = 240
export const CEILING_MAX_UNLOCKED = 400

export const useMotionStore = defineStore('motion', () => {
  const source = ref<MotionSourceId>('funscript')
  const enabled = ref(false)

  // ─── Extra axes a plugin holds ────────────────────────────────────────────
  /**
   * Extra axes a plugin drives live (plugin API 13), by channel. Not saved.
   * The engine steps each run every frame; a held channel is skipped by the
   * links and the secondary axes.
   */
  const heldAxes = ref<Record<string, HeldAxis>>({})
  /** The held channels a plugin is moving now. */
  const movingAxes = computed(() => Object.keys(heldAxes.value).filter(ch => heldAxes.value[ch].run.mode === 'run'))

  /** Still what plugins hold: all of it, or one plugin's. They keep their channels. */
  function stillHeldAxes(owner?: string) {
    for (const held of Object.values(heldAxes.value)) {
      if (owner === undefined || held.owner === owner)
        stillAxisRun(held.run)
    }
  }

  // ─── Stop holds plugins ───────────────────────────────────────────────────
  // After a stop, one the user pressed or one made for them (idle, cool-down),
  // no plugin may start the stroke or an extra axis until the user starts again. Not saved: a
  // restart of the app starts with everything stopped and nobody running it.
  const pluginsHeld = ref(false)
  /** Ids of the plugins a stop reached, or refused since: what the notice names. */
  const heldPlugins = ref<string[]>([])
  /** Ids of the plugins the user stopped one by one; only their own Allow lifts it. */
  const stoppedPlugins = ref<string[]>([])

  // A refusal met on the user's own click or key is asked about there and then
  // (PluginBlockPrompt). One at a time.
  const asking = ref<{ id: string, why: PluginBlock } | null>(null)
  /** The event a prompt was answered in, or a Stop was made in: it asks nothing more. */
  let settled: Event | undefined

  function closeAsk() {
    settled = window.event
    asking.value = null
  }

  /** The hold is the app lock's, not a Stop's: only the words differ. */
  let heldByLock = false

  /** Hold plugins off and still every axis one is moving. */
  function holdPlugins(byLock = false) {
    closeAsk()
    heldByLock = byLock
    for (const ch of movingAxes.value)
      noteHeld(heldAxes.value[ch].owner)
    pluginsHeld.value = true
    stillHeldAxes()
  }

  /** The user lets plugins move again after a stop. */
  function allowPlugins() {
    pluginsHeld.value = false
    heldPlugins.value = []
  }

  /** Stop: the generator off, and plugins held. */
  function stopMotion() {
    // First, so a plugin that has the stroke is known to have been stopped.
    holdPlugins()
    enabled.value = false
  }

  /** The Start/Stop control: the panel's button, the gamepad's, the phone's. */
  function toggleMotion() {
    if (enabled.value || movingAxes.value.length) {
      stopMotion()
      return
    }
    allowPlugins()
    enabled.value = true
  }

  function stopPlugin(id: string) {
    closeAsk()
    if (!stoppedPlugins.value.includes(id))
      stoppedPlugins.value = [...stoppedPlugins.value, id]
    stillHeldAxes(id)
  }

  function allowPlugin(id: string) {
    stoppedPlugins.value = stoppedPlugins.value.filter(x => x !== id)
  }

  /** A plugin was removed: it leaves the notice, stopped or held. */
  function forgetPlugin(id: string) {
    if (asking.value?.id === id)
      closeAsk()
    allowPlugin(id)
    heldPlugins.value = heldPlugins.value.filter(x => x !== id)
  }

  function noteHeld(id: string) {
    if (!heldPlugins.value.includes(id))
      heldPlugins.value = [...heldPlugins.value, id]
  }

  /** Whether a plugin may start moving now; a refusal after a stop puts it in the notice. */
  function mayPluginMove(id: string): boolean {
    if (stoppedPlugins.value.includes(id))
      return false
    if (!pluginsHeld.value)
      return true
    noteHeld(id)
    return false
  }

  /** What keeps this plugin off now, or null. */
  function blockOf(id: string): PluginBlock | null {
    if (stoppedPlugins.value.includes(id))
      return 'stopped'
    if (!pluginsHeld.value)
      return null
    return heldByLock ? 'lock' : 'stop'
  }

  function askToAllow(id: string) {
    const why = blockOf(id)
    if (why && !asking.value && window.event !== settled)
      asking.value = { id, why }
  }

  // ─── Safety limits ────────────────────────────────────────────────────────
  // Hard ceiling on generated speed. The generator never exceeds this no matter
  // what the session or beat asks for.
  const maxSpm = ref(150)
  /** The user has unlocked ceilings past CEILING_MAX (fast scripts go there; most devices don't follow). */
  const ceilingUnlocked = ref(false)
  const ceilingTop = computed(() => (ceilingUnlocked.value ? CEILING_MAX_UNLOCKED : CEILING_MAX))
  // Locking it again brings the ceiling back inside the normal range.
  watch(ceilingUnlocked, (on) => {
    if (!on && maxSpm.value > CEILING_MAX)
      maxSpm.value = CEILING_MAX
  }, { flush: 'sync' })
  // Maximum rate of change, so a phase transition ramps instead of slamming.
  const spmRampPerSec = ref(25)
  const depthRampPerSec = ref(0.4)
  const softStart = ref(true)

  // ─── Generated motion shape ───────────────────────────────────────────────
  const shape = ref<StrokeShape>('sine')
  /** Midpoint of the stroke within the axis range, 0–1. */
  const center = ref(0.5)

  // Session mapping: intensity 0–1 is interpolated across these.
  const minSpm = ref(20)
  const sessionMaxSpm = ref(130)
  const minDepth = ref(0.35)
  const maxDepth = ref(0.95)

  // Beat mapping: the divisor is chosen to land the stroke in this band.
  const beatBandLo = ref(35)
  const beatBandHi = ref(140)
  /** Music: stroke rate by loudness ('auto'), or held at half time, on the beat or double time. */
  const musicPace = ref<MusicPace>('auto')
  /** Music: how often strokes double up or come up short, 0–1. */
  const musicVariation = ref(0)
  /** Music: stroke depth follows the loudness (off: every stroke at maxDepth). Live source and generated scripts. */
  const musicDepthFollows = ref(true)
  /** Music: strokes centred on `center`, or each rising from the bottom of the range to its depth. */
  const musicAnchor = ref<StrokeAnchor>('centre')

  // Manual mapping
  const manualSpm = ref(60)
  const manualDepth = ref(0.7)

  /**
   * How the manual source behaves:
   * - `oscillate` strokes at manualSpm, as before
   * - `direct` follows gamepadPosition, so the device tracks the stick
   */
  const manualMode = ref<'oscillate' | 'direct'>('oscillate')

  // ─── Derived axes ─────────────────────────────────────────────────────────
  /**
   * Fill the axes a script does not drive, from the stroke axis itself.
   * Off by default: it is an embellishment, not what the scripter wrote.
   */
  const synthEnabled = ref(false)
  const synthDepth = ref(0.35)
  const synthTwist = ref(true)
  const synthRoll = ref(true)
  const synthSurge = ref(false)

  /**
   * Axes that follow the stroke itself, delayed, inverted or turned down
   * (lib/axisLink). They win over the generated fill and the secondary axes
   * on their channel, and never over an axis the script drives.
   */
  const axisLinks = ref<AxisLink[]>(defaultLinks())
  /** Link setups the user saved; the built-in ones live in lib/axisLink. */
  const linkPresets = ref<LinkPreset[]>([])

  // ─── Gamepad ──────────────────────────────────────────────────────────────
  const gamepadEnabled = ref(false)
  /** Axis position requested by the stick, 0-1, used in direct mode. */
  const gamepadPosition = ref(0.5)
  /** Whether the stick is currently away from centre, for rate mode. */
  const gamepadRateHeld = ref(false)
  /**
   * A finger on the phone's stroke pad has the device (useStrokePad): a
   * playing script waits and the direct position follows the finger.
   */
  const handHeld = ref(false)

  // ─── Secondary axes ───────────────────────────────────────────────────────
  /** Drive R0/R1 alongside L0, at a slower rate and shallower depth. */
  const secondaryAxes = ref(false)
  const secondaryDepth = ref(0.25)
  /** Map intensity onto V0 vibration. */
  const vibrateFromIntensity = ref(false)

  // ─── Live readout (written by the engine) ─────────────────────────────────
  const currentSpm = ref(0)
  const currentDepth = ref(0)
  const currentPos = ref(0.5)
  const beatDivisor = ref(1)
  /** Music source readouts: strokes per beat in use, loudness 0–1, beat-grid confidence 0–1. */
  const musicStrokesPerBeat = ref(0)
  const musicEnergy = ref(0)
  const musicConfidence = ref(0)

  const isGenerated = computed(() => source.value !== 'funscript')
  const running = computed(() => enabled.value && isGenerated.value)

  function serialize() {
    return {
      source: source.value,
      maxSpm: maxSpm.value,
      ceilingUnlocked: ceilingUnlocked.value,
      softStart: softStart.value,
      shape: shape.value,
      center: center.value,
      minSpm: minSpm.value,
      sessionMaxSpm: sessionMaxSpm.value,
      minDepth: minDepth.value,
      maxDepth: maxDepth.value,
      beatBandLo: beatBandLo.value,
      beatBandHi: beatBandHi.value,
      musicPace: musicPace.value,
      musicVariation: musicVariation.value,
      musicDepthFollows: musicDepthFollows.value,
      musicAnchor: musicAnchor.value,
      manualSpm: manualSpm.value,
      manualDepth: manualDepth.value,
      manualMode: manualMode.value,
      synthEnabled: synthEnabled.value,
      synthDepth: synthDepth.value,
      synthTwist: synthTwist.value,
      synthRoll: synthRoll.value,
      synthSurge: synthSurge.value,
      axisLinks: axisLinks.value,
      linkPresets: linkPresets.value,
      gamepadEnabled: gamepadEnabled.value,
      secondaryAxes: secondaryAxes.value,
      secondaryDepth: secondaryDepth.value,
      vibrateFromIntensity: vibrateFromIntensity.value,
    }
  }

  function deserialize(data: any) {
    if (!data)
      return
    const nums: [string, { value: number }][] = [
      ['maxSpm', maxSpm],
      ['center', center],
      ['minSpm', minSpm],
      ['sessionMaxSpm', sessionMaxSpm],
      ['minDepth', minDepth],
      ['maxDepth', maxDepth],
      ['beatBandLo', beatBandLo],
      ['beatBandHi', beatBandHi],
      ['musicVariation', musicVariation],
      ['manualSpm', manualSpm],
      ['manualDepth', manualDepth],
      ['secondaryDepth', secondaryDepth],
    ]
    for (const [key, target] of nums) {
      if (typeof data[key] === 'number')
        target.value = data[key]
    }
    if (MUSIC_PACES.includes(data.musicPace))
      musicPace.value = data.musicPace
    musicVariation.value = Math.min(1, Math.max(0, musicVariation.value))
    if (typeof data.musicDepthFollows === 'boolean')
      musicDepthFollows.value = data.musicDepthFollows
    if (STROKE_ANCHORS.includes(data.musicAnchor))
      musicAnchor.value = data.musicAnchor
    if (typeof data.ceilingUnlocked === 'boolean')
      ceilingUnlocked.value = data.ceilingUnlocked
    // Never load a ceiling past what is unlocked.
    maxSpm.value = Math.min(Math.max(20, maxSpm.value), ceilingTop.value)
    if (data.source)
      source.value = data.source
    if (typeof data.softStart === 'boolean')
      softStart.value = data.softStart
    if (data.shape)
      shape.value = data.shape
    if (data.manualMode === 'oscillate' || data.manualMode === 'direct')
      manualMode.value = data.manualMode
    if (typeof data.gamepadEnabled === 'boolean')
      gamepadEnabled.value = data.gamepadEnabled
    if (typeof data.synthEnabled === 'boolean')
      synthEnabled.value = data.synthEnabled
    if (typeof data.synthDepth === 'number')
      synthDepth.value = data.synthDepth
    for (const [k, target] of [['synthTwist', synthTwist], ['synthRoll', synthRoll], ['synthSurge', synthSurge]] as const) {
      if (typeof data[k] === 'boolean')
        target.value = data[k]
    }
    if (data.axisLinks)
      axisLinks.value = sanitizeLinks(data.axisLinks)
    if (data.linkPresets)
      linkPresets.value = sanitizeLinkPresets(data.linkPresets)
    if (typeof data.secondaryAxes === 'boolean')
      secondaryAxes.value = data.secondaryAxes
    if (typeof data.vibrateFromIntensity === 'boolean')
      vibrateFromIntensity.value = data.vibrateFromIntensity
  }

  return {
    source,
    enabled,
    pluginsHeld,
    heldPlugins,
    stoppedPlugins,
    holdPlugins,
    allowPlugins,
    stopMotion,
    toggleMotion,
    stopPlugin,
    allowPlugin,
    noteHeld,
    mayPluginMove,
    asking,
    blockOf,
    askToAllow,
    closeAsk,
    forgetPlugin,
    maxSpm,
    ceilingUnlocked,
    ceilingTop,
    softStart,
    spmRampPerSec,
    depthRampPerSec,
    shape,
    center,
    minSpm,
    sessionMaxSpm,
    minDepth,
    maxDepth,
    beatBandLo,
    beatBandHi,
    musicPace,
    musicVariation,
    musicDepthFollows,
    musicAnchor,
    manualSpm,
    manualDepth,
    manualMode,
    synthEnabled,
    synthDepth,
    synthTwist,
    synthRoll,
    synthSurge,
    axisLinks,
    linkPresets,
    gamepadEnabled,
    gamepadPosition,
    gamepadRateHeld,
    handHeld,
    secondaryAxes,
    secondaryDepth,
    vibrateFromIntensity,
    heldAxes,
    movingAxes,
    stillHeldAxes,
    currentSpm,
    currentDepth,
    currentPos,
    musicStrokesPerBeat,
    musicEnergy,
    musicConfidence,
    beatDivisor,
    isGenerated,
    running,
    serialize,
    deserialize,
  }
})
