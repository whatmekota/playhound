/**
 * E-stim audio: the stroke turned into a stereo signal for a stim box with an
 * audio input. Experimental.
 *
 * The signal is one carrier (a sine, 300–1500 Hz) on both channels, with each
 * channel's amplitude and phase set by where the stroke is. Any amplitude and
 * phase of a sine is a mix of the carrier's sine and cosine, so each channel
 * is described by two numbers (`c`, `s`): channel = c·cos(ωt) + s·sin(ωt).
 * The audio graph (useEstim) is two oscillators, sin and cos, into four gain
 * nodes; this file only says what those four gains should be, and how fast
 * the master volume may move.
 *
 * Mappings:
 *
 * - `threephase`: restim's continuous three-phase signal, for a three-
 *   electrode setup (common, left, right) on a stereo box. From restim
 *   (github.com/diglet48/restim, stim_math/threephase.py and
 *   audio_gen/continuous.py, read at commit 8d0524b):
 *
 *       r = min(1, |(α, β)|)
 *       a = (2 − r + α)/2 · cos θ − β/2 · sin θ
 *       b = −β/2 · cos θ + (2 − r − α)/2 · sin θ
 *       L = (√3/2)·a − b/2
 *       R = (√3/2)·a + b/2
 *
 *   with θ the carrier's phase. restim reads TCode L0 as alpha, from -1 to 1,
 *   so here α = 2·position − 1 and β = 0: the stroke moves the sensation from
 *   between the left and right electrodes (bottom) to the common one (top),
 *   with all three even at the middle.
 *
 *   A track made for restim brings its own alpha and beta scripts
 *   ("Track.alpha.funscript", "Track.beta.funscript"), and then they place
 *   the sensation instead of the stroke (mixForPoint). Its volume and
 *   carrier scripts are read too (see "restim's scripts" below).
 *
 *   What restim does that this does not: it turns a 1-D funscript into alpha
 *   AND beta, drawing each stroke as a half circle with a 10% chance of
 *   swapping sides (funscript/funscript_conversion.py), where this stays on
 *   the alpha line; its centre calibration (setting −0.604, read as
 *   10^(x/10): 87% amplitude at the middle, "Center reduction 13%") and
 *   up-down/left-right hardware calibration; pulse-based waveforms (and so
 *   the pulse scripts), four-phase and FOC devices.
 *
 * - `balance`: two independent channels (two pairs of electrodes, or a
 *   two-channel box). The carrier pans between them at constant power: all
 *   left at the bottom, all right at the top, even at the middle.
 *
 * Safety lives in the master volume, which only ever moves through
 * `stepLevel`: it starts from silence, rises slowly, falls fast, stays under
 * the ceiling, and drops to zero at once on panic. A track's volume script
 * and the fade while the stroke holds still (stepStill) multiply it by 0–1:
 * they only ever take it down from there, and back up to it as the track
 * says, never past it.
 */

export type EstimMapping = 'threephase' | 'balance'

/** One channel: amplitude of the carrier's cosine and of its sine. */
export interface ChannelMix { c: number, s: number }

export interface StereoMix { left: ChannelMix, right: ChannelMix }

export const CARRIER_MIN_HZ = 300
export const CARRIER_MAX_HZ = 1500
export const CARRIER_DEFAULT_HZ = 700

export function clampCarrier(hz: number): number {
  if (!Number.isFinite(hz))
    return CARRIER_DEFAULT_HZ
  return Math.max(CARRIER_MIN_HZ, Math.min(CARRIER_MAX_HZ, Math.round(hz)))
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5)
const SQRT3_2 = Math.sqrt(3) / 2

/** restim's continuous three-phase mix for a point (alpha, beta) in the unit circle. */
export function threePhaseMix(alpha: number, beta: number): StereoMix {
  let a = Number.isFinite(alpha) ? alpha : 0
  let b = Number.isFinite(beta) ? beta : 0
  // restim keeps the point inside the unit circle.
  const len = Math.hypot(a, b)
  if (len > 1) {
    a /= len
    b /= len
  }
  const r = Math.min(1, Math.hypot(a, b))
  // a(θ) = ac·cos θ + as·sin θ, and the same for b.
  const ac = (2 - r + a) / 2
  const as = -b / 2
  const bc = -b / 2
  const bs = (2 - r - a) / 2
  return {
    left: { c: SQRT3_2 * ac - bc / 2, s: SQRT3_2 * as - bs / 2 },
    right: { c: SQRT3_2 * ac + bc / 2, s: SQRT3_2 * as + bs / 2 },
  }
}

/** Constant-power pan: left at 0, right at 1. */
export function balanceMix(position: number): StereoMix {
  const p = clamp01(position)
  return {
    left: { c: Math.cos(p * Math.PI / 2), s: 0 },
    right: { c: Math.sin(p * Math.PI / 2), s: 0 },
  }
}

/** The carrier mix for a stroke position (0 bottom, 1 top). Each channel's amplitude is at most 1. */
export function mixFor(mapping: EstimMapping, position: number): StereoMix {
  const p = clamp01(position)
  return mapping === 'balance' ? balanceMix(p) : threePhaseMix(2 * p - 1, 0)
}

export function amplitude(ch: ChannelMix): number {
  return Math.hypot(ch.c, ch.s)
}

// ─── Left and right swapped ──────────────────────────────────────────────────

/**
 * Stim tracks don't agree on which channel is which, and rewiring the box is
 * a pain, so left and right can be swapped (the setting), for a stim track
 * and for the signal made here alike. The swap crossfades over this long,
 * even mid-track: each channel blends from what it had to what the other one
 * had, so neither jumps (no pop) and neither gets louder than the louder of
 * the two was (a blend of two signals never is). The master volume doesn't
 * move.
 */
export const SWAP_SEC = 0.5

/** Where a swap stands, 0 (as made) to 1 (swapped), one step of `dtSec` toward `swapped`. */
export function stepSwap(k: number, swapped: boolean, dtSec: number): number {
  const from = Number.isFinite(k) ? Math.max(0, Math.min(1, k)) : swapped ? 1 : 0
  const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSec) ? dtSec : 0))
  const step = dt / SWAP_SEC
  return swapped ? Math.min(1, from + step) : Math.max(0, from - step)
}

/** `mix` with its channels `k` of the way to swapped (stepSwap): each channel a blend of the two. */
export function swapMix(mix: StereoMix, k: number): StereoMix {
  const w = Number.isFinite(k) ? Math.max(0, Math.min(1, k)) : 0
  if (w === 0)
    return mix
  const blend = (own: ChannelMix, other: ChannelMix): ChannelMix => ({
    c: (1 - w) * own.c + w * other.c,
    s: (1 - w) * own.s + w * other.s,
  })
  return { left: blend(mix.left, mix.right), right: blend(mix.right, mix.left) }
}

// ─── restim's scripts ─────────────────────────────────────────────────────────

/**
 * What restim maps each of its scripts onto (axisMap ESTIM_AXIS_MAP): the
 * funscript's 0–100 is the bottom to the top of the range. These are
 * digitalparkinglot's restim settings (a stim composer whose settings are the
 * community's usual starting point; shown in their Euphoria 8 thread on
 * Milovana, 2026-12-01). They are restim's defaults except the carrier,
 * 600–1200 Hz instead of 500–1000, and the pulse settings, kept here for a
 * pulse-based signal this doesn't make yet (restim: 0–100, 4–10, 2–20).
 */
export const RESTIM_RANGES = {
  alpha: [-1, 1],
  beta: [-1, 1],
  volume: [0, 1],
  frequency: [600, 1200],
  pulse_frequency: [10, 200],
  pulse_width: [2, 20],
  pulse_rise_time: [1, 10],
  pulse_interval_random: [0, 1],
} as const satisfies Record<string, readonly [number, number]>

/** A script's 0–1 onto its range; anything not a number is the bottom (a volume of 0). */
export function fromScript(range: readonly [number, number], value: number): number {
  const v = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
  return range[0] + v * (range[1] - range[0])
}

/** The carrier mix for restim's point (alpha, beta): its three-phase signal, or two channels panned along alpha. */
export function mixForPoint(mapping: EstimMapping, alpha: number, beta: number): StereoMix {
  return mapping === 'balance' ? balanceMix((alpha + 1) / 2) : threePhaseMix(alpha, beta)
}

// ─── Holding still ────────────────────────────────────────────────────────────

/**
 * Where the stroke rests is a place, not silence (mixFor: 0 is all left with
 * two channels, 50/50 in three-phase), so a script resting through a quiet
 * stretch kept the carrier going. Now a stroke that holds still fades out,
 * as restim's inactivity volume reduction does (restim: after 2 s, down by a
 * set amount over 3 s, off by default; here on by default and down to
 * silence), and fades back in when it moves. A track with a volume script
 * doesn't need it: the script says when it is quiet.
 */
/** Moving less than this (of the range) since the last move is holding still. */
export const STILL_MOVE = 0.02
/** Fading out once still, and back in once moving again: a second each way. */
export const STILL_FADE_SEC = 1
export const STILL_AFTER_DEFAULT_SEC = 2
/** The choices for how long a hold lasts before it fades: 0 is never. */
export const STILL_AFTER_OPTIONS = [0, 1, 2, 3, 5, 10] as const

export interface StillState {
  /** Where it was at its last move, each 0–1. */
  anchor: readonly number[] | null
  /** When it last moved, ms (performance.now()). */
  movedAt: number
  /** What the volume is multiplied by: 1 moving, down to 0 held still. */
  gain: number
}

export const MOVING: StillState = { anchor: null, movedAt: 0, gain: 1 }

/**
 * One step of `dtSec` for a stroke at `point` (the stroke, or restim's alpha
 * and beta; each 0–1). Still once it has stayed within STILL_MOVE of where it
 * last moved for `afterSec` (0: never); the gain then fades to 0, and back to
 * 1 once it moves.
 */
export function stepStill(s: StillState, point: readonly number[], nowMs: number, afterSec: number, dtSec: number): StillState {
  let anchor = s.anchor
  let movedAt = s.movedAt
  if (!anchor || anchor.length !== point.length || point.some((v, i) => Math.abs(v - anchor![i]) > STILL_MOVE)) {
    anchor = [...point]
    movedAt = nowMs
  }
  const still = afterSec > 0 && nowMs - movedAt >= afterSec * 1000
  const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSec) ? dtSec : 0))
  const step = dt / STILL_FADE_SEC
  const gain = still ? Math.max(0, s.gain - step) : Math.min(1, s.gain + step)
  return { anchor, movedAt, gain }
}

// ─── Master volume ────────────────────────────────────────────────────────────

/** A start, from silence, takes at least this long. */
export const START_SEC = 5
/** The fade-in choices, s: never under START_SEC. */
export const FADE_IN_OPTIONS = [5, 10, 20, 30, 60] as const
/** Never louder faster than this: 10% of full scale a second. */
export const MAX_RISE_PER_SEC = 0.1
/** Pausing, stopping or turning down: full scale to silence in under half a second. */
export const FALL_PER_SEC = 2.5
/** Below this the output counts as silent, and the next rise is a fresh start. */
export const SILENT = 0.002
/** Hardest ceiling the settings allow. */
export const CEILING_MAX = 1

export interface LevelInput {
  /** Started by the user this launch, and not stopped or panicked since. */
  armed: boolean
  panicked: boolean
  /** Something is moving the stroke right now (a script playing, a generator). */
  live: boolean
  /** The user's volume, 0–1 of full scale. */
  volume: number
  /** The user's limit, 0–1 of full scale. */
  ceiling: number
  /** The intensity knob and any edge, 0–1 (sessionControl.effectiveIntensity). */
  intensity: number
  /** How long a start from silence takes, s: the user's fade-in. Never under START_SEC. */
  startSec?: number
}

function startSecOf(startSec: number | undefined): number {
  return Math.max(START_SEC, Number.isFinite(startSec) ? startSec! : START_SEC)
}

/** Where the master volume is heading: 0 unless armed, live and not panicked; never above the ceiling. */
export function targetLevel(i: LevelInput): number {
  if (i.panicked || !i.armed || !i.live)
    return 0
  const ceiling = Math.max(0, Math.min(CEILING_MAX, Number.isFinite(i.ceiling) ? i.ceiling : 0))
  const volume = Math.max(0, Number.isFinite(i.volume) ? i.volume : 0)
  const intensity = Math.max(0, Math.min(1, Number.isFinite(i.intensity) ? i.intensity : 0))
  return Math.min(ceiling, volume) * intensity
}

export interface LevelState {
  level: number
  /** Rising from silence: the rise is spread over START_SEC. */
  starting: boolean
}

export const SILENCE: LevelState = { level: 0, starting: false }

/**
 * Move the master volume one step of `dtSec` toward the target for `input`.
 *
 * - Panic: silence now, no ramp.
 * - Down (pause, stop, the knob, an edge, a lower volume): fast, FALL_PER_SEC.
 * - Up from silence: a start, spread evenly over the fade-in (START_SEC or
 *   the user's longer one; longer still when the target is loud, since
 *   MAX_RISE_PER_SEC holds).
 * - Up otherwise: MAX_RISE_PER_SEC.
 *
 * The result never exceeds the ceiling, even if the ceiling was just lowered
 * below the current level: that is a fall like any other, but it is clamped
 * at once rather than ramped, since the ceiling is the user's hard limit.
 */
export function stepLevel(state: LevelState, input: LevelInput, dtSec: number): LevelState {
  if (input.panicked)
    return { level: 0, starting: false }
  const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSec) ? dtSec : 0))
  const ceiling = Math.max(0, Math.min(CEILING_MAX, Number.isFinite(input.ceiling) ? input.ceiling : 0))
  const target = targetLevel(input)
  let level = Math.min(Math.max(0, state.level), ceiling)
  let starting = state.starting

  if (target < level) {
    level = Math.max(target, level - FALL_PER_SEC * dt)
    starting = false
  }
  else if (target > level) {
    if (level <= SILENT)
      starting = true
    const rate = starting ? Math.min(MAX_RISE_PER_SEC, target / startSecOf(input.startSec)) : MAX_RISE_PER_SEC
    level = Math.min(target, level + rate * dt)
    if (level >= target)
      starting = false
  }
  if (level <= SILENT && target === 0)
    level = 0
  return { level, starting }
}

/** How long a rise from silence to `target` takes, in seconds, with a fade-in of `startSec`. */
export function startDuration(target: number, startSec = START_SEC): number {
  if (target <= 0)
    return 0
  return target / Math.min(MAX_RISE_PER_SEC, target / startSecOf(startSec))
}

// ─── Motion ───────────────────────────────────────────────────────────────────

/**
 * The stroke counts as live while commands keep arriving: the script and the
 * generators send one every frame, and pause, stop and panic stop them.
 */
export const LIVE_MS = 300

export function isLive(lastCommandAt: number, now: number): boolean {
  return Number.isFinite(lastCommandAt) && now - lastCommandAt <= LIVE_MS
}

// ─── Breaks in the video ──────────────────────────────────────────────────────

/**
 * At a break in the video (a seek, a pause, the end, another video or none),
 * whatever drives the output jumps: a stim track to another spot or another
 * file, the stroke and restim's scripts to wherever the video is now. Played
 * as it comes, the jump is a pop or a crackle, and the box makes it louder.
 * So the output goes quiet first: the master falls to silence within this
 * long (one update's ramp), and nothing that would jump moves until it has
 * (no seek, pause or new file for the track, no new mix). It then stays
 * silent while the video doesn't play (quietHolds), and comes back with the
 * usual start from silence (stepLevel, the user's fade-in), never at the
 * level it left at.
 */
export const QUIET_MS = 60

/** The video's clock as the script player last read it (composables/stimQuiet). */
export interface VideoReading {
  /** Where the video is, ms, and its rate. */
  ms: number
  rate: number
  /** It plays (not paused, seeking or stalled). */
  playing: boolean
  /** When it was read, ms (performance.now()). */
  at: number
}

/**
 * Whether the quiet after a break at `since` (ms) still holds at `now`: while
 * the script player follows the video (its clock is fresh, LIVE_MS) and the
 * video hasn't played since. The video playing again ends it. So does the
 * player no longer following one (paused, ended, closed): with no video
 * playing, whatever moves the stroke next (the motion generator, a plugin)
 * starts from silence like any other start.
 */
export function quietHolds(since: number, now: number, video: VideoReading): boolean {
  const fresh = now - video.at <= LIVE_MS
  return fresh && !(video.playing && video.at > since)
}

/**
 * If the page stops updating the audio (a hung tab, a hidden browser tab),
 * the master volume fades out on its own: each update holds the level for
 * this long and then ramps to silence over DEADMAN_FADE_SEC.
 */
export const DEADMAN_HOLD_SEC = 0.5
export const DEADMAN_FADE_SEC = 0.3

// ─── Sound outputs ────────────────────────────────────────────────────────────

export interface OutputDevice {
  deviceId: string
  label: string
  groupId: string
}

/**
 * Why `deviceId` may not be used for e-stim, or null when it may.
 *
 * The box must get this signal and nothing else, so the system's default
 * output is refused (that is where the video's sound and every other app's
 * goes), by name and by being the same physical device as the default.
 */
export function outputProblem(deviceId: string, devices: OutputDevice[]): string | null {
  if (!deviceId)
    return 'Pick the sound output the stim box is plugged into.'
  if (deviceId === 'default' || deviceId === 'communications')
    return 'That is the system default, where the video\'s sound goes too. Pick the stim box\'s output by name.'
  const dev = devices.find(d => d.deviceId === deviceId)
  if (!dev)
    return 'That output is not there any more. Plug it back in or pick another.'
  const def = devices.find(d => d.deviceId === 'default')
  if (def?.groupId && def.groupId === dev.groupId)
    return 'That is also the system default output, so the video\'s sound would go to the box too. Make something else the default in your system settings, or pick another output.'
  return null
}
