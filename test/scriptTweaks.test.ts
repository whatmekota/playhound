import type { ScaleAction } from '../src/lib/scriptScale'
import { describe, expect, it } from 'vitest'
import { positionAt, segmentSpeed } from '../src/lib/scriptEdit'
import {
  applyTweaks,
  bakeOffset,
  DEFAULT_TWEAKS,
  describeTweaks,
  fillStill,
  humanise,
  isDefaultTweaks,
  normaliseTweaks,
  rebound,
  repeatStretch,
  restroke,
  shapeIsIdentity,
  smoothActions,
} from '../src/lib/scriptTweaks'
import { describeContext } from '../src/lib/sessionContext'

const tw = (p: Partial<typeof DEFAULT_TWEAKS>) => ({ ...DEFAULT_TWEAKS, ...p })
/** Full strokes every `ms`. */
const strokes = (n: number, ms: number): ScaleAction[] => Array.from({ length: n }, (_, i) => ({ at: i * ms, pos: i % 2 ? 1 : 0 }))

describe('normaliseTweaks', () => {
  it('fills defaults and clamps nonsense', () => {
    expect(normaliseTweaks(undefined)).toEqual(DEFAULT_TWEAKS)
    expect(normaliseTweaks({ min: 120, max: -5, invert: 'yes', speedCap: 10, smooth: 'heavy', offsetMs: 1e9 }))
      .toEqual({ ...DEFAULT_TWEAKS, speedCap: 50, offsetMs: 9999 })
    expect(normaliseTweaks({ min: 80, max: 20 })).toMatchObject({ min: 20, max: 80 })
  })

  it('loads a record saved before the newer tweaks as it was, and keeps the new ones sane', () => {
    expect(normaliseTweaks({ min: 10, max: 90, invert: true, speedCap: 0, smooth: 'light', strokes: 'double', offsetMs: 40 }))
      .toEqual({ ...DEFAULT_TWEAKS, min: 10, max: 90, invert: true, smooth: 'light', strokes: 'double', offsetMs: 40 })
    // Smoothing off takes its speed with it; a stretch too short, or the wrong way round.
    expect(normaliseTweaks({ smooth: 'off', smoothAbove: 300 }).smoothAbove).toBe(0)
    expect(normaliseTweaks({ smooth: 'light', smoothAbove: 5 }).smoothAbove).toBe(50)
    expect(normaliseTweaks({ repeatFromMs: 1000, repeatToMs: 1200 })).toMatchObject({ repeatFromMs: 0, repeatToMs: 0 })
    expect(normaliseTweaks({ repeatFromMs: 9000, repeatToMs: 4000 })).toMatchObject({ repeatFromMs: 4000, repeatToMs: 9000 })
    expect(normaliseTweaks({ humanise: 'heavy' }).humanise).toBe('off')
    // Playing its own script is playing nothing else.
    expect(normaliseTweaks({ plays: 'R1' }, 'R2').plays).toBe('R1')
    expect(normaliseTweaks({ plays: 'R1' }, 'R1').plays).toBe('')
    expect(normaliseTweaks({ plays: '../x' }).plays).toBe('')
  })

  it('tells shape tweaks from the offset', () => {
    expect(shapeIsIdentity(tw({ offsetMs: 100 }))).toBe(true)
    expect(isDefaultTweaks(tw({ offsetMs: 100 }))).toBe(false)
    expect(shapeIsIdentity(tw({ invert: true }))).toBe(false)
    expect(describeTweaks(tw({ min: 10, max: 90, invert: true, speedCap: 300, smooth: 'light', offsetMs: -50 })))
      .toEqual(['Range 10–90', 'Inverted', 'Max 300/s', 'Light smoothing', '-50 ms'])
  })
})

describe('applyTweaks', () => {
  it('is a copy when nothing is set', () => {
    const a = strokes(4, 500)
    const out = applyTweaks(a, DEFAULT_TWEAKS)
    expect(out).toEqual(a)
    expect(out[0]).not.toBe(a[0])
  })

  it('remaps the range and inverts', () => {
    const a = [{ at: 0, pos: 0 }, { at: 500, pos: 1 }, { at: 1000, pos: 0.5 }]
    expect(applyTweaks(a, tw({ min: 20, max: 80 })).map(x => x.pos)).toEqual([0.2, 0.8, 0.5])
    expect(applyTweaks(a, tw({ invert: true })).map(x => x.pos)).toEqual([1, 0, 0.5])
    // Inverting within a range keeps the range.
    const both = applyTweaks(a, tw({ min: 20, max: 80, invert: true })).map(x => x.pos)
    expect(both[0]).toBeCloseTo(0.8)
    expect(both[1]).toBeCloseTo(0.2)
  })

  it('caps speed by shortening travel, never moving points in time', () => {
    const a = strokes(20, 100) // 1000 units/s
    const out = applyTweaks(a, tw({ speedCap: 400 }))
    expect(out.map(x => x.at)).toEqual(a.map(x => x.at))
    for (let i = 1; i < out.length; i++)
      expect(segmentSpeed(out[i - 1], out[i])).toBeLessThanOrEqual(400 + 1e-6)
    // Slow strokes are left alone.
    const slow = strokes(6, 1000)
    expect(applyTweaks(slow, tw({ speedCap: 400 }))).toEqual(slow)
  })

  it('applies the cap after the range, so the cap holds on the output', () => {
    const a = strokes(10, 200) // 500 units/s at full range
    const out = applyTweaks(a, tw({ min: 0, max: 50, speedCap: 200 }))
    for (let i = 1; i < out.length; i++)
      expect(segmentSpeed(out[i - 1], out[i])).toBeLessThanOrEqual(200 + 1e-6)
  })

  it('smooths without moving points in time or adding any', () => {
    const jitter: ScaleAction[] = Array.from({ length: 60 }, (_, i) => ({ at: i * 33, pos: 0.5 + (i % 2 ? 0.05 : -0.05) }))
    const out = smoothActions(jitter, 50)
    expect(out).toHaveLength(jitter.length)
    expect(out.map(x => x.at)).toEqual(jitter.map(x => x.at))
    // The jitter is mostly gone in the middle.
    for (let i = 5; i < 55; i++)
      expect(Math.abs(out[i].pos - 0.5)).toBeLessThan(0.03)
    // Ends stay put.
    expect(out[0].pos).toBe(jitter[0].pos)
  })

  it('smoothing softens a hand-made stroke only a little, medium more than light', () => {
    const a = strokes(10, 500)
    const light = applyTweaks(a, tw({ smooth: 'light' }))
    const medium = applyTweaks(a, tw({ smooth: 'medium' }))
    const peak = 3 // a top
    expect(light[peak].pos).toBeLessThan(1)
    expect(light[peak].pos).toBeGreaterThan(0.85)
    expect(medium[peak].pos).toBeLessThan(light[peak].pos)
    // A hold stays a hold.
    const hold = [{ at: 0, pos: 0.3 }, { at: 400, pos: 0.3 }, { at: 800, pos: 0.3 }]
    expect(smoothActions(hold, 100).map(x => x.pos)).toEqual([0.3, 0.3, 0.3])
  })
})

describe('double and half strokes', () => {
  // Bottom, top, bottom, top, bottom: two strokes of 1 s.
  const two = [{ at: 0, pos: 0.1 }, { at: 500, pos: 0.9 }, { at: 1000, pos: 0.2 }, { at: 1500, pos: 0.8 }, { at: 2000, pos: 0.1 }]

  it('doubles: every turning point a bottom, a top halfway to the next', () => {
    const d = restroke(two, 'double')
    expect(d.map(a => a.at)).toEqual([0, 250, 500, 750, 1000, 1250, 1500, 1750, 2000])
    // The script's tops become bottoms (the lower of their neighbours), with the stroke's top between.
    expect(d.map(a => a.pos)).toEqual([0.1, 0.9, 0.1, 0.9, 0.2, 0.8, 0.1, 0.8, 0.1])
  })

  it('halves: one stroke where there were two, on the same bottoms, with the higher top', () => {
    const h = restroke(two, 'half')
    expect(h).toEqual([{ at: 0, pos: 0.1 }, { at: 1000, pos: 0.9 }, { at: 2000, pos: 0.1 }])
    // An odd stroke at the end is left as it is.
    const three = [...two, { at: 2500, pos: 0.7 }, { at: 3000, pos: 0 }]
    expect(restroke(three, 'half').map(a => a.at)).toEqual([0, 1000, 2000, 2500, 3000])
  })

  it('keeps a hold a hold, and is a tweak like the others', () => {
    const held = [{ at: 0, pos: 0 }, { at: 500, pos: 1 }, { at: 1500, pos: 1 }, { at: 2000, pos: 0 }]
    const d = restroke(held, 'double')
    expect(d.filter(a => a.at >= 500 && a.at <= 1500).map(a => a.pos)).toEqual([1, 1])
    expect(shapeIsIdentity(tw({ strokes: 'double' }))).toBe(false)
    expect(normaliseTweaks({ strokes: 'triple' }).strokes).toBe('as-is')
    expect(describeTweaks(tw({ strokes: 'half' }))).toContain('Half strokes')
    expect(applyTweaks(two, tw({ strokes: 'half', invert: true })).map(a => a.pos)).toEqual([0.9, 0.1, 0.9].map(v => expect.closeTo(v, 9)))
  })
})

describe('repeat a stretch', () => {
  // Strokes every 500 ms for 4 s, then a bad tail: a slow drift to the top.
  const early = [...strokes(9, 500), { at: 6000, pos: 1 }]

  it('repeats the stretch from its end to the end of the video, in place of the tail', () => {
    const out = repeatStretch(early, 1000, 2000, 7000)
    expect(out.slice(0, 4)).toEqual(early.slice(0, 4))
    // 2000 on: the stretch (0 at 1000, 1 at 1500) again and again.
    expect(out.filter(a => a.at >= 2000).map(a => a.pos)).toEqual(Array.from({ length: 11 }, (_, i) => i % 2 ? 1 : 0))
    expect(out.at(-1)).toEqual({ at: 7000, pos: 0 })
    const times = out.map(a => a.at)
    expect(times).toEqual([...times].sort((x, y) => x - y))
    // The video's end mid-stroke: where the curve is then.
    expect(repeatStretch(early, 1000, 2000, 6250).at(-1)).toEqual({ at: 6250, pos: 0.5 })
  })

  it('snaps the ends to the strokes so the seam is a stroke like the others', () => {
    // Asked a little off the beat; it starts on a bottom and ends on a bottom.
    expect(repeatStretch(early, 1080, 1940, 7000)).toEqual(repeatStretch(early, 1000, 2000, 7000))
  })

  it('without the video\'s length, fills up to the script\'s end; a stretch with nothing in it does nothing', () => {
    const out = applyTweaks(early, tw({ repeatFromMs: 1000, repeatToMs: 2000 }))
    expect(out.at(-1)!.at).toBe(6000)
    expect(out.filter(a => a.at > 4000).every(a => a.pos === 0 || a.pos === 1)).toBe(true)
    expect(applyTweaks(early, tw({ repeatFromMs: 8000, repeatToMs: 9000 }), { videoMs: 20000 })).toEqual(early)
    // With the length known it fills up to it, the stretch read in video time.
    expect(applyTweaks(early, tw({ repeatFromMs: 1000, repeatToMs: 2000 }), { videoMs: 10000 }).at(-1)!.at).toBe(10000)
  })

  it('is a tweak like the others, applied before the stroke count', () => {
    const t = tw({ repeatFromMs: 1000, repeatToMs: 2000 })
    expect(shapeIsIdentity(t)).toBe(false)
    expect(describeTweaks(t)).toEqual(['Repeats 0:01–0:02'])
    const doubled = applyTweaks(early, { ...t, strokes: 'double' }, { videoMs: 4000 })
    // Four repeated strokes doubled: a turn every 250 ms after 2 s.
    expect(doubled.filter(a => a.at >= 2000).map(a => a.at)).toEqual([2000, 2250, 2500, 2750, 3000, 3250, 3500, 3750, 4000])
  })
})

describe('humanise', () => {
  const a = strokes(40, 400)

  it('varies each turn a little, the same way every time for the same seed', () => {
    const one = humanise(a, 'medium', 'clip.mp4:L0')
    expect(humanise(a, 'medium', 'clip.mp4:L0')).toEqual(one)
    expect(humanise(a, 'medium', 'clip.mp4:R1')).not.toEqual(one)
    expect(one.filter((p, i) => p.at !== a[i].at).length).toBeGreaterThan(20)
    for (let i = 0; i < a.length; i++) {
      expect(Math.abs(one[i].at - a[i].at)).toBeLessThanOrEqual(35)
      expect(Math.abs(one[i].pos - a[i].pos)).toBeLessThanOrEqual(0.08 + 1e-9)
      expect(one[i].pos).toBeGreaterThanOrEqual(0)
      expect(one[i].pos).toBeLessThanOrEqual(1)
    }
    // Light varies less than medium; the ends stay put.
    const light = humanise(a, 'light', 'clip.mp4:L0')
    expect(Math.max(...light.map((p, i) => Math.abs(p.at - a[i].at)))).toBeLessThanOrEqual(15)
    expect([one[0], one.at(-1)]).toEqual([a[0], a.at(-1)])
  })

  it('never reorders points, keeps holds, and leaves a dense script\'s timing nearly alone', () => {
    const tight = [{ at: 0, pos: 0 }, { at: 20, pos: 1 }, { at: 40, pos: 1 }, { at: 60, pos: 0 }, { at: 400, pos: 1 }, { at: 405, pos: 0 }, { at: 800, pos: 1 }]
    for (const seed of ['a', 'b', 'c', 'd', 'e']) {
      const out = humanise(tight, 'medium', seed)
      for (let i = 1; i < out.length; i++)
        expect(out[i].at).toBeGreaterThan(out[i - 1].at)
      // The hold at 20–40 stays level.
      expect(out[1].pos).toBe(out[2].pos)
    }
    // Points between two turns follow them, in order.
    const ramp = [{ at: 0, pos: 0 }, { at: 100, pos: 0.25 }, { at: 200, pos: 0.5 }, { at: 400, pos: 1 }, { at: 800, pos: 0 }, { at: 1200, pos: 1 }]
    const out = humanise(ramp, 'medium', 'x')
    expect(out[1].pos).toBeLessThan(out[2].pos)
    expect(out[2].pos).toBeLessThan(out[3].pos)
    expect(out.slice(1, 3).map(p => p.at)).toEqual([100, 200])
  })

  it('is a tweak like the others, seeded by the context', () => {
    const t = tw({ humanise: 'light' })
    expect(shapeIsIdentity(t)).toBe(false)
    expect(describeTweaks(t)).toEqual(['Light humanise'])
    expect(applyTweaks(a, t, { seed: 's' })).toEqual(humanise(a, 'light', 's'))
  })
})

describe('smoothing only above a speed', () => {
  // A slow stroke (100 units/s), then jitter around the middle (about 300 units/s).
  const slow = [{ at: 0, pos: 0 }, { at: 1000, pos: 1 }, { at: 2000, pos: 0.5 }]
  const jitter = Array.from({ length: 30 }, (_, i) => ({ at: 2033 + i * 33, pos: 0.5 + (i % 2 ? 0.05 : -0.05) }))
  const a = [...slow, ...jitter, { at: 4000, pos: 0.5 }, { at: 5000, pos: 0 }]

  it('smooths the fast parts and leaves the slow ones exactly as written', () => {
    const out = applyTweaks(a, tw({ smooth: 'medium', smoothAbove: 200 }))
    expect(out.slice(0, 2)).toEqual(slow.slice(0, 2))
    expect(out.at(-1)).toEqual(a.at(-1))
    for (let i = 6; i < 28; i++)
      expect(Math.abs(out[i].pos - 0.5)).toBeLessThan(0.03)
    // Everywhere, the slow stroke's top is softened too.
    expect(applyTweaks(a, tw({ smooth: 'medium' }))[1].pos).toBeLessThan(1)
    expect(describeTweaks(tw({ smooth: 'medium', smoothAbove: 200 }))).toEqual(['Medium smoothing over 200/s'])
  })
})

describe('bakeOffset', () => {
  it('moves points earlier for a positive offset, keeping the start', () => {
    const a = [{ at: 0, pos: 0 }, { at: 1000, pos: 1 }, { at: 2000, pos: 0 }]
    const out = bakeOffset(a, 500)
    expect(out[0]).toEqual({ at: 0, pos: 0.5 })
    expect(out.slice(1)).toEqual([{ at: 500, pos: 1 }, { at: 1500, pos: 0 }])
    expect(bakeOffset(a, -250).map(x => x.at)).toEqual([250, 1250, 2250])
    expect(bakeOffset(a, 5000)).toEqual([])
    expect(bakeOffset(a, 0)).toEqual(a)
  })
})

// ─── Filler and Rebound ───────────────────────────────────────────────────────

/** Units per second at the speed ceiling: a full stroke, down and up, at `maxSpm`. */
const ceilingSpeed = (maxSpm: number) => 2 * maxSpm / 60000 * 100 * 1000
/** The fastest line between two times (ends included), units per second. */
function fastest(a: readonly ScaleAction[], from = -Infinity, to = Infinity): number {
  let top = 0
  for (let i = 1; i < a.length; i++) {
    if (a[i - 1].at >= from && a[i].at <= to)
      top = Math.max(top, segmentSpeed(a[i - 1], a[i]))
  }
  return top
}
function expectOrdered(a: readonly ScaleAction[]) {
  expect(a.findIndex((p, i) => i > 0 && !(p.at > a[i - 1].at))).toBe(-1)
  expect(a.findIndex(p => !(p.pos >= 0 && p.pos <= 1))).toBe(-1)
}
/** The lines of `on` that `off` does not have: what a modifier added or changed. */
function newLines(off: readonly ScaleAction[], on: readonly ScaleAction[]): [ScaleAction, ScaleAction][] {
  const had = new Set(off.slice(1).map((p, i) => `${off[i].at}:${off[i].pos}>${p.at}:${p.pos}`))
  const out: [ScaleAction, ScaleAction][] = []
  for (let i = 1; i < on.length; i++) {
    if (!had.has(`${on[i - 1].at}:${on[i - 1].pos}>${on[i].at}:${on[i].pos}`))
      out.push([on[i - 1], on[i]])
  }
  return out
}

describe('filler and rebound as settings', () => {
  it('a record saved before them loads with both off, as nothing set', () => {
    const old = normaliseTweaks({ min: 0, max: 100, invert: false, speedCap: 0, smooth: 'off', smoothAbove: 0, strokes: 'as-is', humanise: 'off', repeatFromMs: 0, repeatToMs: 0, plays: '', offsetMs: 0 })
    expect(old.filler).toBe(false)
    expect(old.rebound).toBe(false)
    expect(isDefaultTweaks(old)).toBe(true)
    expect(old).toEqual(DEFAULT_TWEAKS)
    // Only `true` switches one on.
    expect(normaliseTweaks({ filler: 'yes', rebound: 1 })).toEqual(DEFAULT_TWEAKS)
  })

  it('clamps nonsense, and an off switch takes its numbers back to the defaults', () => {
    expect(normaliseTweaks({ filler: true, fillBelow: 999, fillAfterMs: 1, fillSpm: 1000, fillDepth: -5, fillLongestSec: 3, rebound: true, reboundMin: 0, reboundHeight: 99, reboundMs: 5 }))
      .toEqual({ ...DEFAULT_TWEAKS, filler: true, fillBelow: 200, fillAfterMs: 500, fillSpm: 120, fillDepth: 5, fillLongestSec: 10, rebound: true, reboundMin: 30, reboundHeight: 50, reboundMs: 80 })
    expect(normaliseTweaks({ filler: true, fillBelow: -20, fillSpm: 'fast', fillLongestSec: 0, rebound: true, reboundMs: Number.NaN, reboundMin: 1e9 }))
      .toEqual({ ...DEFAULT_TWEAKS, filler: true, fillLongestSec: 0, rebound: true, reboundMin: 100 })
    expect(normaliseTweaks({ filler: true, fillLongestSec: -4 }).fillLongestSec).toBe(0)
    expect(normaliseTweaks({ filler: true, fillSpm: 62.4 }).fillSpm).toBe(62)
    expect(normaliseTweaks({ filler: false, fillBelow: 80, fillAfterMs: 900, fillSpm: 100, fillDepth: 90, fillLongestSec: 0, rebound: false, reboundMin: 90, reboundHeight: 45, reboundMs: 500 }))
      .toEqual(DEFAULT_TWEAKS)
  })

  it('either one is a change of shape, with a short word for it', () => {
    expect(shapeIsIdentity(tw({ filler: true }))).toBe(false)
    expect(shapeIsIdentity(tw({ rebound: true }))).toBe(false)
    expect(isDefaultTweaks(tw({ rebound: true }))).toBe(false)
    expect(describeTweaks(tw({ filler: true }))).toEqual(['Filler'])
    expect(describeTweaks(tw({ filler: true, fillBelow: 40 }))).toEqual(['Filler under 40/s'])
    expect(describeTweaks(tw({ rebound: true }))).toEqual(['Rebound'])
    expect(describeTweaks(tw({ strokes: 'double', rebound: true, filler: true, smooth: 'light' }))).toEqual(['Double strokes', 'Rebound', 'Filler', 'Light smoothing'])
  })

  it('both come through as modifiers in the session history', () => {
    const c = describeContext({
      plugin: null,
      programme: null,
      clips: null,
      slideshow: false,
      wall: false,
      motion: null,
      playing: 'video',
      binaural: false,
      hypno: false,
      kerfus: { floating: false, window: false, cyd: false },
      tweaks: [{ axis: null, labels: describeTweaks(tw({ filler: true, rebound: true, offsetMs: 50 })) }],
      filters: [],
      heart: { connected: false, steer: 'off', guard: false },
      vibe: null,
    })
    expect(c.mod).toEqual(['Rebound', 'Filler'])
  })
})

describe('filler', () => {
  const fill = { below: 0, afterMs: 2000, spm: 40, depth: 30, longestMs: 120000, down: -1 as const }
  // Strokes, a 6 s hold at 0.2, strokes.
  const held: ScaleAction[] = [...strokes(5, 500), { at: 2300, pos: 0.2 }, { at: 8300, pos: 0.2 }, { at: 8600, pos: 1 }, { at: 9100, pos: 0 }, { at: 9600, pos: 1 }]
  const inHold = (a: readonly ScaleAction[]) => a.filter(p => p.at >= 2300 && p.at <= 8300)

  it('fills a hold with whole strokes at the asked pace, joining the script at both ends', () => {
    const out = fillStill(held, fill)
    // 40 a minute over 6 s: four strokes, a turn every 750 ms, the first and last half as deep.
    expect(inHold(out).map(p => p.at)).toEqual([2300, 3050, 3800, 4550, 5300, 6050, 6800, 7550, 8300])
    expect(inHold(out).map(p => p.pos)).toEqual([0.2, 0.35, 0.2, 0.5, 0.2, 0.5, 0.2, 0.35, 0.2].map(v => expect.closeTo(v, 9)))
    // The ends are the hold's own start and end, exactly.
    expect(inHold(out)[0]).toEqual({ at: 2300, pos: 0.2 })
    expect(inHold(out).at(-1)).toEqual({ at: 8300, pos: 0.2 })
    // Nothing outside the hold changes.
    expect(out.filter(p => p.at <= 2300)).toEqual(held.filter(p => p.at <= 2300))
    expect(out.filter(p => p.at >= 8300)).toEqual(held.filter(p => p.at >= 8300))
    expectOrdered(out)
  })

  it('leaves a hold that is too short, or longer than the longest gap, alone', () => {
    expect(fillStill(held, { ...fill, afterMs: 7000 })).toEqual(held)
    expect(fillStill(held, { ...fill, longestMs: 5000 })).toEqual(held)
    // Any length: filled.
    expect(fillStill(held, { ...fill, longestMs: 0 }).length).toBeGreaterThan(held.length)
    expect(fillStill(held, { ...fill, longestMs: 6000 }).length).toBeGreaterThan(held.length)
    // An intro of ten minutes stays still at the default, and fills with "any length".
    const talk: ScaleAction[] = [{ at: 0, pos: 0.5 }, { at: 600000, pos: 0.5 }, { at: 600400, pos: 1 }]
    expect(fillStill(talk, fill)).toEqual(talk)
    expect(fillStill(talk, { ...fill, longestMs: 0 }).length).toBeGreaterThan(100)
  })

  it('never adds anything before the first point or after the last', () => {
    const late: ScaleAction[] = held.map(p => ({ at: p.at + 60000, pos: p.pos }))
    const out = fillStill(late, { ...fill, longestMs: 0 })
    expect(out[0]).toEqual(late[0])
    expect(out.at(-1)).toEqual(late.at(-1))
    expect(out.every(p => p.at >= late[0].at && p.at <= late.at(-1)!.at)).toBe(true)
    // Through the tweaks too, whatever the video's length.
    const played = applyTweaks(late, tw({ filler: true, fillLongestSec: 0 }), { videoMs: 600000 })
    expect(played[0]).toEqual(late[0])
    expect(played.at(-1)).toEqual(late.at(-1))
    expect(fillStill([], fill)).toEqual([])
    expect(fillStill([{ at: 0, pos: 0.3 }], fill)).toEqual([{ at: 0, pos: 0.3 }])
  })

  it('fills only where the script is still, unless a speed is given; then the fill rides on the script\'s own line', () => {
    // A slow ramp, 5 units a second for 6 s.
    const ramp: ScaleAction[] = [{ at: 0, pos: 0 }, { at: 500, pos: 1 }, { at: 1000, pos: 0.2 }, { at: 7000, pos: 0.5 }, { at: 7500, pos: 1 }, { at: 8000, pos: 0 }]
    expect(fillStill(ramp, fill)).toEqual(ramp)
    const out = fillStill(ramp, { ...fill, below: 40 })
    const run = out.filter(p => p.at >= 1000 && p.at <= 7000)
    expect(run.length).toBe(9)
    run.forEach((p, k) => {
      if (k % 2 === 0)
        expect(p.pos).toBeCloseTo(positionAt(ramp, p.at), 9)
      else
        expect(p.pos).toBeGreaterThan(positionAt(ramp, p.at) + 0.1)
    })
    expect(run[0]).toEqual(ramp[2])
    expect(run.at(-1)).toEqual(ramp[3])
    // A hold that drifts a unit is still a hold.
    const drift: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 300, pos: 0.2 }, { at: 6300, pos: 0.21 }, { at: 6600, pos: 1 }]
    expect(fillStill(drift, fill).length).toBeGreaterThan(drift.length)
  })

  it('goes away from the bottom where there is room and the other way where there is not', () => {
    const at = (pos: number): ScaleAction[] => [{ at: 0, pos: 0.5 }, { at: 300, pos }, { at: 6300, pos }, { at: 6600, pos: 0.5 }]
    const turns = (a: ScaleAction[]) => a.filter(p => p.at > 300 && p.at < 6300).filter((_, i) => i % 2 === 0).map(p => p.pos)
    const top = fillStill(at(1), fill)
    expect(turns(top).every(p => p < 1)).toBe(true)
    const bottom = fillStill(at(0), fill)
    expect(turns(bottom).every(p => p > 0)).toBe(true)
    // Near the top with a deep fill: down, where the room is.
    expect(turns(fillStill(at(0.9), { ...fill, depth: 60 })).every(p => p < 0.9)).toBe(true)
    for (const pos of [0, 0.03, 0.5, 0.97, 1]) {
      for (const depth of [5, 30, 100])
        expectOrdered(fillStill(at(pos), { ...fill, depth }))
    }
  })

  it('on an inverted axis the fill goes the other way in the script, the same way on the device', () => {
    const mid: ScaleAction[] = [{ at: 0, pos: 0 }, { at: 300, pos: 0.5 }, { at: 6300, pos: 0.5 }, { at: 6600, pos: 1 }]
    const usual = fillStill(mid, fill)
    const turned = fillStill(mid, { ...fill, down: 1 })
    expect(usual[2].pos).toBeCloseTo(0.65)
    expect(turned[2].pos).toBeCloseTo(0.35)
    // Invert comes after: what the device gets rises off the hold either way.
    const device = applyTweaks(mid, tw({ filler: true, invert: true }))
    expect(device.map(p => p.pos)).toEqual(turned.map(p => expect.closeTo(1 - p.pos, 9)))
    expect(device[2].pos).toBeCloseTo(0.65)
  })

  it('never goes faster than the speed ceiling, in pace or in any line it adds', () => {
    // Asked for 100 a minute, full depth, under a ceiling of 30.
    const out = fillStill(held, { ...fill, spm: 100, depth: 100, maxSpm: 30 })
    // 30 a minute over 6 s: three strokes, not ten.
    expect(inHold(out).length).toBe(7)
    expect(fastest(out, 2300, 8300)).toBeLessThanOrEqual(ceilingSpeed(30) + 1e-6)
    // Full depth from 0.2 is the 0.8 to the top, a second each way: most of what the ceiling allows.
    expect(inHold(out).map(p => p.pos)).toEqual([0.2, 0.7, 0.2, 1, 0.2, 0.7, 0.2].map(v => expect.closeTo(v, 9)))
    // Through the tweaks, with the ceiling from the context.
    const played = applyTweaks(held, tw({ filler: true, fillSpm: 100, fillDepth: 100 }), { maxSpm: 30 })
    expect(played).toEqual(out)
    // Without a ceiling it goes as asked.
    expect(fastest(fillStill(held, { ...fill, spm: 100, depth: 100 }), 2300, 8300)).toBeGreaterThan(ceilingSpeed(30) * 2)
    // A drift under the fill counts toward the ceiling.
    const ramp: ScaleAction[] = [{ at: 0, pos: 0 }, { at: 500, pos: 1 }, { at: 1000, pos: 0.2 }, { at: 7000, pos: 0.5 }, { at: 7500, pos: 1 }]
    for (const maxSpm of [20, 30, 60, 150]) {
      const r = fillStill(ramp, { ...fill, below: 40, spm: 120, depth: 100, maxSpm })
      expect(fastest(r, 1000, 7000)).toBeLessThanOrEqual(ceilingSpeed(maxSpm) + 1e-6)
    }
    // A ceiling that leaves nothing worth sending leaves the run as written.
    const steep: ScaleAction[] = [{ at: 0, pos: 0 }, { at: 3000, pos: 1 }, { at: 3100, pos: 0 }]
    expect(fillStill(steep, { ...fill, below: 40, maxSpm: 10 })).toEqual(steep)
  })

  it('the per-video speed limit still holds on a filled script', () => {
    const out = applyTweaks(held, tw({ filler: true, fillSpm: 120, fillDepth: 100, speedCap: 50 }), { maxSpm: 150 })
    expect(out.length).toBeGreaterThan(held.length)
    expect(fastest(out)).toBeLessThanOrEqual(50 + 1e-6)
  })

  it('stays in order and small on a two-hour script full of pauses', () => {
    const long: ScaleAction[] = []
    for (let t = 0; t < 2 * 3600 * 1000; t += 90000) {
      for (let i = 0; i < 60; i++)
        long.push({ at: t + i * 500, pos: i % 2 ? 0.9 : 0.1 })
      // …then a minute's pause on the last point.
    }
    const out = fillStill(long, { ...fill, spm: 120, afterMs: 500, longestMs: 0 })
    expectOrdered(out)
    expect(out.length).toBeGreaterThan(long.length)
    // No more than a turn every 250 ms through the pauses.
    expect(out.length).toBeLessThanOrEqual(long.length + 2 * 3600 * 1000 / 250)
    expect(Math.min(...out.slice(1).map((p, i) => p.at - out[i].at))).toBeGreaterThanOrEqual(250)
  })
})

describe('rebound', () => {
  const bounce = { minTravel: 60, height: 20, ms: 200, down: -1 as const }
  // A full downstroke onto a two-second hold, then up and down again.
  const drop: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 300, pos: 0.1 }, { at: 2300, pos: 0.1 }, { at: 2600, pos: 1 }, { at: 2900, pos: 0 }]

  it('adds a bounce at the bottom of a long downstroke, back on the bottom, moving nothing', () => {
    const out = rebound(drop, bounce)
    // 20% of a travel of 0.9, over 200 ms.
    expect(out).toEqual([
      { at: 0, pos: 1 },
      { at: 300, pos: 0.1 },
      { at: 400, pos: expect.closeTo(0.28, 9) },
      { at: 500, pos: 0.1 },
      { at: 2300, pos: 0.1 },
      { at: 2600, pos: 1 },
      { at: 2900, pos: 0 },
    ])
    // Every point of the script is still there, at its own time.
    for (const p of drop)
      expect(out).toContainEqual(p)
    expect(out[0]).not.toBe(drop[0])
  })

  it('a short downstroke gets none, an upstroke never does; inverted, it is the script\'s upstrokes', () => {
    const short: ScaleAction[] = [{ at: 0, pos: 0.6 }, { at: 300, pos: 0.1 }, { at: 2300, pos: 0.1 }, { at: 2600, pos: 1 }]
    expect(rebound(short, bounce)).toEqual(short)
    expect(rebound(short, { ...bounce, minTravel: 50 }).length).toBe(short.length + 2)
    const rise: ScaleAction[] = [{ at: 0, pos: 0 }, { at: 300, pos: 1 }, { at: 2300, pos: 1 }, { at: 2600, pos: 0.5 }]
    expect(rebound(rise, bounce)).toEqual(rise)
    const turned = rebound(rise, { ...bounce, down: 1 })
    expect(turned.slice(1, 4)).toEqual([{ at: 300, pos: 1 }, { at: 400, pos: expect.closeTo(0.8, 9) }, { at: 500, pos: 1 }])
    expect(rebound(drop, { ...bounce, down: 1 })).toEqual(drop)
    // Through the tweaks, invert tells it which way is down; the device gets the bounce the right way up.
    expect(applyTweaks(rise, tw({ rebound: true, invert: true })).slice(1, 4).map(p => p.pos)).toEqual([0, 0.2, 0].map(v => expect.closeTo(v, 9)))
  })

  it('before an upstroke it needs room, and the upstroke still ends where and when it did', () => {
    const roomy: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 300, pos: 0 }, { at: 1300, pos: 1 }, { at: 1600, pos: 0.5 }]
    expect(rebound(roomy, bounce)).toEqual([
      { at: 0, pos: 1 },
      { at: 300, pos: 0 },
      { at: 400, pos: expect.closeTo(0.2, 9) },
      { at: 500, pos: 0 },
      { at: 1300, pos: 1 },
      { at: 1600, pos: 0.5 },
    ])
    // Twice its own length exactly is room enough; a millisecond less is not.
    const just: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 300, pos: 0 }, { at: 700, pos: 1 }, { at: 1000, pos: 0.5 }]
    expect(rebound(just, bounce).length).toBe(just.length + 2)
    const tight: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 300, pos: 0 }, { at: 699, pos: 1 }, { at: 1000, pos: 0.5 }]
    expect(rebound(tight, bounce)).toEqual(tight)
    // A hold needs only the bounce's own length.
    const briefHold: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 300, pos: 0 }, { at: 500, pos: 0 }, { at: 800, pos: 1 }]
    expect(rebound(briefHold, bounce)).toEqual([{ at: 0, pos: 1 }, { at: 300, pos: 0 }, { at: 400, pos: expect.closeTo(0.2, 9) }, { at: 500, pos: 0 }, { at: 800, pos: 1 }])
    expect(rebound([{ at: 0, pos: 1 }, { at: 300, pos: 0 }, { at: 499, pos: 0 }, { at: 800, pos: 1 }], bounce).length).toBe(4)
  })

  it('no bounce where the upstroke, starting later, would pass the ceiling', () => {
    // The whole way up in 400 ms; after a 200 ms bounce, in 200: 0.005 a ms.
    const just: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 300, pos: 0 }, { at: 700, pos: 1 }, { at: 1000, pos: 0.5 }]
    expect(rebound(just, { ...bounce, maxPerMs: 0.004 })).toEqual(just)
    const ok = rebound(just, { ...bounce, maxPerMs: 0.006 })
    expect(ok.length).toBe(just.length + 2)
    expect(fastest(ok, 300, 700)).toBeLessThanOrEqual(600 + 1e-6)
    // A curved upstroke: it is the line into its first point after the bounce that counts.
    const curved: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 300, pos: 0 }, { at: 520, pos: 0.6 }, { at: 1300, pos: 1 }, { at: 1600, pos: 0.5 }]
    expect(rebound(curved, { ...bounce, maxPerMs: 0.006 })).toEqual(curved)
    // The script's own points under a bounce give way to it.
    const under: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 300, pos: 0 }, { at: 450, pos: 0.01 }, { at: 1300, pos: 1 }, { at: 1600, pos: 0.5 }]
    expect(rebound(under, bounce).map(p => p.at)).toEqual([0, 300, 400, 500, 1300, 1600])
  })

  it('the last downstroke of a script gets none, and the height is held to the ceiling', () => {
    expect(rebound([{ at: 0, pos: 1 }, { at: 300, pos: 0 }], bounce)).toEqual([{ at: 0, pos: 1 }, { at: 300, pos: 0 }])
    const ends: ScaleAction[] = [{ at: 0, pos: 0 }, { at: 300, pos: 1 }, { at: 600, pos: 0 }]
    expect(rebound(ends, bounce)).toEqual(ends)
    // 0.001 a ms for the 100 ms up: 0.1, where 20% of the travel would be 0.18.
    const low = rebound(drop, { ...bounce, maxPerMs: 0.001 })
    expect(low[2]).toEqual({ at: 400, pos: expect.closeTo(0.2, 9) })
    // The same through the tweaks: a ceiling of 30 a minute is 0.001 a ms.
    const played = applyTweaks(drop, tw({ rebound: true }), { maxSpm: 30 })
    expect(played).toEqual(low)
    expect(fastest(played, 300, 500)).toBeLessThanOrEqual(ceilingSpeed(30) + 1e-6)
    // A ceiling so low that nothing worth sending is left: no bounce.
    expect(rebound(drop, { ...bounce, maxPerMs: 0.0001 })).toEqual(drop)
    // Odd settings do nothing rather than something odd.
    expect(rebound(drop, { ...bounce, ms: 0 })).toEqual(drop)
    expect(rebound([], bounce)).toEqual([])
  })
})

describe('filler and rebound among the other tweaks', () => {
  it('rebound follows the stroke count: the bounce is under the doubled strokes\' bottoms', () => {
    const a: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 1000, pos: 0 }, { at: 3000, pos: 0 }, { at: 4000, pos: 1 }]
    // As written the bottom is at 1 s.
    expect(applyTweaks(a, tw({ rebound: true })).map(p => p.at)).toEqual([0, 1000, 1100, 1200, 3000, 4000])
    // Doubled, the first stroke lands at half a second, and the bounce with it.
    const doubled = applyTweaks(a, tw({ strokes: 'double', rebound: true }))
    expect(doubled.slice(0, 4)).toEqual([{ at: 0, pos: 1 }, { at: 500, pos: 0 }, { at: 600, pos: expect.closeTo(0.2, 9) }, { at: 700, pos: 0 }])
    expect(doubled.some(p => p.at === 1100)).toBe(false)
  })

  it('rebound comes before filler: the bounce goes in, and the fill of the pause starts after it', () => {
    const a: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 300, pos: 0.1 }, { at: 6300, pos: 0.1 }, { at: 6600, pos: 1 }, { at: 6900, pos: 0 }]
    const out = applyTweaks(a, tw({ rebound: true, filler: true }))
    expect(out.slice(0, 4)).toEqual([{ at: 0, pos: 1 }, { at: 300, pos: 0.1 }, { at: 400, pos: expect.closeTo(0.28, 9) }, { at: 500, pos: 0.1 }])
    // 5.8 s left of the pause: four strokes from the end of the bounce to the end of the hold.
    const fill = out.filter(p => p.at >= 500 && p.at <= 6300)
    expect(fill.map(p => p.at)).toEqual([500, 1225, 1950, 2675, 3400, 4125, 4850, 5575, 6300])
    expect(fill.filter((_, k) => k % 2 === 0).every(p => p.pos === 0.1)).toBe(true)
    expect(out.slice(-2)).toEqual(a.slice(-2))
    expectOrdered(out)
  })

  it('leaves the script it was given alone', () => {
    const a: ScaleAction[] = [{ at: 0, pos: 1 }, { at: 300, pos: 0.1 }, { at: 6300, pos: 0.1 }, { at: 6600, pos: 1 }, { at: 6900, pos: 0 }]
    const before = structuredClone(a)
    const frozen = a.map(p => Object.freeze(p))
    applyTweaks(frozen, tw({ rebound: true, filler: true, smooth: 'medium', humanise: 'medium', invert: true, min: 10, max: 90, speedCap: 300 }), { seed: 's', maxSpm: 60 })
    rebound(frozen, { minTravel: 60, height: 20, ms: 200, down: -1 })
    fillStill(frozen, { below: 0, afterMs: 2000, spm: 40, depth: 30, longestMs: 0, down: -1 })
    expect(a).toEqual(before)
  })

  it('smoothing and humanising leave what was added as it was made, so the ceiling still holds', () => {
    const a: ScaleAction[] = [...strokes(9, 400), { at: 3500, pos: 0.1 }, { at: 11500, pos: 0.1 }, ...strokes(9, 400).map(p => ({ at: p.at + 11800, pos: 1 - p.pos }))]
    const plain = applyTweaks(a, tw({ rebound: true, filler: true, fillSpm: 120, fillDepth: 100 }), { maxSpm: 40 })
    for (const seed of ['a', 'b', 'c']) {
      const out = applyTweaks(a, tw({ rebound: true, filler: true, fillSpm: 120, fillDepth: 100, smooth: 'medium', humanise: 'medium' }), { maxSpm: 40, seed })
      expect(out.length).toBe(plain.length)
      // The bounce and the fill, from the bottom at 3.5 s to the end of the hold: exactly as without them.
      expect(out.filter(p => p.at >= 3500 && p.at <= 11500)).toEqual(plain.filter(p => p.at >= 3500 && p.at <= 11500))
      expect(fastest(out, 3500, 11500)).toBeLessThanOrEqual(ceilingSpeed(40) + 1e-6)
      // The strokes around them are still varied.
      expect(out).not.toEqual(plain)
      expectOrdered(out)
    }
  })
})

describe('what Filler and Rebound may tell a device', () => {
  /** The same numbers every run. */
  function rng(seed: number) {
    let s = seed >>> 0
    return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x100000000
  }
  const clampPos = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 100) / 100
  /** A script of strokes, holds, slow drifts and pauses of every length, from a seed. */
  function someScript(seed: number): ScaleAction[] {
    const r = rng(seed)
    const out: ScaleAction[] = [{ at: Math.round(r() * 5000), pos: Math.round(r() * 100) / 100 }]
    while (out.length < 120) {
      const last = out[out.length - 1]
      const kind = r()
      const gap = kind < 0.55 ? 80 + r() * 900 : kind < 0.8 ? 1000 + r() * 9000 : 200 + r() * 40000
      const pos = kind < 0.55 ? Math.round(r() * 100) / 100 : kind < 0.8 ? last.pos : clampPos(last.pos + (r() - 0.5) * 0.3)
      out.push({ at: last.at + Math.round(gap), pos })
    }
    return out
  }
  const pick = <T>(r: () => number, list: readonly T[]): T => list[Math.floor(r() * list.length)]

  it('nothing they add is faster than the speed ceiling, whatever is set', () => {
    let added = 0
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed * 7919)
      const a = someScript(seed)
      const maxSpm = pick(r, [20, 30, 60, 100, 150, 300])
      const shape = { invert: r() < 0.3, min: pick(r, [0, 0, 20]), max: pick(r, [100, 100, 70]), strokes: pick(r, ['as-is', 'as-is', 'double', 'half'] as const) }
      const t = normaliseTweaks({
        ...shape,
        filler: r() < 0.8,
        fillBelow: pick(r, [0, 0, 20, 60, 200]),
        fillAfterMs: pick(r, [500, 2000, 6000]),
        fillSpm: pick(r, [10, 40, 90, 120]),
        fillDepth: pick(r, [5, 30, 70, 100]),
        fillLongestSec: pick(r, [0, 10, 120]),
        rebound: r() < 0.8,
        reboundMin: pick(r, [30, 60, 100]),
        reboundHeight: pick(r, [5, 20, 50]),
        reboundMs: pick(r, [80, 200, 600]),
      })
      const off = applyTweaks(a, normaliseTweaks(shape), { maxSpm })
      const on = applyTweaks(a, t, { maxSpm })
      expectOrdered(on)
      const lines = newLines(off, on)
      added += lines.length
      for (const [p, q] of lines)
        expect(segmentSpeed(p, q), `seed ${seed} at ${p.at}`).toBeLessThanOrEqual(ceilingSpeed(maxSpm) + 1e-6)
    }
    // The settings above do add something, most of the time.
    expect(added).toBeGreaterThan(500)
  })

  it('they rejoin the script exactly: its first and last point, and every point of its own that is left', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const a = someScript(seed)
      const own = new Map(a.map(p => [p.at, p.pos]))
      const on = applyTweaks(a, tw({ filler: true, fillBelow: seed % 3 ? 0 : 60, fillLongestSec: 0, rebound: true, reboundMin: 30 }), { maxSpm: 150 })
      expect(on[0]).toEqual(a[0])
      expect(on.at(-1)).toEqual(a.at(-1))
      for (const p of on) {
        if (own.has(p.at))
          expect(p.pos, `seed ${seed} at ${p.at}`).toBeCloseTo(own.get(p.at)!, 9)
      }
    }
  })

  it('a lower ceiling never adds more: fewer or slower strokes, never faster ones', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const a = someScript(seed)
      const t = tw({ filler: true, fillSpm: 120, fillDepth: 100, fillLongestSec: 0, rebound: true, reboundHeight: 50 })
      const off = applyTweaks(a, DEFAULT_TWEAKS)
      for (const maxSpm of [20, 60, 150]) {
        const lines = newLines(off, applyTweaks(a, t, { maxSpm }))
        expect(Math.max(0, ...lines.map(([p, q]) => segmentSpeed(p, q)))).toBeLessThanOrEqual(ceilingSpeed(maxSpm) + 1e-6)
      }
    }
  })
})
