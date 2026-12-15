/**
 * E-stim audio output (experimental): the stroke as a stereo carrier on a
 * sound output of its own, for a stim box with an audio input.
 *
 * The maths (what each channel gets, how fast the volume may move) is in
 * lib/estim.ts. This wires it to Web Audio: two oscillators (the carrier's
 * sine and cosine) into four gains (left and right, sine and cosine part),
 * merged to stereo, through one master gain, on an AudioContext sent to the
 * output the user picked (setSinkId), never the default one the video uses.
 *
 * Safety:
 * - Nothing runs until Start, and Start is never remembered: every launch
 *   starts disarmed. The volume settings are remembered.
 * - Every gain change is a ramp. The master volume follows stepLevel: a slow
 *   start from silence (the user's fade-in), fast falls, the user's ceiling,
 *   and silence when the stroke stops (pause, stop) or nothing drives it.
 *   Under it, a track's restim volume script, or else the fade while the
 *   stroke holds still (stepStill), only ever takes it down.
 *
 * Left and right can be swapped (swapLR), for a stim track made the other
 * way round, or a box wired so: a crossfade (lib/estim SWAP_SEC), the
 * carrier's mix swapped in the tick and the track's two channels through a
 * small matrix (straight and crossed gains) in the graph.
 *
 * restim's scripts ("Track.alpha.funscript"…) reach it from the script
 * player (estimTrack), never a device: alpha and beta place the sensation
 * instead of the stroke, volume sets how loud within the master, and
 * frequency sets the carrier.
 *
 * A stim track (an audio file made for the box, next to the video:
 * lib/stimTracks, stimTrackStore) plays in place of all that, through the
 * same master, so the volume, the limit, the fades and panic hold for it as
 * they do for the carrier. It plays in an <audio> whose sound goes only into
 * this graph, and keeps to the video's time (stimClock, followStep).
 * - A break in the video (a seek, a pause, the end, another video or none;
 *   stimQuiet) fades the master to silence fast, in tens of milliseconds
 *   (QUIET_MS), and holds everything that would jump until it has: the mix,
 *   the carrier, and the stim track's place, file and source. A pop or a
 *   crackle is a jump played out loud. It stays silent until the video plays
 *   again, then starts from silence with the fade-in. The track's <audio> is
 *   only ever paused, moved or given another file in silence.
 * - Each update also schedules a fade to silence half a second later, so if
 *   the page stops updating (hung, or a hidden browser tab) the output fades
 *   out by itself.
 * - Panic (estimPanic, called from useSafety) cuts the master to zero at
 *   once, disarms, and suspends the audio; only Start brings it back.
 * - The chosen output disappearing (unplugged) does the same.
 */

import type { EstimMapping, LevelState, OutputDevice, StereoMix, StillState } from '~/lib/estim'
import { useLocalStorage } from '@vueuse/core'
import { computed, effectScope, reactive, ref, shallowRef } from 'vue'
import { CARRIER_DEFAULT_HZ, clampCarrier, DEADMAN_FADE_SEC, DEADMAN_HOLD_SEC, fromScript, isLive, LIVE_MS, mixFor, mixForPoint, MOVING, outputProblem, QUIET_MS, quietHolds, RESTIM_RANGES, SILENCE, SILENT, START_SEC, stepLevel, stepStill, stepSwap, STILL_AFTER_DEFAULT_SEC, swapMix } from '~/lib/estim'
import { KEYS } from '~/lib/persist'
import { createAxisModel } from '~/lib/recording'
import { followStep, pastEnd, TRACK_SEEK_WAIT_MS } from '~/lib/stimTracks'
import { useSafetyStore } from '~/stores/safetyStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useStimTrackStore } from '~/stores/stimTrackStore'
import { lastStimBreak, stimVideo } from './stimQuiet'
import { addAxisListener } from './useTCode'

export interface EstimSettings {
  /** 0–1 of full scale; never above the ceiling. */
  volume: number
  /** The user's hard limit, 0–1 of full scale. */
  ceiling: number
  carrierHz: number
  mapping: EstimMapping
  /** The sound output's deviceId, and its name when it was picked. */
  sinkId: string
  sinkLabel: string
  /** A stroke holding still this long fades out, s; 0 never (stepStill). */
  stillSec: number
  /** How long a start from silence takes, s; never under START_SEC. */
  fadeInSec: number
  /** Left and right swapped, the stim track's and the signal's alike (stepSwap). */
  swapLR: boolean
}

export const ESTIM_DEFAULTS: EstimSettings = {
  volume: 0.1,
  ceiling: 0.25,
  carrierHz: CARRIER_DEFAULT_HZ,
  mapping: 'threephase',
  sinkId: '',
  sinkLabel: '',
  stillSec: STILL_AFTER_DEFAULT_SEC,
  fadeInSec: START_SEC,
  swapLR: false,
}

const TICK_MS = 25
const TICK_SEC = TICK_MS / 1000
/** Panel readouts refresh at this rate, not every tick. */
const METER_EVERY = 4

// ─── Shared state (one output for the whole app) ─────────────────────────────

let settingsRef: ReturnType<typeof useLocalStorage<EstimSettings>> | null = null
function settings() {
  // In a scope of its own: made inside a panel, it must outlive the panel.
  settingsRef ??= effectScope(true).run(() => useLocalStorage<EstimSettings>(KEYS.estim.key, { ...ESTIM_DEFAULTS }, { mergeDefaults: true }))!
  return settingsRef
}

/** Started by the user and not stopped since. Deliberately not persisted. */
const armed = ref(false)
/** Why it last stopped on its own, for the panel. */
const stoppedBy = ref<'panic' | 'output-lost' | 'error' | null>(null)
const error = ref<string | null>(null)
const outputs = shallowRef<OutputDevice[]>([])
/** Whether the outputs carry names (browsers hide them until a media permission). */
const namesShown = ref(false)
const meter = reactive({
  level: 0,
  left: 0,
  right: 0,
  starting: false,
  live: false,
  position: 0.5,
  /** Faded out: the stroke holds still. */
  still: false,
  /** The track's restim scripts it follows now ('volume', 'alpha', 'beta', 'carrier'). */
  track: [] as string[],
  /** The carrier now, Hz: the setting, or the track's frequency script. */
  carrierHz: CARRIER_DEFAULT_HZ,
  /** A stim track plays in place of the carrier. */
  file: false,
})
/** Why the stim track would not play; the carrier follows the stroke meanwhile. */
const trackError = ref<string | null>(null)
const running = ref(false)

let ctx: AudioContext | null = null
let sinkInUse = ''
let nodes: {
  sin: OscillatorNode
  cos: OscillatorNode
  lc: GainNode
  ls: GainNode
  rc: GainNode
  rs: GainNode
  master: GainNode
  /** The stim track's way in, and what its two channels measure (as they go out, swapped or not). */
  trk: GainNode
  trkL: AnalyserNode
  trkR: AnalyserNode
  /** The track's channels straight through (left to left, right to right) and crossed over: the swap. */
  straight: GainNode[]
  crossed: GainNode[]
} | null = null
let loop: ReturnType<typeof setInterval> | null = null
let unlisten: (() => void) | null = null
let level: LevelState = SILENCE
let lastTick = 0
let tickCount = 0
const stroke = createAxisModel()
let lastCommandAt = Number.NEGATIVE_INFINITY
let still: StillState = MOVING

// ─── Going quiet (stimQuiet, lib/estim QUIET_MS) ─────────────────────────────

/** The last break in the video this output went quiet for (lastStimBreak().seq). */
let breakSeen = 0
/** A quiet that holds: since when (ms), while the video doesn't play (quietHolds); null when there is none. */
let quietFrom: number | null = null
/** Until when a quiet's fast fade plays, ms: the mix, the carrier and the stim track hold still meanwhile. */
let hushUntil = 0
/** Since when the master's level is silent, ms; null while it sounds. */
let silentSince: number | null = Number.NEGATIVE_INFINITY
/** The carrier's mix as last sent: a quiet's fade holds it, so the new one comes in silence. */
let mixNow: StereoMix = { left: { c: 0, s: 0 }, right: { c: 0, s: 0 } }
/** How far left and right are swapped now, 0–1: it follows the setting as a crossfade (stepSwap). */
let swapK = 0

/**
 * Go quiet, as at a break in the video (`from`: when it came): the level to
 * silence, which this update's ramp takes the master to within QUIET_MS, and
 * the next rise a start from silence. Nothing that would jump moves until
 * the master has got there (settled).
 */
function hush(now: number, from = now) {
  if (level.level > SILENT || silentSince === null)
    silentSince = now
  level = SILENCE
  hushUntil = Math.max(hushUntil, silentSince + QUIET_MS)
  quietFrom = from
}

/** Silent long enough for the master to be at 0: the stim track may pause, jump, start or change file. */
function settled(now: number) {
  return silentSince !== null && now - silentSince >= QUIET_MS
}

/** The stim track's player (made with the graph), the file in it, and its URL. */
let trackEl: HTMLAudioElement | null = null
let trackFile: File | null = null
let trackUrl = ''
/** After a jump, when the track may be judged again (followStep). */
let trackSeekWait = 0
/** What drives the output: a stim track's file, or null for the carrier. */
let sourceNow: File | null = null
const peakBuf = new Float32Array(256)

/** Put `file` in the track's player, or empty it; a new file starts paused at 0. */
function setTrackFile(file: File | null) {
  if (!trackEl || file === trackFile)
    return
  trackEl.pause()
  if (trackUrl)
    URL.revokeObjectURL(trackUrl)
  trackUrl = ''
  trackFile = file
  trackError.value = null
  trackSeekWait = 0
  if (file) {
    trackUrl = URL.createObjectURL(file)
    trackEl.src = trackUrl
  }
  else {
    trackEl.removeAttribute('src')
  }
  trackEl.load()
}

/** The loudest sample an analyser holds now, 0–1. */
function peakOf(a: AnalyserNode) {
  a.getFloatTimeDomainData(peakBuf)
  let m = 0
  for (const v of peakBuf)
    m = Math.max(m, Math.abs(v))
  return Math.min(1, m)
}

/** No carrier at all: the stim track has the output. */
const NO_MIX = { left: { c: 0, s: 0 }, right: { c: 0, s: 0 } }

/** restim's scripts as the script player last read them: channel (EV, EA…) → 0–1, and when. */
const track: Record<string, { value: number, at: number }> = {}

/**
 * The script player's reading of one of restim's scripts (axisMap
 * ESTIM_AXIS_MAP), 0–1 as written, every frame while the video plays. It
 * counts while fresh (LIVE_MS), so pause and stop leave it behind.
 */
export function estimTrack(channel: string, value: number) {
  track[channel] = { value, at: performance.now() }
}

/** What the track's restim scripts say now, mapped (RESTIM_RANGES); null for each it hasn't got or that went quiet. */
function trackNow(now: number) {
  const read = (channel: string, range: readonly [number, number]) => {
    const t = track[channel]
    return t && now - t.at <= LIVE_MS ? fromScript(range, t.value) : null
  }
  return {
    volume: read('EV', RESTIM_RANGES.volume),
    alpha: read('EA', RESTIM_RANGES.alpha),
    beta: read('EB', RESTIM_RANGES.beta),
    carrierHz: read('EF', RESTIM_RANGES.frequency),
  }
}

export const sinkSupported = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype

function onAxis(channel: string, position: number, intervalMs: number) {
  if (channel !== 'L0')
    return
  const now = performance.now()
  stroke.command(position, intervalMs, now)
  lastCommandAt = now
}

/** The two oscillators, the four gains, the master; built once per context. */
function buildGraph(c: AudioContext) {
  const sin = c.createOscillator()
  sin.type = 'sine'
  const cos = c.createOscillator()
  // A cosine: the same partial as 'sine', a quarter turn on.
  cos.setPeriodicWave(c.createPeriodicWave(new Float32Array([0, 1]), new Float32Array([0, 0])))
  const hz = clampCarrier(settings().value.carrierHz)
  sin.frequency.value = hz
  cos.frequency.value = hz

  const gain = () => {
    const g = c.createGain()
    g.gain.value = 0
    return g
  }
  const lc = gain()
  const ls = gain()
  const rc = gain()
  const rs = gain()
  const merger = c.createChannelMerger(2)
  const master = gain()
  cos.connect(lc).connect(merger, 0, 0)
  sin.connect(ls).connect(merger, 0, 0)
  cos.connect(rc).connect(merger, 0, 1)
  sin.connect(rs).connect(merger, 0, 1)
  merger.connect(master).connect(c.destination)
  try {
    c.destination.channelCount = 2
    c.destination.channelInterpretation = 'discrete'
  }
  catch {}

  // The stim track. createMediaElementSource takes the <audio>'s sound over
  // for good: it never reaches the default output, only this master. Its
  // pitch moves with its rate: the small nudges that keep it in time change
  // the carrier by no more than 3%, and time-stretching would chop it up.
  const el = new Audio()
  el.preload = 'auto'
  el.preservesPitch = false
  el.addEventListener('error', () => {
    if (trackFile)
      trackError.value = `Could not play ${trackFile.name}`
  })
  const source = c.createMediaElementSource(el)
  // Two channels whatever the file has: a mono one on both, as it always
  // played. Then each channel straight through and crossed over, into the
  // track's own gain: the swap crossfades between the two (stepSwap).
  const stereo = c.createGain()
  stereo.channelCount = 2
  stereo.channelCountMode = 'explicit'
  stereo.channelInterpretation = 'speakers'
  const split = c.createChannelSplitter(2)
  const merge = c.createChannelMerger(2)
  source.connect(stereo).connect(split)
  const straight = [gain(), gain()]
  const crossed = [gain(), gain()]
  split.connect(straight[0]!, 0).connect(merge, 0, 0)
  split.connect(straight[1]!, 1).connect(merge, 0, 1)
  split.connect(crossed[0]!, 1).connect(merge, 0, 0)
  split.connect(crossed[1]!, 0).connect(merge, 0, 1)
  const k = settings().value.swapLR ? 1 : 0
  for (const g of straight)
    g.gain.value = 1 - k
  for (const g of crossed)
    g.gain.value = k
  const trk = gain()
  merge.connect(trk).connect(master)
  // Measured as it goes out, swapped or not.
  const out = c.createChannelSplitter(2)
  const trkL = c.createAnalyser()
  const trkR = c.createAnalyser()
  trkL.fftSize = peakBuf.length
  trkR.fftSize = peakBuf.length
  merge.connect(out)
  out.connect(trkL, 0)
  out.connect(trkR, 1)
  trackEl = el
  // Started together, so the two stay exactly a quarter turn apart.
  const t = c.currentTime + 0.05
  sin.start(t)
  cos.start(t)
  return { sin, cos, lc, ls, rc, rs, master, trk, trkL, trkR, straight, crossed }
}

/**
 * Glide `param` to `value`, starting at `t`, about `over` seconds to get there.
 *
 * setTargetAtTime starts from whatever the param is at `t`, so a late or early
 * tick can never make it jump. cancelAndHoldAtTime + linearRampToValueAtTime
 * did: in Chrome the ramp now and then started from the param's initial value
 * (0) instead, a drop to silence and a 25 ms climb back, about once a second.
 * An exponential approach between two mixes is still a blend of them, so it
 * never exceeds the louder one either.
 */
function rampTo(param: AudioParam, value: number, t: number, over: number) {
  param.cancelScheduledValues(t)
  param.setTargetAtTime(value, t, over / 3)
}

/** Silence at once: no ramp. */
function cutMaster() {
  if (!ctx || !nodes)
    return
  const g = nodes.master.gain
  g.cancelScheduledValues(0)
  g.setValueAtTime(0, ctx.currentTime)
  g.value = 0
}

function stopLoop() {
  if (loop !== null)
    clearInterval(loop)
  loop = null
  unlisten?.()
  unlisten = null
  running.value = false
  level = SILENCE
  still = MOVING
  quietFrom = null
  hushUntil = 0
  silentSince = Number.NEGATIVE_INFINITY
  // The track rests, and lets go of its file (a file in use may refuse a
  // rename). Silent by now: Stop waits for it, and panic has cut the sound.
  setTrackFile(null)
  sourceNow = null
  meter.level = 0
  meter.left = 0
  meter.right = 0
  meter.starting = false
  meter.live = false
  meter.still = false
  meter.track = []
  meter.file = false
}

/**
 * Panic: silence now, disarm, suspend. Safe to call at any time, armed or
 * not; nothing restarts it until the user presses Start again.
 */
export function estimPanic(reason: 'panic' | 'output-lost' | 'error' = 'panic') {
  const was = armed.value || running.value
  armed.value = false
  cutMaster()
  stopLoop()
  void ctx?.suspend().catch(() => {})
  if (was)
    stoppedBy.value = reason
}

/** Stop: a quick fade to silence, then the audio rests. Start brings it back. */
export function estimStop() {
  armed.value = false
}

async function refreshOutputs() {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
  if (!md?.enumerateDevices) {
    outputs.value = []
    return
  }
  try {
    const all = await md.enumerateDevices()
    const outs = all.filter(d => d.kind === 'audiooutput')
    namesShown.value = outs.some(d => !!d.label)
    outputs.value = outs.map(d => ({ deviceId: d.deviceId, label: d.label, groupId: d.groupId }))
  }
  catch {
    outputs.value = []
  }
  // Unplugged while running: stop, as panic does.
  const s = settings().value
  if (running.value && s.sinkId && !outputs.value.some(o => o.deviceId === s.sinkId))
    estimPanic('output-lost')
}

let watchingDevices = false
function watchDevices() {
  if (watchingDevices || typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener)
    return
  watchingDevices = true
  navigator.mediaDevices.addEventListener('devicechange', () => void refreshOutputs())
}

export function useEstim() {
  const safety = useSafetyStore()
  const control = useSessionControlStore()
  const tracks = useStimTrackStore()
  const s = settings()
  watchDevices()

  const problem = computed(() => {
    if (!sinkSupported)
      return 'This browser cannot send sound to a chosen output. Use Chrome or Edge, or the desktop app.'
    return outputProblem(s.value.sinkId, outputs.value)
  })

  function tick() {
    if (!ctx || !nodes)
      return
    const now = performance.now()
    const dt = lastTick ? (now - lastTick) / 1000 : TICK_SEC
    lastTick = now
    const cfg = s.value
    const restim = trackNow(now)
    const video = stimVideo()

    // A break in the video (a seek, a pause, the end, another video): quiet.
    const brk = lastStimBreak()
    if (brk.seq !== breakSeen) {
      breakSeen = brk.seq
      hush(now, brk.at)
    }
    // The stim track's file (another video's, a choice in the panel) changes
    // only in silence: going quiet first if it sounds.
    if (tracks.current !== trackFile) {
      if (settled(now))
        setTrackFile(tracks.current)
      else if (now >= hushUntil)
        hush(now)
    }
    // What drives the output likewise: the track, or the carrier (none
    // chosen, or the track would not play). Each starts from silence.
    const source = trackFile && !trackError.value ? trackFile : null
    if (source !== sourceNow) {
      if (settled(now)) {
        sourceNow = source
        level = SILENCE
      }
      else if (now >= hushUntil) {
        hush(now)
      }
    }
    const hushing = now < hushUntil
    // After a break: silent until the video plays again (or no video plays).
    const held = quietFrom !== null && (hushing || quietHolds(quietFrom, now, video))
    if (!held)
      quietFrom = null

    // A stim track, when there is one that plays: it sounds while the video plays.
    const el = sourceNow && sourceNow === trackFile && !trackError.value ? trackEl : null
    const videoOn = now - video.at <= LIVE_MS && video.playing
    const target = (video.ms + (videoOn ? (now - video.at) * video.rate : 0)) / 1000
    const trackReady = !!el && el.readyState >= 1
    // Sounding only once it plays where the video is: never at the level it
    // left at, after a jump or a pause (it starts from silence then).
    const trackPlays = !!el && trackReady && !el.paused && !el.seeking && now >= trackSeekWait
    const live = !held && (el
      ? videoOn && trackPlays && !pastEnd(target, el.duration)
      : !sourceNow && (isLive(lastCommandAt, now) || Object.values(restim).some(v => v !== null)))
    level = stepLevel(level, {
      armed: armed.value,
      panicked: safety.panicked,
      live,
      volume: cfg.volume,
      ceiling: cfg.ceiling,
      intensity: control.effectiveIntensity,
      startSec: cfg.fadeInSec,
    }, dt)
    if (safety.panicked) {
      estimPanic('panic')
      return
    }
    if (level.level > SILENT)
      silentSince = null
    else
      silentSince ??= now

    // The track keeps to the video, but never moves while it sounds: a pause,
    // a jump or a start waits for silence (followStep asks for a quiet).
    if (el && !hushing) {
      const step = followStep({
        at: el.currentTime,
        paused: el.paused,
        duration: el.duration,
        target,
        rate: video.rate,
        playing: videoOn && trackReady,
        silent: settled(now),
        now,
        seekWaitUntil: trackSeekWait,
      })
      const setRate = (r: number) => {
        if (Math.abs(el.playbackRate - r) > 0.0005)
          el.playbackRate = r
      }
      const play = () => void el.play().catch((e: any) => {
        // A pause right after play() is no failure.
        if (e?.name !== 'AbortError' && trackFile)
          trackError.value = `Could not play ${trackFile.name}: ${e?.message ?? e}`
      })
      if (step.do === 'quiet') {
        hush(now)
      }
      else if (step.do === 'pause') {
        el.pause()
      }
      else if (step.do === 'seek') {
        el.currentTime = step.to
        setRate(step.rate)
        trackSeekWait = now + TRACK_SEEK_WAIT_MS
        if (el.paused)
          play()
      }
      else if (step.do === 'play') {
        setRate(step.rate)
        play()
      }
      else if (step.do === 'rate') {
        setRate(step.rate)
      }
    }

    const pos = stroke.at(now)
    // The track's alpha and beta place it when it has them; the stroke otherwise.
    const point = restim.alpha !== null || restim.beta !== null ? { alpha: restim.alpha ?? 0, beta: restim.beta ?? 0 } : null
    // A stim track has the output: no carrier under it. While a quiet fades
    // the mix holds where it was: the stroke and the track's scripts jump
    // with the video, and the new mix comes in silence.
    if (now >= hushUntil)
      mixNow = sourceNow ? NO_MIX : point ? mixForPoint(cfg.mapping, point.alpha, point.beta) : mixFor(cfg.mapping, pos)
    // Left and right swapped, or on their way: a crossfade, for the carrier and the track alike.
    swapK = stepSwap(swapK, !!cfg.swapLR, dt)
    const mix = swapMix(mixNow, swapK)
    // A volume script says when the track is quiet; without one, a stroke holding still fades out.
    // A stim track is quiet when it is, so neither applies to it.
    still = sourceNow ? MOVING : stepStill(still, point ? [(point.alpha + 1) / 2, (point.beta + 1) / 2] : [pos], now, restim.volume === null ? cfg.stillSec : 0, dt)
    const out = level.level * (sourceNow ? 1 : (restim.volume ?? still.gain))
    const t = ctx.currentTime
    // Gains move to the next update's values over one update: smooth, and a
    // blend of two mixes never exceeds the louder of them.
    rampTo(nodes.lc.gain, mix.left.c, t, TICK_SEC)
    rampTo(nodes.ls.gain, mix.left.s, t, TICK_SEC)
    rampTo(nodes.rc.gain, mix.right.c, t, TICK_SEC)
    rampTo(nodes.rs.gain, mix.right.s, t, TICK_SEC)
    rampTo(nodes.trk.gain, sourceNow ? 1 : 0, t, TICK_SEC)
    for (const x of nodes.straight)
      rampTo(x.gain, 1 - swapK, t, TICK_SEC)
    for (const x of nodes.crossed)
      rampTo(x.gain, swapK, t, TICK_SEC)
    const g = nodes.master.gain
    rampTo(g, out, t, TICK_SEC)
    // Dead man's switch: unless the next update comes (and cancels this), fade out.
    g.setTargetAtTime(0, t + DEADMAN_HOLD_SEC, DEADMAN_FADE_SEC / 3)

    const hz = clampCarrier(restim.carrierHz ?? cfg.carrierHz)
    if (now >= hushUntil && Math.abs(nodes.sin.frequency.value - hz) > 0.5) {
      // Both together, so they keep their quarter turn.
      for (const o of [nodes.sin, nodes.cos])
        rampTo(o.frequency, hz, t, 0.2)
    }

    if (++tickCount % METER_EVERY === 0) {
      meter.level = out
      meter.left = (sourceNow ? peakOf(nodes.trkL) : Math.hypot(mix.left.c, mix.left.s)) * out
      meter.right = (sourceNow ? peakOf(nodes.trkR) : Math.hypot(mix.right.c, mix.right.s)) * out
      meter.starting = level.starting
      meter.live = live
      meter.position = pos
      meter.still = !sourceNow && restim.volume === null && still.gain < 1
      meter.carrierHz = hz
      meter.file = !!sourceNow
      const following = sourceNow ? [] : [restim.volume !== null && 'volume', restim.alpha !== null && 'alpha', restim.beta !== null && 'beta', restim.carrierHz !== null && 'carrier'].filter((x): x is string => !!x)
      if (following.join() !== meter.track.join())
        meter.track = following
    }

    // Stopped and silent: let the audio rest, once the fade to zero just
    // scheduled has played. Suspending in the same tick stopped the output
    // mid-fade, about a quarter of the level, a small click at every Stop.
    // (Panic still cuts and suspends at once: estimPanic.)
    if (!armed.value && settled(now)) {
      stopLoop()
      const c = ctx
      setTimeout(() => {
        if (running.value || armed.value || ctx !== c)
          return
        cutMaster()
        void c.suspend().catch(() => {})
      }, 150)
    }
  }

  /** Start: must come from a click (it opens the audio output). Ramps up from silence. */
  async function start(): Promise<boolean> {
    error.value = null
    if (safety.panicked) {
      error.value = 'Panic is on. Resume first.'
      return false
    }
    await refreshOutputs()
    const why = problem.value
    if (why) {
      error.value = why
      return false
    }
    const sinkId = s.value.sinkId
    try {
      if (!ctx)
        ctx = new AudioContext({ latencyHint: 'interactive' })
      if (sinkInUse !== sinkId) {
        // Silence before moving to another output, then move.
        cutMaster()
        await (ctx as AudioContext & { setSinkId: (id: string) => Promise<void> }).setSinkId(sinkId)
        sinkInUse = sinkId
      }
      nodes ??= buildGraph(ctx)
      cutMaster()
      await ctx.resume()
    }
    catch (e: any) {
      error.value = `Could not open that output: ${e?.message ?? e}`
      estimPanic('error')
      return false
    }
    // Panic may have come while the output was opening.
    if (safety.panicked)
      return false
    stoppedBy.value = null
    // A break that came before it started is no reason to wait. Started again
    // while a Stop still fades out: quiet first, it may still sound.
    breakSeen = lastStimBreak().seq
    if (running.value)
      hush(performance.now())
    else
      swapK = s.value.swapLR ? 1 : 0
    level = SILENCE
    lastTick = 0
    armed.value = true
    unlisten ??= addAxisListener(onAxis)
    if (loop === null)
      loop = setInterval(tick, TICK_MS)
    running.value = true
    return true
  }

  function setOutput(deviceId: string) {
    const dev = outputs.value.find(o => o.deviceId === deviceId)
    // Changing the output while running stops it: the new one starts from silence.
    if (running.value && deviceId !== s.value.sinkId)
      estimPanic('error')
    stoppedBy.value = null
    s.value = { ...s.value, sinkId: deviceId, sinkLabel: dev?.label || s.value.sinkLabel }
  }

  /**
   * Browsers hide output names until the page may use a microphone. Ask for
   * it once, close it straight away, and list again.
   */
  async function showNames() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach(t => t.stop())
    }
    catch {}
    await refreshOutputs()
  }

  function setVolume(v: number) {
    s.value = { ...s.value, volume: Math.max(0, Math.min(s.value.ceiling, v)) }
  }

  function setCeiling(v: number) {
    const ceiling = Math.max(0.01, Math.min(1, v))
    s.value = { ...s.value, ceiling, volume: Math.min(s.value.volume, ceiling) }
  }

  /** Left and right swapped, or not: a crossfade while it plays, never a jump. */
  function setSwap(on: boolean) {
    s.value = { ...s.value, swapLR: !!on }
  }

  const state = computed<'off' | 'starting' | 'on' | 'waiting' | 'stopping'>(() => {
    if (!running.value)
      return 'off'
    if (!armed.value)
      return 'stopping'
    if (!meter.live)
      return 'waiting'
    return meter.starting ? 'starting' : 'on'
  })

  return {
    settings: s,
    armed,
    running,
    state,
    stoppedBy,
    error,
    trackError,
    outputs,
    namesShown,
    meter,
    problem,
    sinkSupported,
    start,
    stop: estimStop,
    panic: estimPanic,
    refreshOutputs,
    showNames,
    setOutput,
    setVolume,
    setCeiling,
    setSwap,
  }
}
