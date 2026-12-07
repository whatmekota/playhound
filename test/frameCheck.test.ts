import { describe, expect, it } from 'vitest'
import { frameScore, frameStats, isDull, nextRetakeMoment, retryMoments } from '../src/lib/frameCheck'

const W = 320
const H = 180

/** RGBA pixels, each from `px(x, y)`. */
function frame(px: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [r, g, b] = px(x, y)
      const i = (y * W + x) * 4
      out[i] = r
      out[i + 1] = g
      out[i + 2] = b
      out[i + 3] = 255
    }
  }
  return out
}

/** A little sensor noise, the same every run. */
function noise(seed: number) {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) & 0x7FFFFFFF
    return (s % 7) - 3
  }
}

describe('frameStats / isDull', () => {
  it('calls a black frame dull, even with a little noise in it', () => {
    const n = noise(1)
    const black = frame(() => [4 + n(), 4 + n(), 6 + n()])
    expect(frameStats(black).mean).toBeLessThan(10)
    expect(isDull(frameStats(black))).toBe(true)
  })

  it('calls one flat colour dull, however bright', () => {
    expect(isDull(frameStats(frame(() => [200, 40, 120])))).toBe(true)
    expect(isDull(frameStats(frame(() => [128, 128, 128])))).toBe(true)
  })

  it('keeps a dark scene with something in it', () => {
    // A night shot: mostly deep blue, a lit figure in the middle.
    const night = frame((x, y) => (Math.abs(x - 160) < 40 && Math.abs(y - 90) < 60 ? [150, 120, 100] : [10, 14, 30]))
    const s = frameStats(night)
    expect(s.mean).toBeGreaterThan(18)
    expect(isDull(s)).toBe(false)
  })

  it('keeps a dark frame with plenty going on in it', () => {
    // City lights: black, with a bright window every so often.
    const lights = frame((x, y) => (x % 16 < 3 && y % 12 < 3 ? [255, 230, 160] : [2, 2, 6]))
    const s = frameStats(lights, 1)
    expect(s.mean).toBeLessThan(18)
    expect(isDull(s)).toBe(false)
  })

  it('keeps an ordinary picture', () => {
    const bars = frame(x => (x < 107 ? [230, 230, 30] : x < 214 ? [30, 200, 220] : [200, 30, 40]))
    expect(isDull(frameStats(bars))).toBe(false)
  })

  it('calls a frame black with only a faint logo in a corner dull', () => {
    const logo = frame((x, y) => (x > 290 && y > 160 ? [90, 90, 90] : [0, 0, 0]))
    expect(isDull(frameStats(logo))).toBe(true)
  })

  it('reads every step-th pixel, and an empty frame as black', () => {
    const half = frame(x => (x % 2 ? [255, 255, 255] : [0, 0, 0]))
    expect(frameStats(half, 1).mean).toBeCloseTo(127.5, 0)
    expect(frameStats(new Uint8ClampedArray(0))).toEqual({ mean: 0, spread: 0 })
  })

  it('scores a frame with more going on higher', () => {
    const flat = frameStats(frame(() => [20, 20, 20]))
    const busy = frameStats(frame(x => (x % 20 < 10 ? [20, 20, 20] : [120, 120, 120])))
    expect(frameScore(busy)).toBeGreaterThan(frameScore(flat))
  })
})

describe('retryMoments', () => {
  it('spreads the retries over the video, away from the first try', () => {
    const r = retryMoments(100, 12)
    expect(r).toEqual([30, 50, 70])
    expect(retryMoments(100, 50)).toEqual([30, 70, 20])
  })

  it('gives none for a video of unknown length, or when none are wanted', () => {
    expect(retryMoments(0, 0)).toEqual([])
    expect(retryMoments(Number.NaN, 0)).toEqual([])
    expect(retryMoments(100, 12, 0)).toEqual([])
  })
})

describe('nextRetakeMoment', () => {
  it('goes somewhere new each time and stays clear of the ends', () => {
    const d = 600
    let t: number | null = null
    const seen: number[] = []
    for (let i = 0; i < 8; i++) {
      t = nextRetakeMoment(d, t)
      expect(t).toBeGreaterThanOrEqual(d * 0.04)
      expect(t).toBeLessThanOrEqual(d * 0.96)
      // Never back within 3% of the video of a moment already shown.
      expect(seen.every(s => Math.abs(s - t!) > d * 0.03)).toBe(true)
      seen.push(t)
    }
  })

  it('moves well away from the current picture', () => {
    const d = 100
    for (const cur of [5, 12, 40, 77, 95]) {
      const next = nextRetakeMoment(d, cur)
      expect(Math.abs(next - cur)).toBeGreaterThan(d * 0.2)
    }
  })

  it('copes with no length', () => {
    expect(nextRetakeMoment(0, 3)).toBe(0)
  })
})
