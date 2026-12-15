import type { Wave } from './coyote'
import { hzToFreqByte, SILENT_WAVE, SLOTS, STRENGTH_MAX, WAVE_INTENSITY_MAX } from './coyote'
import { balanceMix, SILENT, START_SEC } from './estim'
import { smoothLevel, speedToLevel } from './vibeMap'

/**
 * What the DG-LAB Coyote 3 gets from the motion, and the rules that keep it
 * safe. Pure: the driver (composables/useCoyote.ts) calls these every 100 ms
 * and sends the result; lib/coyote.ts has the bytes.
 *
 * The box has two knobs per channel, and they are used the way e-stim audio
 * uses a stim box's volume and its signal (lib/estim.ts):
 *
 * - Channel strength, 0–200: the box's own number, the one its wheels turn.
 *   playhound raises it slowly to the user's max on Start and holds it
 *   there; the wheels trim it while it runs. The box's soft limit (BF) is
 *   set to the same max, so nothing, wheel included, goes past it.
 * - Waveform intensity, 0–100 every 25 ms: the motion. The stroke shapes it
 *   per channel (the mappings below), and one level over both, `env`, does
 *   what e-stim audio's master volume does: silent until something moves,
 *   a slow start from silence, slow rises, fast falls, the intensity knob
 *   and edges.
 *
 * Off (not started, stopped, panic) is strength 0 on both and a silent
 * waveform. Going out of sight, the link dropping and closing all stop it
 * in the driver, so they come here as "not armed".
 */

export type CoyoteMapping = 'balance' | 'together' | 'split'

/** Channel strength never rises faster than this, in the box's steps (0–200) a second. */
export const STRENGTH_RISE_PER_SEC = 4
/** A start of the waveform from silence is spread over this, as e-stim audio's is. */
export const ENV_START_SEC = START_SEC
/** Any other rise of the waveform level (the knob, an edge easing off): at most a quarter a second. */
export const ENV_RISE_PER_SEC = 0.25
/** Down (pause, an edge, the knob): full to silence in a fifth of a second. */
export const ENV_FALL_PER_SEC = 5
/**
 * Updates this far apart mean the box went without for a while (a stalled
 * page, a busy link): the waveform starts again from silence rather than
 * picking up where it was.
 */
export const STALL_SEC = 0.5

export interface ChannelLevel {
  /** The strength the box should be at; fractional while it rises. */
  level: number
  /** Where it is heading: the max, or lower once the wheel turned it down. */
  cap: number
  /** The max it was last stepped with, to notice the slider moving. */
  max: number
}

export interface StimState {
  a: ChannelLevel
  b: ChannelLevel
  /** The waveform's level over both channels, 0–1. */
  env: number
  /** Rising from silence: the rise is spread over ENV_START_SEC. */
  starting: boolean
}

const OFF_CHANNEL: ChannelLevel = Object.freeze({ level: 0, cap: 0, max: 0 })
export const STIM_OFF: StimState = Object.freeze({ a: OFF_CHANNEL, b: OFF_CHANNEL, env: 0, starting: false })

export interface StimInput {
  /** Started by the user since connecting, and not stopped or panicked since. */
  armed: boolean
  panicked: boolean
  /** Something is moving the stroke right now (lib/estim isLive). */
  live: boolean
  /** The intensity knob and any edge, 0–1 (sessionControl.effectiveIntensity). */
  intensity: number
  /** The most each channel may get, 0–200: the user's max, and never more than the box's soft limit. */
  maxA: number
  maxB: number
  /**
   * Where the box last said each channel is (null: not known). A rise never
   * gets more than one step ahead of it, so slow or missing answers make the
   * rise slower, never a jump of several steps at once.
   */
  boxA?: number | null
  boxB?: number | null
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0)
// Rounded down, but not a whole step short for a sum like 0.4 × 10 = 3.9999999999999996.
const wholeStrength = (v: number) => Math.max(0, Math.min(STRENGTH_MAX, Math.floor((Number.isFinite(v) ? v : 0) + 1e-6)))

function stepChannel(c: ChannelLevel, maxIn: number, box: number | null | undefined, dt: number): ChannelLevel {
  const max = wholeStrength(maxIn)
  // The slider moved: head for the new max, up or down. The wheel's lower
  // top only lasts until then.
  const cap = max !== c.max ? max : Math.min(c.cap, max)
  // Over the max or the cap: down at once. Under: up, slowly, and no more
  // than a step past what the box has confirmed.
  let level = Math.min(Math.max(0, c.level), cap)
  if (level < cap) {
    const ahead = box === null || box === undefined || !Number.isFinite(box) ? cap : box + 1
    level = Math.min(cap, level + STRENGTH_RISE_PER_SEC * dt, Math.max(level, ahead))
  }
  return { level, cap, max }
}

/**
 * One update, `dtSec` after the last.
 *
 * - Panic, or not armed: off at once. Strength 0, silent waveform.
 * - Strength: up toward the max at STRENGTH_RISE_PER_SEC and at most a step
 *   past what the box last confirmed, down at once, and never above the
 *   max, even right after the max was lowered.
 * - Waveform: up from silence over ENV_START_SEC, other rises at most
 *   ENV_RISE_PER_SEC, down at ENV_FALL_PER_SEC; silent unless the stroke is
 *   live; scaled by the intensity knob and edges.
 * - A gap of more than STALL_SEC since the last update: the waveform starts
 *   again from silence.
 */
export function stepStim(s: StimState, i: StimInput, dtSec: number): StimState {
  if (i.panicked || !i.armed)
    return STIM_OFF
  const stalled = !(dtSec <= STALL_SEC)
  const dt = stalled ? 0 : Math.max(0, Math.min(0.25, dtSec))
  const a = stepChannel(s.a, i.maxA, i.boxA, dt)
  const b = stepChannel(s.b, i.maxB, i.boxB, dt)

  let env = stalled ? 0 : clamp01(s.env)
  let starting = stalled ? false : s.starting
  const target = i.live ? clamp01(i.intensity) : 0
  if (target < env) {
    env = Math.max(target, env - ENV_FALL_PER_SEC * dt)
    starting = false
  }
  else if (target > env) {
    if (env <= SILENT)
      starting = true
    const rate = starting ? Math.min(ENV_RISE_PER_SEC, target / ENV_START_SEC) : ENV_RISE_PER_SEC
    env = Math.min(target, env + rate * dt)
    if (env >= target)
      starting = false
  }
  if (env <= SILENT && target === 0)
    env = 0
  return { a, b, env, starting }
}

/** The strengths to send now: whole steps, rounded down so a rise never runs ahead. */
export function strengthsOf(s: StimState): { a: number, b: number } {
  return { a: wholeStrength(s.a.level), b: wholeStrength(s.b.level) }
}

/**
 * The box says a channel is at `reported` when that is not what it was told:
 * its wheel was turned (a B1 with sequence 0), or it took less than it was
 * asked. It is there already, so that is the level now. Lower than before,
 * it is also the new top until the slider moves; higher (the wheel turned
 * up, within the soft limit), a rise toward the max carries on from there.
 * Never above the max. While off it changes nothing: off stays at 0.
 */
export function boxMoved(s: StimState, ch: 'a' | 'b', reported: number): StimState {
  const c = s[ch]
  if (c.max <= 0)
    return s
  const r = Math.min(wholeStrength(reported), c.max)
  const was = wholeStrength(c.level)
  const cap = r < was ? r : Math.max(c.cap, r)
  return { ...s, [ch]: { level: r, cap, max: c.max } }
}

// ─── The motion as waveforms ─────────────────────────────────────────────────

/** Pulse rate with the stroke still or slow, and at a brisk pace. Faster strokes, faster pulses. */
export const PULSE_HZ_CALM = 20
export const PULSE_HZ_BRISK = 80
/** "Together": the top of the stroke still gets this much, so a slow stroke does not drop out. */
export const TOGETHER_FLOOR = 0.25

/**
 * How fast the stroke is going, as a 0–1 level that holds through the turn
 * at each end. `prevLast` is the position the last update ended on (null at
 * first), `samples` this update's positions.
 */
export function nextSpeedLevel(prevLevel: number, prevLast: number | null, samples: readonly number[], dtMs: number): number {
  let travel = 0
  let from = prevLast ?? samples[0] ?? 0
  for (const p of samples) {
    travel += Math.abs(p - from)
    from = p
  }
  const sec = (samples.length * 25) / 1000
  const raw = sec > 0 ? speedToLevel(travel / sec) : 0
  return clamp01(smoothLevel(clamp01(prevLevel), raw, dtMs, 100, 400))
}

/** Each channel's share (0–1) for one stroke position (0 bottom, 1 top) and speed level. */
export function shapeFor(mapping: CoyoteMapping, position: number, speedLevel: number): { a: number, b: number } {
  const p = Number.isFinite(position) ? Math.max(0, Math.min(1, position)) : 0.5
  const depth = TOGETHER_FLOOR + (1 - TOGETHER_FLOOR) * (1 - p)
  switch (mapping) {
    case 'together':
      return { a: depth, b: depth }
    case 'split':
      return { a: depth, b: clamp01(speedLevel) }
    default: {
      // A at the bottom, B at the top, even in the middle: e-stim audio's two-channel pan.
      const m = balanceMix(p)
      return { a: m.left.c, b: m.right.c }
    }
  }
}

/**
 * Both channels' next 100 ms: one sample of the stroke per 25 ms pair, the
 * pulse rate from the speed, every intensity scaled by `env`.
 */
export function wavesFor(mapping: CoyoteMapping, samples: readonly number[], speedLevel: number, env: number): { a: Wave, b: Wave } {
  const e = clamp01(env)
  if (e <= 0)
    return { a: SILENT_WAVE, b: SILENT_WAVE }
  const hz = PULSE_HZ_CALM + (PULSE_HZ_BRISK - PULSE_HZ_CALM) * clamp01(speedLevel)
  const f = hzToFreqByte(hz)
  const freq = [f, f, f, f]
  const ia: number[] = []
  const ib: number[] = []
  for (let k = 0; k < SLOTS; k++) {
    const s = shapeFor(mapping, samples[k] ?? samples[samples.length - 1] ?? 0.5, speedLevel)
    ia.push(Math.round(WAVE_INTENSITY_MAX * e * s.a))
    ib.push(Math.round(WAVE_INTENSITY_MAX * e * s.b))
  }
  return { a: { freq, intensity: ia }, b: { freq, intensity: ib } }
}

/**
 * Both channels' waves `k` of the way to swapped (the "Swap A and B"
 * setting, crossfaded as e-stim audio's left and right are, lib/estim
 * stepSwap): each channel's intensity a blend of its own and the other's, so
 * neither jumps, nor gets more than the stronger of the two had. The
 * strengths aren't touched: each channel keeps its own max and wheel, which
 * belong to the electrodes on it.
 */
export function swapWaves(w: { a: Wave, b: Wave }, k: number): { a: Wave, b: Wave } {
  const x = clamp01(k)
  if (x === 0)
    return w
  const blend = (own: Wave, other: Wave): Wave => ({
    freq: x < 0.5 ? own.freq : other.freq,
    intensity: own.intensity.map((v, i) => Math.round((1 - x) * v + x * (other.intensity[i] ?? 0))),
  })
  return { a: blend(w.a, w.b), b: blend(w.b, w.a) }
}

/** How much of a wave is going out, 0–1, for a meter. */
export function waveShare(w: Wave): number {
  let sum = 0
  for (const v of w.intensity)
    sum += v
  return w.intensity.length ? clamp01(sum / (w.intensity.length * WAVE_INTENSITY_MAX)) : 0
}
