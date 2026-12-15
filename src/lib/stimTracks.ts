/**
 * Stim tracks: an audio file made for an e-stim box, next to the video it
 * goes with, played on the e-stim output in step with the video in place of
 * the signal playhound makes from the stroke.
 *
 * Which files count, in the video's folder:
 * - "Clip.estim.mp3", "Clip (e-stim).mp3", "Clip_stim.wav", "Clip [restim].flac":
 *   the video's name and a stim word. Used on their own.
 * - "Clip.mp3" next to "Clip.mp4": offered, not used on its own (it could be
 *   the soundtrack), unless the video's own name says stim ("Estim Hero 7").
 * - Anything else ("Clip (music).mp3") is not one.
 *
 * How the track follows the video is followStep. Vue-free, unit tested.
 */
import { isAudioName } from './mediaFiles'

/** 'stim': its name says so; 'same': only named like the video. */
export type StimKind = 'stim' | 'same'

export interface StimTrackPair<T> {
  /** Index into the video names. */
  video: number
  file: T
  kind: StimKind
}

/** A stim word on its own: "estim", "e-stim", "stim", "restim", "stereostim", with a number after it or not. */
const STIM_WORD = /(?:^|[^a-z0-9])(?:e-?stim|restim|stereostim|stim)\d*(?:$|[^a-z0-9])/i
/** What may come between the video's name and the rest: "Clip.estim", "Clip (estim)", "Clip_estim". */
const SEPARATOR = /^[\s.\-_([{]/

function stemOf(name: string) {
  return name.replace(/\.[^.]+$/, '')
}

export function saysStim(text: string): boolean {
  return STIM_WORD.test(text)
}

/**
 * The stim tracks among `audios` for the videos in one folder. Each file
 * goes with the video whose name it starts with, the longest when several
 * do ("Clip 2.estim.mp3" is Clip 2's, not Clip's). Stim-named ones first,
 * then by name.
 */
export function pairStimTracks<T extends { name: string }>(videoNames: readonly string[], audios: readonly T[]): StimTrackPair<T>[] {
  const stems = videoNames.map(n => stemOf(n).toLowerCase())
  const out: StimTrackPair<T>[] = []
  for (const file of audios) {
    if (!isAudioName(file.name))
      continue
    const stem = stemOf(file.name).toLowerCase()
    let best = -1
    for (let i = 0; i < stems.length; i++) {
      const v = stems[i]
      if (!stem.startsWith(v) || (stem.length > v.length && !SEPARATOR.test(stem.slice(v.length))))
        continue
      if (best < 0 || v.length > stems[best].length)
        best = i
    }
    if (best < 0)
      continue
    const rest = stem.slice(stems[best].length)
    const kind: StimKind | null = rest
      ? saysStim(rest) ? 'stim' : null
      : saysStim(stems[best]) ? 'stim' : 'same'
    if (kind)
      out.push({ video: best, file, kind })
  }
  return out.sort((a, b) => (a.kind === b.kind ? a.file.name.localeCompare(b.file.name, undefined, { numeric: true }) : a.kind === 'stim' ? -1 : 1))
}

/**
 * Which of a video's tracks plays: the one the user chose for it (a file
 * name), none when they chose none (''), or with no choice (undefined, or a
 * file no longer there) the first stim-named one.
 */
export function pickStimTrack<T extends { file: { name: string }, kind: StimKind }>(tracks: readonly T[], choice: string | undefined): T | null {
  if (choice === '')
    return null
  if (choice) {
    const chosen = tracks.find(t => t.file.name === choice)
    if (chosen)
      return chosen
  }
  return tracks.find(t => t.kind === 'stim') ?? null
}

// ─── Following the video ─────────────────────────────────────────────────────

/** Further off than this, s: jump there. */
export const TRACK_SEEK_SEC = 0.25
/** Closer than this, s: play at the video's own rate (currentTime itself moves in steps of 10–20 ms). */
export const TRACK_CLOSE_SEC = 0.04
/** The most the rate is nudged by to close a gap, as a fraction. */
export const TRACK_NUDGE_MAX = 0.03
/** After a jump, wait this long before judging again, ms: the element takes a moment to get there. */
export const TRACK_SEEK_WAIT_MS = 400

export interface FollowInput {
  /** Where the track is, s, and whether it is paused. */
  at: number
  paused: boolean
  /** Its length, s; NaN or 0 until known. */
  duration: number
  /** Where the video is, s, its rate, and whether it plays. */
  target: number
  rate: number
  playing: boolean
  /** The output has faded to silence, so a pause, a jump or a start makes no click. */
  silent: boolean
  /** Now, and when the last jump may be judged again, ms. */
  now: number
  seekWaitUntil: number
}

/** The video has run past the end of a track of `duration` s (unknown yet: not). */
export function pastEnd(target: number, duration: number): boolean {
  return Number.isFinite(duration) && duration > 0 && target >= duration
}

export type FollowStep
  = | { do: 'none' }
    | { do: 'quiet' }
    | { do: 'pause' }
    | { do: 'seek', to: number, rate: number }
    | { do: 'play', rate: number }
    | { do: 'rate', rate: number }

/**
 * What the track should do this tick to stay with the video.
 *
 * The video paused or stopped: the track plays on while the output fades
 * out, then pauses (pausing at once would cut it off with a click). Playing:
 * a gap past TRACK_SEEK_SEC is a jump (a seek in the video, a resume after
 * the fade ran on); a smaller one closes by playing up to 3% faster or
 * slower, which no one feels; the two sound outputs' clocks drift apart by
 * about that much over a long video. Past the track's end it rests.
 *
 * A jump or a start played out loud is a pop, so both wait for silence: with
 * the output sounding, the step is 'quiet' (fade out fast first, lib/estim
 * QUIET_MS), and the jump comes on a later tick.
 */
export function followStep(i: FollowInput): FollowStep {
  if (!i.playing || pastEnd(i.target, i.duration))
    return !i.paused && i.silent ? { do: 'pause' } : { do: 'none' }
  if (i.now < i.seekWaitUntil)
    return { do: 'none' }
  const gap = i.at - i.target
  if (Math.abs(gap) > TRACK_SEEK_SEC)
    return i.silent ? { do: 'seek', to: Math.max(0, i.target), rate: i.rate } : { do: 'quiet' }
  if (i.paused)
    return i.silent ? { do: 'play', rate: i.rate } : { do: 'quiet' }
  const nudge = Math.abs(gap) < TRACK_CLOSE_SEC ? 0 : Math.max(-TRACK_NUDGE_MAX, Math.min(TRACK_NUDGE_MAX, gap * 0.3))
  return { do: 'rate', rate: i.rate * (1 - nudge) }
}
