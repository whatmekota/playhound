import type { VideoSamples } from '../src/lib/stillPicture'
import { describe, expect, it } from 'vitest'
import { looksStill } from '../src/lib/stillPicture'

/**
 * A video's frame sizes: a key frame every `gop` frames of `key()` bytes, the
 * frames between of `between()` bytes. The numbers follow real files.
 */
function video(seconds: number, fps: number, gop: number, key: (i: number) => number, between: (i: number) => number): VideoSamples {
  const n = Math.round(seconds * fps)
  const sizes: number[] = []
  const sync: number[] = []
  for (let i = 0; i < n; i++) {
    if (i % gop === 0) {
      sync.push(i + 1)
      sizes.push(key(i))
    }
    else {
      sizes.push(between(i))
    }
  }
  return { duration: seconds, sizes, sync }
}

describe('looksStill', () => {
  it('knows a picture held still (an audio track as an MP4)', () => {
    // 720p x264 of one picture: ~42 KB key frames, ~40 B between them.
    expect(looksStill(video(63, 25, 250, () => 42_634, i => 39 + (i % 7)))).toBe(true)
    // A real audio roleplay with a little grain: 80 KB keys, under 700 B between.
    expect(looksStill(video(858, 30, 90, i => 79_062 + (i % 1000), i => (i % 10 === 9 ? 1100 : 290)))).toBe(true)
  })

  it('knows a picture shown once for the whole length', () => {
    expect(looksStill({ duration: 600, sizes: [90_000], sync: [1] })).toBe(true)
    expect(looksStill(video(129, 1, 250, () => 59_136, () => 38))).toBe(true)
  })

  it('leaves a moving video alone, even a quiet one', () => {
    expect(looksStill(video(450, 60, 30, () => 96_568, i => (i % 3 ? 362 : 11_000)))).toBe(false)
    expect(looksStill(video(60, 25, 250, () => 3549, () => 1222))).toBe(false)
  })

  it('leaves a PMV of photos alone: each photo is a key frame of its own size', () => {
    // Tiny frames between the cuts, like a still, but the key frames differ.
    const sizes = [92_000, 125_000, 154_000, 61_000, 140_000]
    expect(looksStill(video(1225, 30, 160, i => sizes[(i / 160) % 5], i => (i % 9 === 0 ? 4685 : 19)))).toBe(false)
  })

  it('needs a track, not a title card', () => {
    expect(looksStill(video(20, 25, 250, () => 42_000, () => 40))).toBe(false)
  })

  it('says nothing about all-key-frame video', () => {
    expect(looksStill({ duration: 120, sizes: Array.from<number>({ length: 3000 }).fill(50_000), sync: null })).toBe(false)
  })
})
