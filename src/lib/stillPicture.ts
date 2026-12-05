import type { ByteSource } from './mp4Audio'
import { createFile, MP4BoxBuffer } from 'mp4box'
import { blobSource, readMoovBytes } from './mp4Audio'

/**
 * Whether a video's picture stands still: an audio script packaged as an
 * MP4, with one picture held for its whole length.
 *
 * Told from the file's index alone (the moov box: a few hundred KB even for
 * a long video), never by decoding frames, so it costs no decoder; on
 * Android a hidden decoder is what crashed the WebView. A still picture
 * leaves two marks there. An encoder that sees nothing change between key
 * frames writes frames of a few dozen bytes, nearly all of them, where a
 * moving picture's are kilobytes even at a low bitrate. And every key frame
 * is the same picture again, so they all come out the same size. A PMV made
 * of photos has the first mark but not the second (each photo is a key frame
 * of its own size, and the cuts between them are big frames), so it plays as
 * the video it is. Or the picture is only there once or twice in the whole
 * file (one frame shown for an hour), or under once a second.
 *
 * Measured on real files: stills (720p, 4K, HEVC, and a real audio roleplay
 * whose picture has a little grain) keep 90% of their in-between frames under
 * 1% of a key frame's size, and their key frames within 16% of each other.
 * Moving videos, photo PMVs included, have that 90% at 4% of a key frame
 * and up, or key frames 1.7 times apart.
 */

export interface VideoSamples {
  /** Seconds. */
  duration: number
  /** Bytes of each frame, in decode order. */
  sizes: ArrayLike<number>
  /** 1-based numbers of the key frames; null when every frame is one. */
  sync: ArrayLike<number> | null
}

/** Shorter than this, a still picture is a loop or a title card, not a track. */
export const STILL_MIN_SECONDS = 45
/**
 * 90% of the frames between key frames this small have nothing in them: this
 * share of a key frame, or this many bytes for a small picture.
 */
export const STILL_MAX_FRAME_SHARE = 0.02
export const STILL_MAX_FRAME_BYTES = 512
/** Key frames of one picture, encoded again and again, come out within this of each other. */
export const STILL_KEY_SPREAD = 1.35

/** The value `f` of the way up a sorted list. */
function at(sorted: number[], f: number) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * f))]
}

export function looksStill(v: VideoSamples): boolean {
  const n = v.sizes.length
  if (!(v.duration >= STILL_MIN_SECONDS) || n === 0)
    return false
  // One picture held: a frame or a few for the whole length, or under one a second.
  if (n <= 3 || n / v.duration < 1)
    return true
  // Every frame a key frame: their sizes say nothing about movement.
  if (!v.sync)
    return false
  const isKey = new Set(Array.from(v.sync))
  const between: number[] = []
  const keys: number[] = []
  for (let i = 0; i < n; i++)
    (isKey.has(i + 1) ? keys : between).push(v.sizes[i])
  if (between.length < n / 2)
    return false
  between.sort((a, b) => a - b)
  keys.sort((a, b) => a - b)
  if (at(between, 0.9) > Math.max(STILL_MAX_FRAME_BYTES, at(keys, 0.5) * STILL_MAX_FRAME_SHARE))
    return false
  return keys.length < 3 || at(keys, 0.9) <= at(keys, 0.1) * STILL_KEY_SPREAD
}

/** The busiest video track's frames, from a file's ftyp and moov boxes. */
export function parseVideoSamples(bytes: Uint8Array): VideoSamples | null {
  const file = createFile() as any
  const copy = bytes.slice()
  file.checkBuffer(MP4BoxBuffer.fromArrayBuffer(copy.buffer, 0))
  file.parse()
  const moov = file.moov
  if (!moov || moov.mvex)
    return null
  const count = (t: any) => t.mdia?.minf?.stbl?.stsz?.sample_count ?? 0
  const video = (moov.traks ?? [] as any[])
    .filter((t: any) => t.mdia?.hdlr?.handler === 'vide' && count(t) > 0)
    .sort((a: any, b: any) => count(b) - count(a))
  const trak = video[0]
  if (!trak)
    return null
  const stbl = trak.mdia.minf.stbl
  const stsz = stbl.stsz
  const n: number = stsz.sample_count
  const sizes: ArrayLike<number> = stsz.sample_size > 0 ? Array.from<number>({ length: n }).fill(stsz.sample_size) : stsz.sample_sizes
  const timescale: number = trak.mdia.mdhd?.timescale || 1
  let ticks: number = trak.mdia.mdhd?.duration ?? 0
  if (!ticks && stbl.stts) {
    const counts: number[] = stbl.stts.sample_counts ?? []
    const deltas: number[] = stbl.stts.sample_deltas ?? []
    ticks = counts.reduce((sum, c, i) => sum + c * (deltas[i] ?? 0), 0)
  }
  return { duration: ticks / timescale, sizes, sync: stbl.stss?.sample_numbers ?? null }
}

export async function readVideoSamples(src: ByteSource): Promise<VideoSamples | null> {
  const bytes = await readMoovBytes(src)
  if (!bytes)
    return null
  try {
    return parseVideoSamples(bytes)
  }
  catch {
    return null
  }
}

/** MP4, M4V and MOV: the files whose index this can read. */
export const STILL_CHECKABLE = /\.(?:mp4|m4v|mov)$/i

/** Whether a video file's picture stands still; false when it can't tell. */
export async function isStillVideo(file: Blob): Promise<boolean> {
  const v = await readVideoSamples(blobSource(file)).catch(() => null)
  return !!v && looksStill(v)
}
