/**
 * Making a video's sound louder, and evening out loud and quiet videos.
 *
 * A <video> can't go past 100% volume, so the sound goes through Web Audio
 * instead (composables/useVideoSound): a copy of it (captureStream) through
 * a leveller, the volume and a boost, and a limiter, with the element itself
 * turned all but silent. This file is the arithmetic, kept apart so it can be
 * tested without a browser.
 *
 * Evening out is a slow leveller, not a compressor. A compressor works on
 * the loudness of each moment: set hard enough to bring a whispered video and
 * a shouted one together it flattens every moan and slap within them too, and
 * lifts the hiss between them. The leveller listens to the last few seconds
 * and turns the whole video up or down towards one loudness, slowly, so a
 * video keeps its own ups and downs and only its overall level changes. The
 * limiter after it only catches peaks the boost or the leveller pushed past
 * full scale.
 */

/** Volume boost, as a factor of the volume: 1 is none, 3 is 300%. */
export const BOOST_MIN = 1
export const BOOST_MAX = 3
export const BOOST_STEP = 0.1

export function clampBoost(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : BOOST_MIN
  return Math.max(BOOST_MIN, Math.min(BOOST_MAX, Math.round(n / BOOST_STEP) * BOOST_STEP))
}

/** "150%" */
export function boostLabel(v: number): string {
  return `${Math.round(clampBoost(v) * 100)}%`
}

export const dbToGain = (db: number) => 10 ** (db / 20)
export const gainToDb = (g: number) => (g > 0 ? 20 * Math.log10(g) : -Infinity)

/**
 * The leveller's settings. Levels are RMS in dBFS of the sound with its
 * lowest bass taken out (a 100 Hz high-pass on what it listens to, so a deep
 * rumble doesn't count as loud), which lands a few dB from LUFS on most
 * material.
 */
export const LEVELLER = {
  /** Where every video is brought to: about where streaming sites put speech and music. */
  targetDb: -20,
  /** Most it turns a quiet video up: more lifts the room noise with it. */
  maxUpDb: 12,
  /** Most it turns a loud one down. */
  maxDownDb: 12,
  /** Quieter than this is a pause, not quiet sound: the gain stays where it is. */
  gateDb: -50,
  /** How much of the past the level is judged on, seconds. */
  windowSec: 3,
  /** Fastest the gain rises and falls, dB a second: down faster than up, so a sudden loud part is caught. */
  upDbPerSec: 3,
  downDbPerSec: 10,
  /** For the first seconds of a video (or after a jump) it settles this many times faster. */
  settleSec: 2,
  settleRate: 4,
} as const

export interface LevelState {
  /** Mean power of the recent sound (linear), null until any has been heard. */
  power: number | null
  /** The gain it applies now, dB. */
  gainDb: number
  /** Sound heard since the start, seconds (pauses don't count). */
  heardSec: number
}

/** A new video: nothing heard, no gain. */
export function levelStart(): LevelState {
  return { power: null, gainDb: 0, heardSec: 0 }
}

/** The gain the leveller would like for a level, before it moves there gradually. */
export function wantedGainDb(levelDb: number): number {
  return Math.max(-LEVELLER.maxDownDb, Math.min(LEVELLER.maxUpDb, LEVELLER.targetDb - levelDb))
}

/**
 * One step: the level of the last `dtSec` of sound (`blockDb`, RMS dBFS
 * before any gain) folded into the running level, and the gain moved towards
 * what that level wants, no faster than the limits allow.
 */
export function levelStep(s: LevelState, blockDb: number, dtSec: number): LevelState {
  const dt = Math.max(0, Math.min(1, Number.isFinite(dtSec) ? dtSec : 0))
  if (!Number.isFinite(blockDb) || blockDb < LEVELLER.gateDb || dt === 0)
    return s
  const p = 10 ** (blockDb / 10)
  const settling = s.heardSec < LEVELLER.settleSec
  const window = settling ? LEVELLER.windowSec / LEVELLER.settleRate : LEVELLER.windowSec
  const power = s.power === null ? p : s.power + (p - s.power) * (1 - Math.exp(-dt / window))
  const want = wantedGainDb(10 * Math.log10(power))
  const rate = settling ? LEVELLER.settleRate : 1
  const up = LEVELLER.upDbPerSec * rate * dt
  const down = LEVELLER.downDbPerSec * rate * dt
  const gainDb = Math.max(s.gainDb - down, Math.min(s.gainDb + up, want))
  return { power, gainDb, heardSec: s.heardSec + dt }
}

/** RMS level of some samples, dBFS; -Infinity for silence. */
export function rmsDb(samples: ArrayLike<number>): number {
  let sum = 0
  for (let i = 0; i < samples.length; i++)
    sum += samples[i] * samples[i]
  return samples.length ? gainToDb(Math.sqrt(sum / samples.length)) : -Infinity
}

/**
 * The limiter: a DynamicsCompressorNode set hard and fast, just under full
 * scale. Web Audio's compressor adds a gain of its own after compressing (the
 * spec's "makeup gain": the 0.6th power of what the curve takes off a
 * full-scale signal); `LIMITER_MAKEUP_DB` is that gain, taken back off before
 * it so sound below the threshold passes at exactly the level it had.
 */
export const LIMITER = { threshold: -3, knee: 0, ratio: 20, attack: 0.003, release: 0.15 } as const
export const LIMITER_MAKEUP_DB = -0.6 * LIMITER.threshold * (1 - 1 / LIMITER.ratio)

/**
 * Whether a video's sound can be copied for Web Audio: a local file (a blob:
 * URL), an HLS stream (its picture and sound come in through a MediaSource,
 * so a blob too), anything from this page's own origin, or a stream from a
 * server that answers CORS (`cors`: lib/corsMedia, which also has the
 * <video> load it with crossorigin). From any other site the browser hands
 * Web Audio silence, so the sound is left as it is.
 */
export function soundCopyable(url: string | null | undefined, kind: 'file' | 'hls' | 'external', origin: string, cors: boolean): boolean {
  if (!url || kind === 'external')
    return false
  if (kind === 'hls' || url.startsWith('blob:') || cors)
    return true
  try {
    return new URL(url, origin).origin === origin
  }
  catch {
    return false
  }
}
