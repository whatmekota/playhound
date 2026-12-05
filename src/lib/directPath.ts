/**
 * A plugin's own stroke, point by point (plugin API 12, motion.direct): where
 * the stroke axis should be at any moment, from a move to one position or a
 * pattern of funscript-like points, played once or looped.
 *
 * This only says where the stroke should be. The motion engine's direct mode
 * (the gamepad's and the stroke pad's) takes it from there, so the speed
 * ceiling, the intensity knob, the user's range, edges and panic all apply as
 * they do to the stick: a path faster than the ceiling allows is followed as
 * fast as it allows, never faster.
 *
 * Times are performance.now() milliseconds, what the engine's frames carry.
 */

/** One point: `at` ms from the start of the path, `pos` 0 (bottom) – 1 (top). */
export interface PathPoint { at: number, pos: number }

/** The most points one path may hold (a few hours of fast strokes). */
export const MAX_PATH_POINTS = 100_000

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/**
 * Funscript-style actions (`at` ms from now, `pos` 0–100) as path points:
 * sorted, clamped, the unusable dropped, one point per time (the last given
 * wins). Null if none are usable. Throws past MAX_PATH_POINTS.
 */
export function pathPointsOf(actions: unknown): PathPoint[] | null {
  if (!Array.isArray(actions))
    return null
  if (actions.length > MAX_PATH_POINTS)
    throw new RangeError(`a path takes at most ${MAX_PATH_POINTS} points`)
  const byTime = new Map<number, number>()
  for (const a of actions) {
    if (!a || typeof a !== 'object')
      continue
    const at = (a as { at?: unknown }).at
    const pos = (a as { pos?: unknown }).pos
    if (typeof at !== 'number' || typeof pos !== 'number' || !Number.isFinite(at) || !Number.isFinite(pos) || at < 0)
      continue
    byTime.set(Math.round(at), clamp01(pos / 100))
  }
  if (!byTime.size)
    return null
  return [...byTime].sort((a, b) => a[0] - b[0]).map(([at, pos]) => ({ at, pos }))
}

/** Linear position at `t` along points that start at `from` (time 0, the lead-in). */
function along(points: PathPoint[], from: number, t: number): number {
  if (t < 0)
    return from
  const last = points[points.length - 1]!
  if (t >= last.at)
    return last.pos
  // The first point at or after t (the engine asks ~60 times a second, and a
  // path may hold hours of points).
  let lo = 0
  let hi = points.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (points[mid]!.at < t)
      lo = mid + 1
    else
      hi = mid
  }
  const next = points[lo]!
  const prevAt = lo ? points[lo - 1]!.at : 0
  const prevPos = lo ? points[lo - 1]!.pos : from
  const span = next.at - prevAt
  return span <= 0 ? next.pos : prevPos + (next.pos - prevPos) * ((t - prevAt) / span)
}

/**
 * Where the stroke is told to be. Starts resting at `pos`; `move` and `play`
 * replace whatever it was doing, starting from where it is at that moment.
 */
export class DirectPath {
  private rest: number
  private points: PathPoint[] = []
  private start = 0
  private lead = 0
  private period = 0

  constructor(pos: number) {
    this.rest = clamp01(Number.isFinite(pos) ? pos : 0.5)
  }

  /** Where it should be at `now`, 0–1. */
  at(now: number): number {
    if (!this.points.length)
      return this.rest
    const t = now - this.start
    if (!this.period)
      return along(this.points, this.lead, t)
    // Looped: each round after the first leads in from where the last ended.
    if (t < this.period)
      return along(this.points, this.lead, t)
    const round = Math.floor(t / this.period)
    const last = this.points[this.points.length - 1]!.pos
    return along(this.points, last, t - round * this.period)
  }

  /**
   * Go to `pos` (0–1) in `inMs` from `now`, from wherever it is. Returns when
   * it gets there.
   */
  move(pos: number, inMs: number, now: number): number {
    const ms = Math.max(0, Number.isFinite(inMs) ? inMs : 0)
    this.begin([{ at: Math.round(ms), pos: clamp01(pos) }], false, now)
    return now + ms
  }

  /**
   * Play `points` from `now` (their `at` counts from now). The stroke travels
   * from where it is to the first point by that point's time. Looped, the
   * points repeat every last-point-time ms, each round leading in from the
   * last point, so a pattern whose last point leads into its first loops
   * smoothly. Returns when it ends, or null when looped (or not playable as
   * a loop: then it plays once).
   */
  play(points: PathPoint[], loop: boolean, now: number): number | null {
    const period = loop ? points[points.length - 1]!.at : 0
    // A loop needs some length; a single point "looped" is just a move.
    const looped = loop && period >= 20
    this.begin(points, looped, now)
    return looped ? null : now + points[points.length - 1]!.at
  }

  /** Stay where it is at `now`. */
  stop(now: number) {
    this.rest = this.at(now)
    this.points = []
    this.period = 0
  }

  /** Whether a path plays at `now` (not resting, not past a one-off's end). */
  busy(now: number): boolean {
    if (!this.points.length)
      return false
    return this.period > 0 || now - this.start < this.points[this.points.length - 1]!.at
  }

  private begin(points: PathPoint[], looped: boolean, now: number) {
    this.lead = this.at(now)
    this.rest = this.lead
    this.points = points
    this.start = now
    this.period = looped ? points[points.length - 1]!.at : 0
  }
}

/**
 * The path the engine follows in direct mode, when a plugin holds one
 * (pluginStore's motion.direct). Null: the stick or the stroke pad, as before.
 */
export const directDrive: { feed: ((now: number) => number) | null } = { feed: null }
