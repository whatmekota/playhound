import type { Ref } from 'vue'
import type { MediaClock } from '~/lib/externalClock'
import type { FunscriptAction } from '~/lib/funscriptParser'
import type { LoopSpan } from '~/lib/loopWrap'
import type { ScaledScript } from '~/lib/scriptScale'
import { useLocalStorage } from '@vueuse/core'
import { onUnmounted, ref } from 'vue'
import { activeLinks, resolveLinked } from '~/lib/axisLink'
import { advanceTwistPhase, estimateVelocity, synthAxes, synthTargets } from '~/lib/axisSynth'
import { cancelFrame, DEVICE_BACKSTOP_MS, requestFrame } from '~/lib/frames'
import { interpolatePosition, nextActionAt } from '~/lib/funscriptParser'
import { clampHeadphoneDelay, scriptLead } from '~/lib/latency'
import { isLoopWrap, loopAt, loopedView, loopSpanOf, shiftSpan } from '~/lib/loopWrap'
import { KEYS } from '~/lib/persist'
import { backOff, intensityParams, sampleScaled, scaleScript } from '~/lib/scriptScale'
import { createSteadyClock } from '~/lib/steadyClock'
import { frameCommand, holdCommand, SEND_INTERVAL_MS } from '~/lib/tcodeEncoder'
import { capMove, ceilingPerMs, motionFilters } from '~/plugins/filters'
import { useMotionStore } from '~/stores/motionStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { quietStim, stimClock } from './stimQuiet'
import { useButtplug } from './useButtplug'
import { estimTrack } from './useEstim'
import { useHandy } from './useHandy'
import { useOssm } from './useOssm'
import { useTCode } from './useTCode'

let latency: Ref<number> | null = null
let headphones: Ref<number> | null = null

/**
 * What the device follows: the <video>, or the clock of a video playing in
 * another app (playbackStore.playExternal), which reads the same. The
 * session recorder times a take by it.
 */
let attachedVideo: MediaClock | null = null
export function syncedVideo(): MediaClock | null {
  return attachedVideo
}

/**
 * The stretch of video playing round and round, ms, or null: an A–B loop
 * that is on, or the <video> looping by itself (Repeat one, VideoPlayer).
 * Only a video of our own loops: another app's clock has no loop to read.
 */
export function loopSpanNow(): LoopSpan | null {
  const v = attachedVideo as (MediaClock & { loop?: boolean, duration?: number }) | null
  if (!v || !('loop' in v))
    return null
  const player = usePlayerStore()
  return loopSpanOf(
    { on: player.loopActive, start: player.loopStart, end: player.loopEnd },
    { loops: !!v.loop, duration: Number.isFinite(v.duration) ? v.duration! : player.videoDuration },
  )
}

/**
 * The longest a loop's turn keeps the Handy waiting for the video to play
 * on, ms: a jump that never lands stops it like any other seek.
 */
const WRAP_HOLD_MS = 3000

/**
 * Global device latency in ms, on top of every script's own offset and with
 * the same sign: positive reads the script that much further ahead, for a
 * device that arrives late. It is wall-clock time, so it is scaled by the
 * playback rate before being added to video time.
 *
 * Only the device path uses it. The script pulse (useScriptPulse) stays on
 * script offset alone: the audio has no device lag to make up, and with the
 * device compensated, the strokes are felt at video time + offset — exactly
 * where the pulse already sits.
 */
export function useDeviceLatency(): Ref<number> {
  latency ??= useLocalStorage<number>(KEYS.deviceLatency.key, 0)
  return latency
}

/**
 * Headphone delay in ms (lib/latency.ts): sound that reaches wireless
 * headphones late, which every device waits for, the Handy, toys, e-stim and
 * device players over the OFS server included. Kept apart from the device
 * latency, which the calibration sets: the two are different delays, and
 * changing headphones shouldn't mean calibrating again.
 */
export function useHeadphoneDelay(): Ref<number> {
  headphones ??= useLocalStorage<number>(KEYS.headphoneDelay.key, 0)
  return headphones
}

/**
 * How far ahead of the video's clock the devices read their scripts, ms of
 * wall-clock time: the device latency less the headphone delay
 * (lib/latency.ts scriptLead). Read it here rather than adding the two
 * yourself, so each is applied once.
 */
export function deviceLeadMs(): number {
  return scriptLead(useDeviceLatency().value, useHeadphoneDelay().value)
}

/** The headphone delay alone, ms: for the Handy and stim tracks, which don't take the device latency. */
export function headphoneDelayMs(): number {
  return clampHeadphoneDelay(useHeadphoneDelay().value)
}

/**
 * Each script's gentler version for the current knob setting, built once per
 * script per knob change rather than per frame. Keyed by the actions array,
 * so a reloaded or edited script simply misses and is rebuilt.
 */
const scaledCache = new WeakMap<FunscriptAction[], { knob: number, scaled: ScaledScript }>()

function scaledFor(actions: FunscriptAction[], knob: number): ScaledScript {
  const hit = scaledCache.get(actions)
  if (hit && hit.knob === knob)
    return hit.scaled
  const scaled = scaleScript(actions, intensityParams(knob))
  scaledCache.set(actions, { knob, scaled })
  return scaled
}

/**
 * Channels whose position is a level rather than a place (vibration,
 * suction): turning these down means toward zero, not toward a centre.
 */
function isLevelChannel(channel: string): boolean {
  return channel[0] === 'V' || channel[0] === 'A'
}

/** The video's time standing still this long, while meant to play, is a stall. */
const STILL_MS = 60

export function useVideoSync() {
  const control = useSessionControlStore()
  const scriptStore = useScriptStore()
  const motion = useMotionStore()
  const { sendPosition, homeAllAxes } = useTCode()
  const bp = useButtplug()
  const handy = useHandy()
  const ossm = useOssm()
  /**
   * Buttplug linear strokers take "go to P over D ms" rather than a stream of
   * positions, so the stroke is sent once per script action, aimed at the
   * next one. Nothing called sendLinear before, so Intiface strokers never
   * moved. NaN means "send on the next frame" (start, seek).
   */
  let bpSegmentAt = Number.NaN

  let rafId: number | null = null
  let videoEl: MediaClock | null = null
  const syncing = ref(false)

  let snap = true
  /** When the video's time last moved (performance.now()). */
  let stillSince = 0
  const clock = createSteadyClock()
  let prevVideoMs = -1
  let wasHolding = false
  let lastDir: Record<string, number> = {}
  /** Where the video last played (ms; not paused, not seeking), to tell a loop going round from a seek. */
  let playedMs = Number.NaN
  /**
   * When the loop went round (performance.now()), until the video plays on
   * from its start; null otherwise. That turn is no seek for the devices:
   * the script carries on (lib/loopWrap), with no soft start, and the
   * Handy is not stopped for it.
   */
  let wrapAt: number | null = null

  // Derived-axis state, kept across frames so twist turns continuously and
  // velocity is measured rather than guessed.
  let twistPhase = 0
  let prevStrokePos: number | null = null
  let prevTs = 0

  function synthConfig() {
    return {
      depth: motion.synthDepth,
      twist: motion.synthTwist,
      roll: motion.synthRoll,
      surge: motion.synthSurge,
    }
  }

  /**
   * Fill the axes the script leaves idle, from the stroke axis.
   *
   * Only ever writes channels the script does not drive — a scripted twist
   * always wins over an invented one.
   */
  function driveDerivedAxes(strokePos: number, dtSec: number) {
    if (!motion.synthEnabled)
      return

    const cfg = synthConfig()
    // Linked axes count as driven: a link the user set up wins over a made-up fill.
    const scripted = scriptStore.activeScripts.map(s => s.channel)
    const linked = activeLinks(motion.axisLinks, scripted).map(l => l.channel)
    const targets = synthTargets([...scripted, ...linked], cfg)
    if (!targets.length)
      return

    const velocity = prevStrokePos === null
      ? 0
      : estimateVelocity(prevStrokePos, strokePos, dtSec)

    // Turn at the stroke's own rate, inferred from how fast it is moving.
    const strokeHz = Math.abs(velocity) * 1.5
    twistPhase = advanceTwistPhase(twistPhase, strokeHz, dtSec)

    const derived = synthAxes({ pos: strokePos, velocity, twistPhase }, cfg)
    for (const channel of targets) {
      const value = derived[channel]
      if (value !== undefined)
        sendPosition(channel, value, SEND_INTERVAL_MS)
    }
  }

  /** Device latency less the headphone delay, in video milliseconds at this playback rate. */
  function leadMs(speed: number) {
    return deviceLeadMs() * (speed || 1)
  }

  /** The headphone delay in video milliseconds at this playback rate. */
  function waitMs(speed: number) {
    return headphoneDelayMs() * (speed || 1)
  }

  function attach(el: MediaClock) {
    videoEl = el
    attachedVideo = el
  }

  function start() {
    if (syncing.value)
      return
    syncing.value = true
    bpSegmentAt = Number.NaN
    prevVideoMs = -1
    playedMs = Number.NaN
    wrapAt = null
    stillSince = 0
    wasHolding = false
    lastDir = {}
    snap = true
    clock.reset()
    if (motion.softStart)
      control.softStart()
    tick()
  }

  function stop() {
    syncing.value = false
    // A stim track stops with the video, without waiting for the clock to go
    // stale, and e-stim goes quiet at once (a pause, the end, a reload).
    if (videoEl)
      stimClock(videoEl.currentTime * 1000 - waitMs(videoEl.playbackRate), videoEl.playbackRate, false)
    quietStim()
    prevStrokePos = null
    prevTs = 0
    prevVideoMs = -1
    playedMs = Number.NaN
    wrapAt = null
    stillSince = 0
    wasHolding = false
    lastDir = {}
    snap = true
    if (rafId !== null) {
      cancelFrame(rafId)
      rafId = null
    }
    homeAllAxes(500)
    ossm.halt()
    // A plugin's path playing over a video without a script is the motion engine's.
    if (!handy.followingPath.value)
      handy.halt()
  }

  function holdsNow(): number {
    return 1 - (1 - control.holdBack) * (1 - control.softHold)
  }

  /**
   * Where a script puts an axis at `ms`, after the intensity knob and any
   * running edge. The knob reshapes the script (shorter, slower strokes on
   * the same beats); the edge's hold then shrinks every stroke toward its
   * centre, smoothly, frame by frame.
   */
  function positionAt(channel: string, actions: FunscriptAction[], ms: number, filtered = true): number {
    const knob = control.intensityScale
    const hold = holdsNow()
    // Plugins' filters reshape the script itself; the knob's scaling of a
    // level and an edge's hold come after them, so the user's controls win.
    const filter = (p: number) => (filtered && motionFilters.active() ? motionFilters.apply(p, channel, ms) : p)
    if (isLevelChannel(channel)) {
      const { pos } = sampleScaled(scaledFor(actions, 1), ms)
      return filter(pos) * Math.max(0, Math.min(1, knob)) * (1 - hold)
    }
    const pos = filter(sampleScaled(scaledFor(actions, knob), ms).pos)
    // An edge settles the device toward the middle of its range. Shrinking
    // toward each stroke's own centre kept it travelling between strokes
    // whose centres differ, so a "held" script still moved ~40% of its range.
    // The ramp in/out is smooth (see edging.ts), so this never jumps.
    return hold > 0 ? backOff(pos, 0.5, hold) : pos
  }

  /**
   * Where the stroke should be at `to`, held by the speed rule for filters:
   * no faster than the script itself goes from `from` to `to`, or than the
   * speed ceiling, whichever is more. Unfiltered, as it is.
   */
  function cappedTarget(channel: string, actions: FunscriptAction[], from: number, to: number, fromPos: number, speed: number): number {
    const toPos = positionAt(channel, actions, to)
    if (!motionFilters.active())
      return toPos
    const rawFrom = positionAt(channel, actions, from, false)
    const rawTo = positionAt(channel, actions, to, false)
    // Script time runs `speed` times faster than the wall clock the ceiling is in.
    return capMove(fromPos, toPos, rawFrom, rawTo, (to - from) / (speed || 1), ceilingPerMs(motion.maxSpm))
  }

  function sendAxis(
    channel: string,
    actions: FunscriptAction[],
    ms: number,
    speed: number,
    nextAt: number | null,
    hold: boolean,
  ): number {
    const pos = positionAt(channel, actions, ms)
    if (hold) {
      const cmd = holdCommand(pos)
      sendPosition(channel, cmd.pos, cmd.interval, { force: snap })
      return pos
    }
    const end = nextAt === null ? null : cappedTarget(channel, actions, ms, nextAt, pos, speed)
    const cmd = frameCommand(pos, end, nextAt, ms, speed)
    const dir = Math.sign((end ?? pos) - pos)
    const reversal = lastDir[channel] !== undefined && dir !== 0 && dir !== lastDir[channel]
    lastDir[channel] = dir
    sendPosition(channel, cmd.pos, cmd.interval, { reported: pos, force: reversal })
    return pos
  }

  function tick() {
    if (!syncing.value || !videoEl)
      return

    // The phone's stroke pad has the device (useStrokePad): the script waits
    // and picks up where the video is once the finger lets go, the way it
    // does after a seek.
    if (motion.handHeld) {
      snap = true
      lastDir = {}
      bpSegmentAt = Number.NaN
      rafId = requestFrame(tick, DEVICE_BACKSTOP_MS)
      return
    }

    const rawMs = videoEl.currentTime * 1000
    const speed = videoEl.playbackRate

    const now = performance.now()
    // Stalled (buffering, a frame that will not decode): hold where it is.
    // Judged by time, not frames: on a fast screen currentTime can sit on
    // one value for two or three frames while playing perfectly well, and
    // holding then puts a flat spot and a jump into every stroke.
    if (rawMs !== prevVideoMs) {
      prevVideoMs = rawMs
      stillSince = now
    }
    const hold = snap || now - stillSince >= STILL_MS
    const settle = hold && !wasHolding
    wasHolding = hold

    // A loop going round (Repeat one, an A–B loop): the jump from its end to
    // its start, seen here or by onSeeking, whichever comes first. It is over
    // once the video plays on from the start.
    const span = loopSpanNow()
    const playing = !videoEl.paused && !videoEl.seeking
    if (wrapAt === null && rawMs < playedMs && wraps(span, rawMs))
      wrapAt = now
    if (wrapAt !== null && ((playing && !hold) || now - wrapAt > WRAP_HOLD_MS))
      wrapAt = null
    if (playing)
      playedMs = rawMs

    // Positions come off a steadied clock: currentTime itself moves in uneven
    // steps, which would put a wobble into every stroke (lib/steadyClock).
    const timeMs = clock.read(rawMs, now, speed, !hold && !videoEl.paused && !videoEl.seeking)
    // A stim track keeps to the video's own time (useEstim), as it is heard:
    // late by the headphone delay, like the sound.
    stimClock(rawMs - waitMs(speed), speed, !hold && !videoEl.paused && !videoEl.seeking)
    const dtSec = prevTs ? Math.min(0.1, (now - prevTs) / 1000) : 0
    prevTs = now
    let strokePos: number | null = null
    /** Each scripted axis's actions and time, for the axes linked to it. */
    const played = new Map<string, { actions: FunscriptAction[], ms: number }>()

    const lead = leadMs(speed)
    // In a loop the script is read the same way round, so its end leads into
    // its start (lib/loopWrap); out of one, as it is.
    const loop = loopAt(span, timeMs)
    for (const script of scriptStore.activeScripts) {
      const { channel, parsed, offsetMs } = script
      if (parsed.actions.length === 0)
        continue
      const actions = loopedView(parsed.actions, shiftSpan(loop, offsetMs ?? 0))

      const adjustedMs = timeMs + (offsetMs ?? 0) + lead
      const nextAt = nextActionAt(actions, adjustedMs)
      const pos = sendAxis(channel, actions, adjustedMs, speed, nextAt, hold)
      played.set(channel, { actions, ms: adjustedMs })

      if (channel === 'L0') {
        strokePos = pos
        // The Handy plays the script itself: it is only told where the video
        // is and how deep an edge is. Buffering stops it, and its own offset
        // stands in for the device latency; the headphone delay still holds it back.
        // A loop going round is not a stop: it is told nothing until the video
        // plays on from the start, and then to play from there (as after a seek).
        if (wrapAt === null) {
          handy.follow({
            playing: playing && videoEl.readyState >= 3,
            at: timeMs + (offsetMs ?? 0) - waitMs(speed),
            rate: speed,
            // Edges only: the Handy moves between points at its own pace, so a
            // resume needs no soft start, and under Whole script any hold stops it.
            hold: control.holdBack,
          })
        }
        if (settle) {
          void bp.sendLinear(pos, SEND_INTERVAL_MS)
          // Not told to go back to where the video stands: it finishes the piece it is on, then waits.
          ossm.halt()
          bpSegmentAt = Number.NaN
        }
        else if (!hold && nextAt !== null && nextAt !== bpSegmentAt) {
          bpSegmentAt = nextAt
          const target = cappedTarget(channel, actions, adjustedMs, nextAt, pos, speed)
          const ms = Math.max(0, (nextAt - adjustedMs) / speed)
          void bp.sendLinear(target, ms)
          ossm.move(target, ms)
        }
      }
    }

    // restim's scripts shape the e-stim signal, never a device: read as
    // written, timed like the stroke. The knob and edges reach them through
    // the e-stim volume, which already follows both.
    for (const script of scriptStore.estimScripts) {
      const { channel, parsed, offsetMs } = script
      if (parsed.actions.length)
        estimTrack(channel, interpolatePosition(loopedView(parsed.actions, shiftSpan(loop, offsetMs ?? 0)), timeMs + (offsetMs ?? 0) + lead))
    }

    // Linked axes play the script of the axis they follow (or what that one
    // follows in turn), shifted and mapped, through the same path as a script
    // of their own: knob, edges and filters included.
    if (played.size) {
      for (const link of activeLinks(motion.axisLinks, [...played.keys()])) {
        const linked = resolveLinked(link.channel, played, motion.axisLinks)
        if (linked)
          sendAxis(link.channel, linked.actions, linked.ms, speed, nextActionAt(linked.actions, linked.ms), hold)
      }
    }

    if (strokePos !== null) {
      driveDerivedAxes(strokePos, dtSec)
      prevStrokePos = strokePos
    }

    snap = false
    rafId = requestFrame(tick, DEVICE_BACKSTOP_MS)
  }

  /** A jump to `ms` while playing is the loop going round: from near its end to its start. */
  function wraps(span: LoopSpan | null, ms: number): boolean {
    return !!videoEl && !videoEl.paused && isLoopWrap(playedMs, ms, span, videoEl.playbackRate)
  }

  /**
   * A seek has begun: e-stim goes quiet before the stroke, restim's scripts
   * and the stim track jump with the video (stimQuiet). A jump played out
   * loud through a stim box is a pop. A loop going round is one too, for
   * e-stim: its track and scripts jump with the video all the same.
   */
  function onSeeking() {
    quietStim()
    if (videoEl && syncing.value)
      wrapAt = wraps(loopSpanNow(), videoEl.currentTime * 1000) ? (wrapAt ?? performance.now()) : null
  }

  function onSeeked() {
    // Again on landing: the fade-in waits for the video to play from there.
    // (A video playing in another app only says it has seeked.)
    quietStim()
    bpSegmentAt = Number.NaN
    clock.reset()
    // After seek, immediately send current position without waiting for next RAF
    if (!videoEl || !syncing.value)
      return
    // Not for a loop going round: the script carries on from the end into
    // the start, where easing in again left the first second or two of each
    // turn barely moving.
    if (motion.softStart && wrapAt === null)
      control.softStart()
    const timeMs = videoEl.currentTime * 1000
    const speed = videoEl.playbackRate
    const lead = leadMs(speed)
    const loop = loopAt(loopSpanNow(), timeMs)
    snap = true
    prevVideoMs = timeMs
    // Still until the new frame plays: hold from the first tick on.
    stillSince = performance.now() - STILL_MS
    wasHolding = false
    lastDir = {}
    for (const script of scriptStore.activeScripts) {
      const { channel, parsed, offsetMs } = script
      const adjustedMs = timeMs + (offsetMs ?? 0) + lead
      if (parsed.actions.length === 0)
        continue
      const actions = loopedView(parsed.actions, shiftSpan(loop, offsetMs ?? 0))
      sendAxis(channel, actions, adjustedMs, speed, nextActionAt(actions, adjustedMs), true)
    }
    snap = false
  }

  onUnmounted(() => {
    stop()
  })

  return { attach, start, stop, onSeeking, onSeeked, syncing }
}
