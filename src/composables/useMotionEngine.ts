import type { StrokeShape } from '~/lib/motionMath'
import { computed, toRaw, watch } from 'vue'
import { activeLinks, createStrokeHistory, linkedPosition, resolveLinked } from '~/lib/axisLink'
import { synthTargets } from '~/lib/axisSynth'
import { directDrive } from '~/lib/directPath'
import { cancelFrame, DEVICE_BACKSTOP_MS, requestFrame } from '~/lib/frames'
import { clampLatency } from '~/lib/latency'
import {
  advancePhase,
  applyDepth,
  clamp,
  depthFromIntensity,
  pickBeatDivisor,
  rampToward,
  spmFromIntensity,
  strokePosition,
} from '~/lib/motionMath'
import { anchoredCentre, createSubdivisionHold, musicDepth, paceStrokesPerBeat, pickStrokesPerBeat, steerPhase, strokeVariation } from '~/lib/musicMotion'
import { createMoodGenerator } from '~/lib/sessionMoods'
import { createMovePlanner, createPhaseUnwrapper, oscillatorMove } from '~/lib/strokePlan'
import { axisSettled, HOME_MS, parkAxisRun, stepAxis, stillAxisRun } from '~/plugins/api13'
import { useAudioStore } from '~/stores/audio'
import { useDeviceStore } from '~/stores/deviceStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useBinauralBeats } from './useBinauralBeats'
import { useButtplug } from './useButtplug'
import { useHandy } from './useHandy'
import { useOssm } from './useOssm'
import { moodDoing, sessionMood, sessionStyle } from './useSessionMood'
import { addAxisListener, axisPosition, useTCode } from './useTCode'
import { getBeatGrid, hasFreeTapTempo, isBeatReady, isPageBeatReady } from './useVideoBeat'
import { useDeviceLatency } from './useVideoSync'

// ─── Singleton loop state ─────────────────────────────────────────────────────
// One engine drives the device regardless of how many panels are mounted.
let rafId: number | null = null
let lastTs: number | null = null
let phase = 0
/**
 * The stroke phase followed without wrapping at one stroke (it wraps at four):
 * twist and roll turn at a half and a quarter of the stroke's rate, and taking
 * those fractions of a phase that wraps every stroke made them jump once a stroke.
 */
let slowPhase = 0
let lastPhase = 0
let spm = 0
let depth = 0
let running = false
/** The standalone frame of the held axes; null while the generator drives them, or none is held or needs a frame. */
let axisRaf: number | null = null
let axisLastTs: number | null = null
/**
 * Channels a plugin gave back. The link or secondary axis that writes one
 * next eases in over HOME_MS from where the channel was last sent, instead of
 * jumping to wherever its own swing is: null until it starts.
 */
const givenBack = new Map<string, { from: number, at: number } | null>()
let heldAxesFailed = false

/** Music source: the stroke's own 0–1 phase, steered onto the beat grid. */
let musicPhase = 0
/** Music variation: strokes counted, what the current one does, and its depth eased in. */
let musicStroke = 0
let musicVar = { times: 1 as 1 | 2, depth: 1 }
let varDepth = 1
/** Variations reshuffle each time the generator starts, so it is not the same pattern every time. */
let varSeed = 0

/**
 * The generator's stroke right now, for plugins (motion.readout): its phase,
 * 0–1 with 0 at the bottom, and its rate, a stroke the music source doubles
 * counted as two (the phase runs twice in its time); null while it isn't
 * stroking.
 */
export function generatorStroke(): { phase: number, spm: number } | null {
  if (!running || spm <= 0)
    return null
  const TWO_PI = Math.PI * 2
  return { phase: (((phase % TWO_PI) + TWO_PI) % TWO_PI) / TWO_PI, spm: spm * musicVar.times }
}

/** This frame's rate and depth as the moves are planned, a doubled stroke included. */
let effSpm = 0
let effDepth = 0
/** The session source in a mood (lib/sessionMoods): this frame's targets, null for the plain mapping. */
const mood = createMoodGenerator()
let moodNow: ReturnType<typeof mood.step> = null
let shapeNow: StrokeShape = 'sine'
const subdivision = createSubdivisionHold()
/** Where the stroke has been, for linked axes that trail it. */
const strokeHistory = createStrokeHistory()
/** Where other axes have been (what they were sent), for axes linked to them. */
const axisHistories = new Map<string, ReturnType<typeof createStrokeHistory>>()
let stopAxisHistory: (() => void) | null = null
// Devices that take moves rather than positions (the Handy, Intiface
// strokers) get one move per half-stroke, planned ahead by their delay.
const unwrap = createPhaseUnwrapper()
const handyPlan = createMovePlanner()
const bpPlan = createMovePlanner()
const ossmPlan = createMovePlanner()
/** Whether generated motion moved them, so stopping only settles a device it was driving. */
let movedHandy = false
let movedBp = false
let movedOssm = false

/** TCode interval hint: how long the device should take to reach the position. */
const SEND_INTERVAL_MS = 40

const TAU = Math.PI * 2

/**
 * Musical slow-down for the music source: strokes per beat are halved rather
 * than scaled, so a held-back stroke still lands on the beat.
 */
function musicDivisor(rateFactor: number): number {
  if (rateFactor >= 0.75)
    return 1
  if (rateFactor >= 0.375)
    return 2
  if (rateFactor >= 0.1875)
    return 4
  return 8
}

/** Signed shortest distance between two 0–1 phases. */
function phaseError(from: number, to: number): number {
  const d = (to - from) % 1
  return d > 0.5 ? d - 1 : d < -0.5 ? d + 1 : d
}

export function useMotionEngine() {
  const motion = useMotionStore()
  const audio = useAudioStore()
  const player = usePlayerStore()
  const script = useScriptStore()
  const { sendPosition, homeAllAxes } = useTCode()
  const { getPulseClock } = useBinauralBeats()
  const control = useSessionControlStore()
  const safety = useSafetyStore()
  const handy = useHandy()
  const bp = useButtplug()
  const ossm = useOssm()
  const latencyMs = useDeviceLatency()

  /**
   * Send this frame's motion to the move-taking devices: a planned move to
   * the next turning point, early by each device's delay, or, for direct
   * (gamepad) control, the stick's target at a steady pace.
   */
  function driveMovers(pos: number, direct: boolean, now: number) {
    const osc = direct ? null : { phase: unwrap.next(phase), spm: effSpm, depth: effDepth, center: strokeCentre(effDepth), shape: shapeNow }
    if (handy.connected.value) {
      // A plugin's path is known ahead: the Handy buffers its points like a
      // script's. The stick and the stroke pad can't be, and go live.
      const path = direct && !motion.handHeld && directDrive.feed ? directDrive.script?.(now) ?? null : null
      handy.followPath(path, now)
      if (path) {
        movedHandy = true
      }
      else {
        const m = osc ? handyPlan.planned(oscillatorMove(osc, handy.leadMs.value)) : handyPlan.direct(pos, now)
        if (m) {
          handy.liveMove(m.pos, m.ms)
          movedHandy = true
        }
      }
    }
    if (bp.connected.value && bp.hasLinear.value) {
      const m = osc ? bpPlan.planned(oscillatorMove(osc, clampLatency(latencyMs.value))) : bpPlan.direct(pos, now)
      if (m) {
        void bp.sendLinear(m.pos, m.ms)
        movedBp = true
      }
    }
    if (ossm.ready.value) {
      const m = osc ? ossmPlan.planned(oscillatorMove(osc, clampLatency(latencyMs.value))) : ossmPlan.direct(pos, now)
      if (m) {
        ossm.move(m.pos, m.ms)
        movedOssm = true
      }
    }
  }

  /**
   * The funscript wins whenever a script is actually playing — the generator
   * must never fight useVideoSync for the same axis.
   */
  // A finger on the phone's stroke pad outranks a playing script.
  const funscriptBusy = computed(() =>
    script.activeScripts.length > 0 && player.isPlaying && !motion.handHeld,
  )

  /**
   * Whether the thing the chosen source derives from is actually running.
   *
   * Without this the generator keeps stroking after the session ends or the
   * audio stops: intensity and beat delta keep their last values, so `session`
   * and `beat` still resolve to a perfectly valid rate with nothing driving
   * them. Manual is the only source that stands on its own.
   */
  const sourceLive = computed(() => {
    switch (motion.source) {
      case 'manual':
        return true
      case 'session':
        return audio.sessionActive.value
      case 'beat':
        return audio.isPlaying.value
      case 'pulse':
        return audio.isPlaying.value && getPulseClock() !== null
      case 'music':
        // Needs a tempo, and the track has to be running for one to mean
        // anything. Deliberately does not require the binaural engine. A
        // tempo tapped with no video (on the wall clock) needs no track.
        return (player.isPlaying && isBeatReady()) || isPageBeatReady() || hasFreeTapTempo()
      default:
        return false
    }
  })

  const shouldRun = computed(() =>
    motion.enabled && motion.isGenerated && sourceLive.value && !funscriptBusy.value,
  )

  /** Target strokes/min for the active source, before ramping and clamping. */
  function targetSpm(): number {
    if (motion.source === 'manual')
      return motion.manualMode === 'direct' ? 0 : motion.manualSpm

    if (motion.source === 'beat') {
      const beat = Math.max(0.1, audio.beatDelta.value)
      const divisor = pickBeatDivisor(beat, motion.beatBandLo, motion.beatBandHi)
      motion.beatDivisor = divisor
      return (beat * 60) / divisor
    }

    if (motion.source === 'music') {
      // A musical subdivision of the tempo, chosen to sit in the band and
      // under the ceiling, and switched only on bar lines. One stroke per beat
      // put most tracks at the ceiling, where every song felt the same.
      const grid = getBeatGrid()
      if (!grid)
        return 0
      const wanted = motion.musicPace === 'auto'
        ? pickStrokesPerBeat(grid.bpm, { lo: motion.beatBandLo, hi: motion.beatBandHi }, motion.maxSpm, grid.energy)
        : paceStrokesPerBeat(motion.musicPace, grid.bpm, motion.maxSpm)
      const k = subdivision.update(grid.beats, wanted)
      motion.musicStrokesPerBeat = k
      motion.musicEnergy = grid.energy
      motion.musicConfidence = grid.confidence
      return grid.bpm * k
    }

    if (motion.source === 'pulse') {
      // Rate comes from the audio clock; phase is taken from it directly below.
      const clock = getPulseClock()
      return clock ? clock.rateHz * 60 : 0
    }

    // session
    return moodNow?.spm ?? spmFromIntensity(audio.intensity.value, motion.minSpm, motion.sessionMaxSpm)
  }

  /** Target depth for the active source. */
  function targetDepth(): number {
    if (motion.source === 'manual')
      return motion.manualDepth
    if (motion.source === 'music') {
      // Loud passages stroke deeper, quiet ones shallower — relative to this
      // track. A shaky beat grid holds back a little until it settles.
      // With "Depth follows the music" off, every stroke is at the deepest.
      const grid = getBeatGrid()
      if (!grid)
        return motion.musicDepthFollows ? motion.minDepth : motion.maxDepth * 0.6
      const d = musicDepth(grid.energy, motion.minDepth, motion.maxDepth, motion.musicDepthFollows)
      return d * (0.6 + 0.4 * grid.confidence)
    }
    return moodNow?.depth ?? depthFromIntensity(audio.intensity.value, motion.minDepth, motion.maxDepth)
  }

  /** Where a stroke `d` deep is centred: the Music source can start its strokes at the bottom instead. */
  function strokeCentre(d: number): number {
    return motion.source === 'music' ? anchoredCentre(d, motion.musicAnchor, motion.center) : moodNow?.center ?? motion.center
  }

  /**
   * The intensity knob and an edge's hold both turn generated motion down:
   * depth fully, rate more gently for the knob (a slow shallow stroke reads
   * as gentler than a fast shallow one, a crawl does not) and fully for the
   * hold. The existing ramps make every change smooth.
   */
  function knobFactors() {
    const knob = clamp(control.intensityScale, 0.1, 1)
    const hold = 1 - clamp(control.holdBack, 0, 1)
    return { depthFactor: knob * hold, rateFactor: (0.6 + 0.4 * knob) * hold }
  }

  /**
   * The channels the playing script writes (useVideoSync): its own, those
   * linked to them, and the ones filled in from its stroke.
   */
  function scriptChannels(): Set<string> {
    const scripted = script.activeScripts.map(s => s.channel)
    // Only which channels resolve matters here, not what they would play.
    const none = { actions: [] }
    const played = new Map(scripted.map(ch => [ch, none]))
    const linked = activeLinks(motion.axisLinks, scripted).map(l => l.channel)
    const fill = motion.synthEnabled && played.has('L0')
      ? synthTargets([...scripted, ...linked], { depth: motion.synthDepth, twist: motion.synthTwist, roll: motion.synthRoll, surge: motion.synthSurge })
      : []
    return new Set([...scripted, ...linked.filter(ch => resolveLinked(ch, played, motion.axisLinks)), ...fill])
  }

  /**
   * One frame of every axis a plugin holds, with the limits L0 lives under.
   * The generator calls this with the stroke's phase step; the standalone loop
   * below calls it with 0 while the generator is off.
   */
  function driveHeld(dt: number, strokeStep: number, depthFactor: number, rateFactor: number): boolean {
    const held = toRaw(motion.heldAxes)
    const channels = Object.keys(held)
    if (!channels.length)
      return false
    let busy = false
    const interval = Math.round(SEND_INTERVAL_MS * (1 + 0.5 * (1 - depthFactor)))
    const device = useDeviceStore()
    // Panic and a playing script outrank the plugin: ease home, whatever it set last.
    const yielding = safety.panicked || funscriptBusy.value
    const driven = funscriptBusy.value ? scriptChannels() : null
    const gone: string[] = []
    for (const ch of channels) {
      const entry = held[ch]
      const home = device.axisConfigs[ch]?.defaultPos ?? 0.5
      // The script writes this channel: send nothing at all, not even the ease home.
      if (driven?.has(ch)) {
        parkAxisRun(motion.heldAxes[ch].run, home)
        if (entry.releasing)
          gone.push(ch)
        continue
      }
      // Through the store, not the raw entry, so the motion panel sees it stop.
      if (yielding && entry.run.mode === 'run')
        stillAxisRun(motion.heldAxes[ch].run)
      // Just stilled, and something has already sent this channel home since
      // (panic, the idle stop, "send every axis to rest"): leave the move to
      // that, rather than ease from where the axis was and fight it.
      if (entry.run.mode === 'still' && entry.run.stillT === undefined && Math.abs((axisPosition[ch] ?? Number.NaN) - home) < 1e-3)
        parkAxisRun(motion.heldAxes[ch].run, home)
      // Settled: stop sending, a playing script may be driving this channel.
      if (entry.run.mode === 'still' && axisSettled(entry.run, home)) {
        if (entry.releasing)
          gone.push(ch)
        continue
      }
      const limits = {
        maxSpm: motion.maxSpm,
        spmRampPerSec: motion.spmRampPerSec,
        depthRampPerSec: motion.depthRampPerSec,
        depthFactor,
        rateFactor,
        home,
      }
      sendPosition(ch, stepAxis(entry.run, limits, strokeStep, dt), interval)
      busy = true
    }
    if (gone.length) {
      const next = { ...held }
      for (const ch of gone) {
        delete next[ch]
        givenBack.set(ch, null)
      }
      motion.heldAxes = next
    }
    return busy
  }

  /** driveHeld, kept from taking the loop that calls it down with it. */
  function driveHeldSafely(dt: number, strokeStep: number, depthFactor: number, rateFactor: number): boolean {
    try {
      return driveHeld(dt, strokeStep, depthFactor, rateFactor)
    }
    catch (err) {
      if (!heldAxesFailed)
        console.error('[motion] driving a plugin\'s axes failed', err)
      heldAxesFailed = true
      return false
    }
  }

  /** A link's or the secondary axes' position on `ch`, eased in from where it was while the channel is freshly given back. */
  function easedBack(ch: string, pos: number, ts: number): number {
    if (!givenBack.size || !givenBack.has(ch))
      return pos
    let e = givenBack.get(ch)
    if (!e) {
      e = { from: axisPosition[ch] ?? pos, at: ts }
      givenBack.set(ch, e)
    }
    const k = Math.max(0, (ts - e.at) / HOME_MS)
    if (k >= 1) {
      givenBack.delete(ch)
      return pos
    }
    return e.from + (pos - e.from) * k * k * (3 - 2 * k)
  }

  /**
   * Held axes must move while the user's stroke is off (a plugin that took the
   * axes only), and the generator only ticks while shouldRun. So a small loop
   * of its own runs while axes are held and the generator is not: the
   * generator drives them itself when it runs (one send per frame, never two),
   * this loop sends nothing else and never touches the user's source, enabled
   * flag or L0. It stops once every held axis has settled (nothing to send),
   * and the watch on the held axes below wakes it when one starts again.
   */
  function axisTick(ts: number) {
    axisRaf = null
    if (running || !Object.keys(toRaw(motion.heldAxes)).length) {
      axisLastTs = null
      return
    }
    const dt = clamp((ts - (axisLastTs ?? ts)) / 1000, 0, 0.1)
    axisLastTs = ts
    const { depthFactor, rateFactor } = knobFactors()
    if (!driveHeldSafely(dt, 0, depthFactor, rateFactor)) {
      axisLastTs = null
      return
    }
    axisRaf = requestFrame(axisTick, DEVICE_BACKSTOP_MS)
  }

  function syncAxisLoop() {
    const want = !running && Object.keys(toRaw(motion.heldAxes)).length > 0
    if (want && axisRaf === null) {
      axisLastTs = null
      axisRaf = requestFrame(axisTick, DEVICE_BACKSTOP_MS)
    }
    else if (!want && axisRaf !== null) {
      cancelFrame(axisRaf)
      axisRaf = null
    }
  }

  function tick(ts: number) {
    if (!running)
      return

    if (lastTs === null)
      lastTs = ts
    // Clamp dt so a backgrounded tab doesn't resume with a huge phase jump.
    const dt = clamp((ts - lastTs) / 1000, 0, 0.1)
    lastTs = ts

    const { depthFactor, rateFactor } = knobFactors()
    const divisor = motion.source === 'music' ? musicDivisor(rateFactor) : 1

    moodNow = motion.source === 'session'
      ? mood.step(sessionMood.value, dt, { intensity: audio.intensity.value, phase: audio.phase.value, minSpm: motion.minSpm, maxSpm: motion.sessionMaxSpm, minDepth: motion.minDepth, maxDepth: motion.maxDepth, center: motion.center }, sessionStyle.value)
      : null
    moodDoing.value = moodNow?.doing ?? null

    // Ramp toward the targets rather than snapping — this is the main
    // hardware-safety guard alongside the maxSpm ceiling.
    const rawSpm = targetSpm()
    const wantSpm = clamp(motion.source === 'music' ? rawSpm / divisor : rawSpm * rateFactor, 0, motion.maxSpm)
    const wantDepth = clamp(targetDepth() * depthFactor, 0, 1)
    spm = rampToward(spm, wantSpm, motion.spmRampPerSec, dt)
    depth = rampToward(depth, wantDepth, motion.depthRampPerSec, dt)

    if (motion.source === 'music') {
      // Steer our own phase onto the grid instead of copying it: a grid that
      // gets nudged, or a switch of subdivision, eases in over a stroke or two
      // and the rate never exceeds the ceiling while catching up.
      const grid = getBeatGrid()
      const k = (motion.musicStrokesPerBeat || 1) / divisor
      const before = musicPhase
      if (grid) {
        const strokes = grid.beats * k
        musicPhase = steerPhase(musicPhase, strokes - Math.floor(strokes), Math.max(spm, 1) / 60, dt, {
          maxRateHz: motion.maxSpm / 60,
        })
      }
      // A new stroke: decide what it does (plain, doubled, short). Only at
      // the start of one, where every kind of stroke is at the same point.
      if (musicPhase < before - 0.5) {
        musicStroke++
        musicVar = strokeVariation(musicStroke, motion.musicVariation, spm * 2 <= motion.maxSpm, varSeed)
      }
      // Two strokes in this one's time: the same start and end, twice as fast.
      const frac = (musicPhase * musicVar.times) % 1
      phase = frac * Math.PI * 2
      // Depth eases to a short stroke rather than jumping at the turn.
      varDepth = rampToward(varDepth, musicVar.depth, 2.5, dt)
    }
    else {
      musicVar = { times: 1, depth: 1 }
      varDepth = 1
    }
    if (motion.source !== 'music') {
      // Locked to the pulse: read the audio clock's phase rather than
      // integrating our own, so the stroke is in step with what is heard —
      // but only while that clock runs under the ceiling. Copying a faster
      // clock's phase used to bypass maxSpm entirely.
      // Slowed by the knob or an edge, it lets go of the clock and steers
      // after it instead, then locks again once back in step — copying the
      // clock's phase straight away would jump the stroke.
      const locked = motion.source === 'pulse' ? getPulseClock() : null
      if (locked && locked.rateHz * 60 <= motion.maxSpm) {
        const own = phase / TAU
        if ((rateFactor >= 0.999 && Math.abs(phaseError(own, locked.phase)) < 0.03) || depth < 0.02)
          phase = locked.phase * TAU
        else
          phase = steerPhase(own, locked.phase, locked.rateHz * rateFactor, dt, { maxRateHz: motion.maxSpm / 60 }) * TAU
      }
      else {
        phase = advancePhase(phase, spm, dt)
      }
    }

    // Direct control bypasses the oscillator entirely: the stick *is* the
    // position. Still ramped, so a flick of the thumb cannot snap the axis.
    let pos: number
    const direct = motion.source === 'manual' && motion.manualMode === 'direct'
    if (direct) {
      // A plugin's path (motion.direct), unless a finger on the stroke pad has it.
      const feed = motion.handHeld ? null : directDrive.feed
      const full = applyDepth(feed ? clamp(feed(ts), 0, 1) : motion.gamepadPosition, motion.center, 1)
      const want = motion.center + (full - motion.center) * depthFactor
      // Limit travel speed to the same ceiling the oscillator obeys.
      const maxTravelPerSec = (motion.maxSpm / 60) * 2
      pos = rampToward(motion.currentPos, want, maxTravelPerSec, dt)
    }
    else {
      shapeNow = moodNow ? mood.shapeAt(phase) : motion.shape
      const unit = strokePosition(phase, shapeNow)
      pos = applyDepth(unit, strokeCentre(depth * varDepth), depth * varDepth)
    }

    // Turned down, give the device a little longer to reach each point, so
    // the gentler motion is also a softer one.
    const interval = Math.round(SEND_INTERVAL_MS * (1 + 0.5 * (1 - depthFactor)))
    effSpm = spm * musicVar.times
    effDepth = depth * varDepth
    // Sample synchronously without advancing the generator or the mood's state.
    const phaseStep = (ms: number) => TAU * effSpm * ms / 60000
    const ahead = direct
      ? undefined
      : (ms: number) =>
          applyDepth(strokePosition(phase + phaseStep(ms), shapeNow), strokeCentre(effDepth), effDepth)
    sendPosition('L0', pos, interval, { ahead })
    driveMovers(pos, direct, ts)

    // However the phase moved this frame (advanced, wrapped, steered or locked
    // to a clock), carry the same step into the slow phase, taking the short way round.
    let step = (((phase - lastPhase) % TAU) + TAU) % TAU
    if (step > Math.PI)
      step -= TAU
    lastPhase = phase
    slowPhase = (slowPhase + step + 4 * TAU) % (4 * TAU)

    driveHeldSafely(dt, step, depthFactor, rateFactor)
    const held = toRaw(motion.heldAxes)

    // Linked axes follow the stroke as it was their delay ago (a lead can't
    // be known ahead here, so it plays as none).
    strokeHistory.push(ts, pos)
    const links = activeLinks(motion.axisLinks, [])
    for (const link of links) {
      if (link.channel in held)
        continue
      const source = link.source ?? 'L0'
      const history = source === 'L0' ? strokeHistory : axisHistories.get(source)
      const at = history?.at(ts, link.delayMs) ?? null
      if (at !== null) {
        const value = easedBack(link.channel, linkedPosition(at, link), ts)
        const linkedAhead = ahead && source === 'L0' && !givenBack.has(link.channel)
          ? (ms: number) => {
              const offset = ms - Math.max(0, link.delayMs)
              const stroke = offset >= 0 ? ahead(offset) : strokeHistory.at(ts, -offset) ?? at
              return linkedPosition(stroke, link)
            }
          : undefined
        sendPosition(link.channel, value, interval, { ahead: linkedAhead })
      }
    }

    if (motion.secondaryAxes) {
      // Offset rotations so they read as a related motion, not a copy of L0.
      const rotate = (channel: string, scale: number, offset: number) => {
        if (channel in held || links.some(l => l.channel === channel))
          return
        const sample = (ms: number) => applyDepth(
          strokePosition((slowPhase + phaseStep(ms)) * scale + offset, 'sine'),
          0.5,
          depth * motion.secondaryDepth,
        )
        const value = easedBack(channel, sample(0), ts)
        sendPosition(channel, value, interval, { ahead: direct || givenBack.has(channel) ? undefined : sample })
      }
      rotate('R0', 0.5, Math.PI / 2)
      rotate('R1', 0.25, 0)
    }

    if (motion.vibrateFromIntensity)
      sendPosition('V0', clamp(audio.intensity.value * depthFactor, 0, 1), interval)

    motion.currentSpm = spm
    motion.currentDepth = depth
    motion.currentPos = pos

    rafId = requestFrame(tick, DEVICE_BACKSTOP_MS)
  }

  function start() {
    if (running)
      return
    running = true
    syncAxisLoop()
    lastTs = null
    strokeHistory.clear()
    axisHistories.clear()
    // What any axis but the stroke is sent, kept for the axes linked to it.
    stopAxisHistory?.()
    stopAxisHistory = addAxisListener((channel, position) => {
      if (channel === 'L0' || !motion.axisLinks.some(l => l.on && l.source === channel))
        return
      let h = axisHistories.get(channel)
      if (!h) {
        h = createStrokeHistory()
        axisHistories.set(channel, h)
      }
      h.push(performance.now(), position)
    })
    rafId = requestFrame(tick, DEVICE_BACKSTOP_MS)
  }

  /**
   * Ease the depth to zero before releasing the axis, so stopping settles the
   * device instead of dropping it wherever the phase happened to be.
   */
  function stop(home = true) {
    if (!running)
      return
    running = false
    syncAxisLoop()
    stopAxisHistory?.()
    stopAxisHistory = null
    if (rafId !== null) {
      cancelFrame(rafId)
      rafId = null
    }
    lastTs = null
    spm = 0
    depth = 0
    musicPhase = 0
    musicStroke = 0
    musicVar = { times: 1, depth: 1 }
    varDepth = 1
    varSeed = Math.floor(Math.random() * 1e9)
    subdivision.reset()
    mood.reset()
    moodNow = null
    moodDoing.value = null
    unwrap.reset()
    handyPlan.reset()
    bpPlan.reset()
    ossmPlan.reset()
    // Let go of a path: a script taking over gets the Handy straight back.
    handy.followPath(null)
    if (home && movedHandy)
      handy.liveRest()
    if (home && movedBp)
      void bp.sendLinear(useDeviceStore().axisConfigs.L0?.defaultPos ?? 0.5, 600)
    if (movedOssm) {
      ossm.halt()
      if (home)
        ossm.move(useDeviceStore().axisConfigs.L0?.defaultPos ?? 0.5, 800)
    }
    movedHandy = false
    movedBp = false
    movedOssm = false
    motion.musicStrokesPerBeat = 0
    motion.currentSpm = 0
    motion.currentDepth = 0
    if (home)
      void homeAllAxes(600, new Set(Object.keys(toRaw(motion.heldAxes))))
  }

  watch(shouldRun, (run) => {
    if (run)
      start()
    // A script taking over sends its own position at once: no detour to rest.
    else
      stop(!funscriptBusy.value)
  }, { immediate: true })

  // A held axis that starts, stills or is given back may need frames again:
  // through the store, so the per-frame stepping (on the raw runs) triggers nothing.
  watch(() => Object.entries(motion.heldAxes).map(([ch, h]) => `${ch}:${h.run.mode}:${h.releasing ? 1 : 0}`).join(' '), syncAxisLoop, { immediate: true })

  return {
    start,
    stop,
    shouldRun,
    sourceLive,
    funscriptBusy,
    /** Exposed for tests and the panel readout. */
    state: () => ({ phase, spm, depth }),
  }
}
