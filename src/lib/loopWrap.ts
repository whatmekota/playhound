import type { FunscriptAction } from './funscriptParser'

/**
 * A video playing round and round: Repeat one (the <video> loops by itself)
 * or an A–B loop. The devices read its script the same way round, so the
 * end leads into the start like any other stretch of the script.
 *
 * Read as written, a script stops at its last action and waits at its first:
 * at each turn the device held still to the end, jumped to where the script
 * starts and held still again until its first action. The looped view lays
 * the end's actions before the start and the start's after the end, so the
 * last stroke heads into the first, and a device reading ahead (its latency,
 * a toy's timing) reads the start while the video is still at the end.
 */

/** The stretch of video that plays over and over, ms: from `from` up to `to`, then `from` again. */
export interface LoopSpan { from: number, to: number }

/** Loops shorter than this are left alone (a mis-set A–B). */
export const MIN_LOOP_MS = 200

/**
 * How far past either end of the loop its script is carried round, ms. More
 * than anything reads ahead or around by: the device latency (±1 s), a toy's
 * timing (0.5 s), a linked axis's delay (0.5 s), the vibration's look either
 * side for speed (0.6 s).
 */
export const LOOP_MARGIN_MS = 5000

/**
 * How near the loop's end the video was last seen playing, at most, for a jump
 * back to its start to be the loop going round, ms at 1×: an A–B loop jumps
 * on a timeupdate, a quarter second or so late.
 */
export const WRAP_NEAR_MS = 1000

/** How close to the loop's start the jump must land, ms. */
export const WRAP_LAND_MS = 250

/**
 * The loop the video plays, ms, or null when it plays straight on: an A–B
 * loop that is on, else the video's own loop (Repeat one) over its length.
 */
export function loopSpanOf(
  ab: { on: boolean, start: number | null, end: number | null },
  video: { loops: boolean, duration: number },
): LoopSpan | null {
  if (ab.on && ab.start !== null && ab.end !== null && (ab.end - ab.start) * 1000 >= MIN_LOOP_MS)
    return { from: ab.start * 1000, to: ab.end * 1000 }
  if (video.loops && Number.isFinite(video.duration) && video.duration * 1000 >= MIN_LOOP_MS)
    return { from: 0, to: video.duration * 1000 }
  return null
}

/**
 * The loop, if the playhead (`ms`) is in it. Sought out of an A–B loop (to
 * before A), the video plays on as it is until it reaches it, and so does
 * the script. A little either side counts: a jump lands, and an A–B loop
 * jumps back, a moment late.
 */
export function loopAt(span: LoopSpan | null, ms: number): LoopSpan | null {
  return span && ms >= span.from - WRAP_LAND_MS && ms <= span.to + WRAP_NEAR_MS ? span : null
}

/** The loop in a script's own time: its offset moves it with the actions. */
export function shiftSpan(span: LoopSpan | null, offsetMs: number): LoopSpan | null {
  return span && offsetMs ? { from: span.from + offsetMs, to: span.to + offsetMs } : span
}

/**
 * A jump from `prevMs` (where the video last played) to `nowMs` is the loop
 * going round: from near its end to its start. Anything else is a seek.
 */
export function isLoopWrap(prevMs: number, nowMs: number, span: LoopSpan | null, rate = 1): boolean {
  if (!span || !Number.isFinite(prevMs) || !Number.isFinite(nowMs))
    return false
  return prevMs >= span.to - WRAP_NEAR_MS * Math.max(1, rate) && Math.abs(nowMs - span.from) <= WRAP_LAND_MS
}

/**
 * The actions as the loop plays them: those from the loop's start up to its
 * end, with the rounds before and after laid alongside as far as `margin`
 * reaches (and one action past it, so there is always one to head for).
 * Fewer than two actions in the loop: the script as it is.
 */
export function loopedActions(actions: readonly FunscriptAction[], span: LoopSpan, margin = LOOP_MARGIN_MS): FunscriptAction[] {
  const len = span.to - span.from
  const inside = actions.filter(a => a.at >= span.from && a.at < span.to)
  if (!(len >= MIN_LOOP_MS) || inside.length < 2)
    return actions as FunscriptAction[]
  const before: FunscriptAction[] = []
  for (let k = 1, more = true; more; k++) {
    for (let i = inside.length - 1; i >= 0 && more; i--) {
      const at = inside[i].at - k * len
      before.push({ at, pos: inside[i].pos })
      more = at >= span.from - margin
    }
  }
  const after: FunscriptAction[] = []
  for (let k = 1, more = true; more; k++) {
    for (let i = 0; i < inside.length && more; i++) {
      const at = inside[i].at + k * len
      after.push({ at, pos: inside[i].pos })
      more = at <= span.to + margin
    }
  }
  return [...before.reverse(), ...inside, ...after]
}

/**
 * Each script's looped actions, built once per loop rather than per frame.
 * Keyed by the actions array, so a reloaded or edited script simply misses.
 */
const views = new WeakMap<readonly FunscriptAction[], { from: number, to: number, looped: FunscriptAction[] }>()

/** The actions as the loop plays them (loopedActions), or as they are with no loop. */
export function loopedView(actions: FunscriptAction[], span: LoopSpan | null): FunscriptAction[] {
  if (!span || actions.length < 2)
    return actions
  const hit = views.get(actions)
  if (hit && hit.from === span.from && hit.to === span.to)
    return hit.looped
  const looped = loopedActions(actions, span)
  views.set(actions, { from: span.from, to: span.to, looped })
  return looped
}
