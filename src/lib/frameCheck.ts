/**
 * Whether a frame taken for a video's preview is worth keeping, and where
 * else to look when it is not. Pure, so it is tested on made-up pixels.
 *
 * A preview that comes out black (a fade, a cold open, a frame the decoder
 * had not painted yet) or one flat colour (a title card's background) tells
 * nobody anything, so lib/thumbs.ts tries a few other moments first.
 */

export interface FrameStats {
  /** Mean brightness, 0–255. */
  mean: number
  /** Spread of brightness, 0–~128: how much is going on in the picture. */
  spread: number
}

/** Below this mean brightness a frame is dark. A night scene sits well above it. */
export const DARK_MEAN = 18
/** …unless this much is going on in it (lights in the dark), it is not just black. */
export const DARK_SPREAD = 24
/** Below this spread a frame is one flat colour. */
export const FLAT_SPREAD = 6
/** Other moments tried after a dull first frame, at most. */
export const DULL_RETRIES = 3

/**
 * Brightness of RGBA pixels (canvas ImageData's layout), reading every
 * `step`th pixel: a 320×180 frame has 57 600, and a few thousand say the same.
 */
export function frameStats(rgba: ArrayLike<number>, step = 4): FrameStats {
  const stride = Math.max(1, Math.floor(step)) * 4
  let n = 0
  let sum = 0
  let sumSq = 0
  for (let i = 0; i + 2 < rgba.length; i += stride) {
    // Rec. 601 luma, close enough for "is anything there".
    const y = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]
    sum += y
    sumSq += y * y
    n++
  }
  if (!n)
    return { mean: 0, spread: 0 }
  const mean = sum / n
  return { mean, spread: Math.sqrt(Math.max(0, sumSq / n - mean * mean)) }
}

/** Nearly black, or nearly one colour. */
export function isDull(s: FrameStats): boolean {
  return (s.mean < DARK_MEAN && s.spread < DARK_SPREAD) || s.spread < FLAT_SPREAD
}

/** Which of several dull frames to settle for: the one with the most going on. */
export function frameScore(s: FrameStats): number {
  return s.spread + Math.min(s.mean, 128) * 0.25
}

/**
 * Other moments to try after the first came out dull: spread over the
 * video, away from the first, in the order worth trying. Seconds.
 */
export function retryMoments(duration: number, first: number, count = DULL_RETRIES): number[] {
  if (!(duration > 0) || count <= 0)
    return []
  const out: number[] = []
  for (const f of [0.3, 0.5, 0.7, 0.2, 0.85, 0.4, 0.6]) {
    const t = duration * f
    if (Math.abs(t - first) < duration * 0.08 || out.some(o => Math.abs(o - t) < duration * 0.05))
      continue
    out.push(t)
    if (out.length >= count)
      break
  }
  return out
}

/**
 * The moment a Retake goes to from the current one: a golden-ratio step
 * along the video, so retake after retake visits new parts of it and never
 * lands back near one it showed. Keeps clear of the very start and end.
 */
export function nextRetakeMoment(duration: number, current: number | null): number {
  if (!(duration > 0))
    return 0
  const lo = 0.04
  const span = 0.92
  const at = current === null || !Number.isFinite(current) ? 0.12 : Math.min(Math.max(current / duration, 0), 1)
  // Where `at` sits within the usable stretch, then a step of 1/φ² of it.
  const rel = Math.min(Math.max((at - lo) / span, 0), 1)
  const next = (rel + 0.381966) % 1
  return duration * (lo + span * next)
}
