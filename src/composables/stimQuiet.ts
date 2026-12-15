import type { VideoReading } from '~/lib/estim'

/**
 * Breaks in the video, for both e-stim outputs: e-stim audio (useEstim) and
 * the Coyote (useCoyote). A break is a seek, a pause, the end, another video
 * or none.
 *
 * At a break whatever drives the stim jumps (lib/estim QUIET_MS), and played
 * as it comes that jump is a pop or a crackle through the box. So at each
 * break both outputs go quiet: a fast fade to silence, silence while the
 * video doesn't play (quietHolds), then the usual slow start from silence.
 * People may not be at their sharpest by then, so it never waits for them.
 *
 * The script player (useVideoSync) reports the video's clock, its seeks and
 * its stops; the playback store reports another video, or none. The outputs
 * look here on each of their updates.
 */

let video: VideoReading = { ms: 0, rate: 1, playing: false, at: Number.NEGATIVE_INFINITY }
let lastBreak = { seq: 0, at: Number.NEGATIVE_INFINITY }

/** The script player's reading of the video's clock: every frame while it follows the video, and once when it stops. */
export function stimClock(ms: number, rate: number, playing: boolean) {
  video = { ms, rate, playing, at: performance.now() }
}

/** The video's clock as last read. */
export function stimVideo(): VideoReading {
  return video
}

/** A break in the video: both e-stim outputs go quiet, from their next update. */
export function quietStim() {
  lastBreak = { seq: lastBreak.seq + 1, at: performance.now() }
}

/** The last break: how many there have been, and when the last one came (ms, performance.now()). */
export function lastStimBreak(): { seq: number, at: number } {
  return lastBreak
}
