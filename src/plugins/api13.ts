/**
 * Plugin API 13: extra axes a plugin drives live. A plugin only sets
 * parameters (AxisTarget); playhound runs the generator per axis, so range,
 * invert, the speed ceiling, the intensity knob, panic and ramps stay in one
 * code path. This file is the pure part: sanitising a target and stepping one
 * axis by one frame. The engine calls stepAxis and sends the position.
 */
import type { AxisTarget } from './types'
import type { StrokeShape } from '~/stores/motionStore'
import { applyDepth, clamp, lerp, rampToward, strokePosition } from '~/lib/motionMath'

/** The channels a plugin may drive: twist, roll, pitch, surge, sway. */
export const PLUGIN_AXES = ['R0', 'R1', 'R2', 'L1', 'L2'] as const

/** What a plugin has asked for, after clean-up: every field has a value. */
export interface AxisGoal {
  /** Absolute cycles per minute; ignored while `ratio` is not null. */
  spm: number
  /** Times the stroke's ramped speed, 0–4; null: use `spm`. */
  ratio: number | null
  depth: number
  center: number
  shape: StrokeShape
  /** 0–1 of a cycle behind. */
  phase: number
}

/** One held axis: the goal, and where the ramps and the phase are now. Mutated in place by stepAxis. */
export interface AxisRun {
  goal: AxisGoal
  /** 'run' follows the goal; 'still' ramps depth to 0 and eases to home, then holds. */
  mode: 'run' | 'still'
  /** Current ramped values. */
  spm: number
  depth: number
  center: number
  /** The axis's own phase in cycles, unwrapped, so a ratio such as 0.3 or 1.7 never jumps. */
  cycles: number
  /** The phase offset in force, in cycles; it slews toward goal.phase instead of jumping. */
  offset: number
  /** The last position stepAxis returned; null before the first step (the axis then starts from home). */
  pos: number | null
  /** The shape in force; it follows goal.shape through a cross-fade so a change never jumps. */
  shape?: StrokeShape
  /** The shape being faded out, and how far the fade is (1 = done). */
  prevShape?: StrokeShape
  blend?: number
  /** While still: ms since it began, and where it began; unset in run mode. */
  stillT?: number
  stillFrom?: number
}

/** What the engine knows this frame; the same numbers that scale L0. */
export interface AxisLimits {
  /** Speed ceiling, cycles per minute (motion.maxSpm). */
  maxSpm: number
  spmRampPerSec: number
  depthRampPerSec: number
  /** Knob and hold-back, as tick() computes them for L0. */
  depthFactor: number
  rateFactor: number
  /** The channel's resting position, 0–1 (deviceStore.axisConfigs[ch].defaultPos). */
  home: number
}

/** A held channel in the motion store: who holds it and its run state. */
export interface HeldAxis {
  /** The plugin's id and display name. */
  owner: string
  ownerName: string
  run: AxisRun
  /** release() was called: the run is 'still', and the engine deletes this entry once the axis has settled at home. */
  releasing?: boolean
}

/** The easing time of `still` and of giving a channel back, ms. */
export const HOME_MS = 600

const TAU = Math.PI * 2
const SHAPES: readonly string[] = ['sine', 'ease', 'pulse', 'saw', 'sharp']
/** Slowest a plugin may move the middle of the swing: a full sweep takes 2 s, slow enough not to slam, quick enough to follow. */
const CENTER_RATE = 0.5
/** How fast a phase change slews, cycles per second (it also respects the speed ceiling). */
const OFFSET_SLEW = 1
const SHAPE_FADE_S = 0.4

const finite = (v: unknown, fallback: number): number => typeof v === 'number' && Number.isFinite(v) ? v : fallback

/** A target as a plugin sent it, cleaned: unknown keys, non-numbers, NaN and Infinity dropped; numbers clamped; phase wrapped to 0–1. Never throws. */
export function cleanAxisTarget(raw: unknown): AxisTarget {
  const out: AxisTarget = {}
  try {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
      return out
    const r = raw as Record<string, unknown>
    const num = (v: unknown): number | undefined => typeof v === 'number' && Number.isFinite(v) ? v : undefined
    const spm = num(r.spm)
    if (spm !== undefined)
      out.spm = Math.max(0, spm)
    const ratio = num(r.ratio)
    if (ratio !== undefined)
      out.ratio = clamp(ratio, 0, 4)
    const depth = num(r.depth)
    if (depth !== undefined)
      out.depth = clamp(depth, 0, 1)
    const center = num(r.center)
    if (center !== undefined)
      out.center = clamp(center, 0, 1)
    if (typeof r.shape === 'string' && SHAPES.includes(r.shape))
      out.shape = r.shape as StrokeShape
    const phase = num(r.phase)
    if (phase !== undefined)
      out.phase = ((phase % 1) + 1) % 1
  }
  catch {
    // A hostile getter or proxy: keep what was read so far.
  }
  return out
}

/** Where an axis was last sent, 0–1, if that is known; null otherwise. */
const startAt = (at: unknown): number | null => typeof at === 'number' && Number.isFinite(at) ? clamp(at, 0, 1) : null

/**
 * A fresh run for a channel: still, depth 0, and where the axis is (`at`, the
 * last position sent on it: a link's, the secondary axes', a script's), so
 * taking a channel over never jumps it. Without `at` it starts from home.
 */
export function newAxisRun(home: number, at?: number): AxisRun {
  const h = clamp(finite(home, 0.5), 0, 1)
  const from = startAt(at)
  return {
    goal: { spm: 0, ratio: null, depth: 0, center: h, shape: 'sine', phase: 0 },
    mode: 'still',
    spm: 0,
    depth: 0,
    center: from ?? h,
    cycles: 0,
    offset: 0,
    pos: from,
    shape: 'sine',
    prevShape: 'sine',
    blend: 1,
  }
}

/**
 * Merge a cleaned target into the run: omitted fields keep their value, the
 * mode becomes 'run'. `at` is where the axis was last sent: a run that starts
 * again from still starts there, not where it last stood itself (a script or
 * a link may have moved the channel since).
 */
export function applyAxisTarget(run: AxisRun, target: AxisTarget, at?: number): void {
  const g = run.goal
  const wasStill = run.mode === 'still'
  const from = wasStill ? startAt(at) : null
  if (from !== null) {
    run.pos = from
    run.center = from
    run.depth = 0
  }
  // Ratio rule: a target with `ratio` switches ratio mode on; one with `spm` and no `ratio` switches it off; neither keeps the mode.
  if (target.spm !== undefined)
    g.spm = target.spm
  if (target.ratio !== undefined)
    g.ratio = target.ratio
  else if (target.spm !== undefined)
    g.ratio = null
  if (target.depth !== undefined)
    g.depth = target.depth
  if (target.center !== undefined)
    g.center = target.center
  if (target.shape !== undefined)
    g.shape = target.shape
  if (target.phase !== undefined)
    g.phase = target.phase
  run.mode = 'run'
  run.stillT = undefined
  run.stillFrom = undefined
  // Nothing swings yet (depth 0), so a start from still takes its phase and shape without a visible jump.
  if (wasStill && run.depth < 1e-6) {
    run.cycles = 0
    run.offset = g.phase
    run.shape = g.shape
    run.blend = 1
  }
}

/**
 * Drop the axis where it stands, as settled: nothing more is sent for it. For a
 * channel a playing script writes, where even the ease home would fight it.
 */
export function parkAxisRun(run: AxisRun, home: number): void {
  const h = clamp(finite(home, 0.5), 0, 1)
  Object.assign(run, { mode: 'still', pos: h, center: h, depth: 0, spm: 0, stillT: HOME_MS, stillFrom: h })
}

/** Ask the run to settle: mode 'still'. */
export function stillAxisRun(run: AxisRun): void {
  if (run.mode === 'still')
    return
  run.mode = 'still'
  run.stillT = undefined
  run.stillFrom = undefined
}

/**
 * Advance one axis by one frame and return the position to send, 0–1, before
 * range and invert. `strokeStep` is how far the stroke phase moved this frame
 * in radians (signed, the short way round; 0 when no stroke runs). Never faster
 * than limits.maxSpm, whatever the goal; ramps the speed, depth and centre.
 *
 * Ratio mode adds ratio x strokeStep (already scaled by knob and hold) to the
 * axis's own cycle count; with strokeStep 0 it holds while depth keeps ramping.
 * It speeds up no faster than spmRampPerSec, whether the ratio or the stroke
 * jumped, and slows down at once. run.spm is the speed it has ramped up to; it
 * falls no faster than the ramp, so one frame without stroke movement does not
 * start the ramp again from nothing.
 * 'still' drops depth and spm at once and eases the position from where it was
 * to home in HOME_MS (smoothstep), then holds it exactly there.
 */
export function stepAxis(run: AxisRun, limits: AxisLimits, strokeStep: number, dt: number): number {
  const t = typeof dt === 'number' && dt > 0 && Number.isFinite(dt) ? dt : 0
  const home = clamp(finite(limits.home, 0.5), 0, 1)

  if (run.pos === null) {
    run.pos = home
    run.center = home
    run.depth = 0
  }

  if (run.mode === 'still') {
    if (run.stillT === undefined) {
      run.stillT = 0
      run.stillFrom = run.pos
    }
    run.stillT += t * 1000
    const k = run.stillT >= HOME_MS - 1e-6 ? 1 : run.stillT / HOME_MS
    const from = run.stillFrom ?? home
    const pos = k >= 1 ? home : from + (home - from) * (k * k * (3 - 2 * k))
    // Keep the state equal to the output so a target arriving mid-ease carries on from here.
    run.depth = 0
    run.spm = 0
    run.center = pos
    run.pos = pos
    return pos
  }

  const g = run.goal
  const maxSpm = Math.max(0, finite(limits.maxSpm, 0))
  const cap = maxSpm / 60 * t // the most cycles this frame may add, either way round
  const rateFactor = clamp(finite(limits.rateFactor, 1), 0, 1)
  const depthFactor = clamp(finite(limits.depthFactor, 1), 0, 1)

  run.depth = rampToward(run.depth, clamp(g.depth * depthFactor, 0, 1), finite(limits.depthRampPerSec, 0), t)
  run.center = rampToward(run.center, g.center, CENTER_RATE, t)

  let base: number
  if (g.ratio !== null) {
    const ramp = Math.max(0, finite(limits.spmRampPerSec, 0)) * t
    const rise = Math.min(cap, (run.spm + ramp) / 60 * t)
    base = clamp(g.ratio * finite(strokeStep, 0) / TAU, -rise, rise)
    if (t > 0)
      run.spm = Math.max(Math.abs(base) / t * 60, Math.min(run.spm - ramp, maxSpm))
  }
  else {
    const want = clamp(g.spm * rateFactor, 0, maxSpm)
    run.spm = Math.min(rampToward(run.spm, want, finite(limits.spmRampPerSec, 0), t), maxSpm)
    base = run.spm / 60 * t
  }

  // The phase slew shares the ceiling with the base speed: their sum is capped, not each part.
  // shortcut: a slew against a base speed already at the ceiling waits until the speed drops, fine while ceilings are rarely sat on.
  const d = g.phase - run.offset
  const slew = clamp(d - Math.round(d), -OFFSET_SLEW * t, OFFSET_SLEW * t)
  const total = clamp(base - slew, -cap, cap)
  run.cycles += base
  run.offset += base - total

  const phaseRad = TAU * (run.cycles - run.offset)
  let blend = run.blend ?? 1
  if (run.shape === undefined) {
    run.shape = g.shape
    blend = 1
  }
  else if (blend >= 1 && g.shape !== run.shape) {
    // A change during a running fade waits for it to end, so the position never jumps.
    run.prevShape = run.shape
    run.shape = g.shape
    blend = 0
  }
  blend = Math.min(1, blend + t / SHAPE_FADE_S)
  run.blend = blend
  let unit = strokePosition(phaseRad, run.shape)
  if (blend < 1 && run.prevShape !== undefined)
    unit = lerp(strokePosition(phaseRad, run.prevShape), unit, blend * blend * (3 - 2 * blend))

  const pos = applyDepth(unit, run.center, run.depth)
  run.pos = pos
  return pos
}

/** Whether a still axis has reached home and stays there (the engine may stop sending). */
export function axisSettled(run: AxisRun, home: number): boolean {
  return run.mode === 'still' && run.pos !== null && run.depth < 1e-3 && Math.abs(run.pos - home) < 1e-3
}
