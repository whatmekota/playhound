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
 * A path as a script, for a device that plays points itself (the Handy
 * buffers a script's points ahead instead of taking moves live): the points
 * on the path's own clock, starting with the lead-in from where the stroke
 * was. Nothing here is shaped yet: the speed ceiling, knob, range and edges
 * are the player's to apply, as for any script.
 */
export interface PathScript {
  /** Changes with every new move, play or stop, so a follower knows to start over. */
  id: number
  /** performance.now() at the path's time 0. */
  start: number
  /** `at` ms on the path's clock, `pos` 0–1, sorted, one per time. Loops come unrolled up to `until`. */
  points: PathPoint[]
  /** Path time the points reach to: Infinity for a one-off (all of it), else where an unrolled loop stops for now. */
  until: number
}

/**
 * Points held to a top speed, `maxPerMs` of the range per millisecond (the
 * speed ceiling): each point goes as far toward where it asks as there is
 * time for since the one before, so a path faster than the ceiling plays
 * shallower, never faster, as the engine's ramp does for the stroke it
 * follows live. The first point stands: it is where the stroke already is.
 */
export function capPathSpeed(points: readonly PathPoint[], maxPerMs: number): PathPoint[] {
  if (!points.length || !(maxPerMs > 0))
    return points.slice()
  const out: PathPoint[] = [points[0]!]
  for (let i = 1; i < points.length; i++) {
    const prev = out[i - 1]!
    const p = points[i]!
    const reach = maxPerMs * (p.at - prev.at)
    out.push({ at: p.at, pos: prev.pos + Math.max(-reach, Math.min(reach, p.pos - prev.pos)) })
  }
  return out
}

/** How far ahead a loop is unrolled at a time, and the most points one unrolling holds. */
export const PATH_SCRIPT_WINDOW_MS = 30 * 60_000
const PATH_SCRIPT_MAX_POINTS = 50_000
/** A loop is unrolled again once its follower is this close to the end of what it has. */
const PATH_SCRIPT_RENEW_MS = 60_000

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
  private id = 0
  private scriptCache: PathScript | null = null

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
    this.id++
  }

  /** Whether a path plays at `now` (not resting, not past a one-off's end). */
  busy(now: number): boolean {
    if (!this.points.length)
      return false
    return this.period > 0 || now - this.start < this.points[this.points.length - 1]!.at
  }

  /**
   * The path as a script (see PathScript), or null while it rests or once a
   * one-off has ended. The same object comes back frame after frame until
   * the path changes or a loop needs unrolling further.
   */
  script(now: number): PathScript | null {
    if (!this.busy(now)) {
      this.scriptCache = null
      return null
    }
    const c = this.scriptCache
    if (c && c.id === this.id && now - this.start < c.until - PATH_SCRIPT_RENEW_MS)
      return c
    this.scriptCache = { id: this.id, start: this.start, ...this.unrolled(now - this.start + PATH_SCRIPT_WINDOW_MS) }
    return this.scriptCache
  }

  /** The lead-in and the points, a loop's rounds laid end to end up to `until` (path time). */
  private unrolled(until: number): { points: PathPoint[], until: number } {
    const out: PathPoint[] = []
    // A point at the time of the one before it wins, as along() lets the
    // later point win (a first point at 0 replaces the lead-in).
    const push = (at: number, pos: number) => {
      if (out.length && out[out.length - 1]!.at === at)
        out[out.length - 1] = { at, pos }
      else
        out.push({ at, pos })
    }
    push(0, this.lead)
    for (const p of this.points)
      push(p.at, p.pos)
    if (!this.period)
      return { points: out, until: Number.POSITIVE_INFINITY }
    let round = 1
    while (round * this.period < until && out.length < PATH_SCRIPT_MAX_POINTS) {
      // Each round leads in from the last point, which is where the one before ended.
      for (const p of this.points)
        push(round * this.period + p.at, p.pos)
      round++
    }
    return { points: out, until: round * this.period }
  }

  private begin(points: PathPoint[], looped: boolean, now: number) {
    this.lead = this.at(now)
    this.rest = this.lead
    this.points = points
    this.start = now
    this.period = looped ? points[points.length - 1]!.at : 0
    this.id++
  }
}

/**
 * The path the engine follows in direct mode, when a plugin holds one
 * (pluginStore's motion.direct). Null: the stick or the stroke pad, as before.
 * `script` is the same path as a script, for devices that buffer points.
 */
export const directDrive: {
  feed: ((now: number) => number) | null
  script: ((now: number) => PathScript | null) | null
} = { feed: null, script: null }
