import type { IndexedChapter } from '../src/lib/chapterIndex'
import type { ReelClip, ReelSource } from '../src/lib/reel'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CURVE_MS, indexScript } from '../src/lib/chapterIndex'
import { parseFunscriptContent } from '../src/lib/funscriptParser'
import { runShape, shapeAt, shapeBreaks, TEMPLATES } from '../src/lib/programme'
import {
  candidates,
  chooseWindow,
  clipSeconds,
  cutSoon,
  endGuardMs,
  guessCreator,
  lengthen,
  planReel,
  poolSize,
  retime,
  rng,
  snapCut,
  windowIntensity,
  withOwnClips,
} from '../src/lib/reel'
import { meanSpeedToIntensity, SCRIPT_SPEED_CEIL, SCRIPT_SPEED_FLOOR } from '../src/lib/scriptIntensity'

/** The speed that rates as `v` on the library calibration. */
const speedFor = (v: number) => SCRIPT_SPEED_FLOOR + v * (SCRIPT_SPEED_CEIL - SCRIPT_SPEED_FLOOR)

/**
 * A synthetic video: chapters of the given (seconds, intensity), a flat speed
 * curve inside each, and a stroke bottom every `strokeMs`.
 */
function video(name: string, parts: [number, number][], opts: { creator?: string | null, tags?: string[], strokeMs?: number } = {}): ReelSource {
  const chapters: IndexedChapter[] = []
  const curve: number[] = []
  let t = 0
  for (const [sec, v] of parts) {
    const start = t
    t += sec * 1000
    chapters.push({ start, end: t, intensity: v, speed: speedFor(v), spm: 60, kind: v < 0.02 ? 'break' : 'medium', name: `ch${chapters.length}`, source: 'auto' })
  }
  for (let k = 0; k < Math.ceil(t / CURVE_MS); k++) {
    const mid = k * CURVE_MS + CURVE_MS / 2
    const ch = chapters.find(c => mid < c.end) ?? chapters[chapters.length - 1]
    curve.push(speedFor(ch.intensity))
  }
  const step = opts.strokeMs ?? 700
  const cuts: number[] = []
  for (let c = 350; c < t; c += step)
    cuts.push(c)
  return { video: name, durationMs: t, chapters, cuts, curve, creator: opts.creator ?? null, tags: opts.tags ?? [] }
}

/** A library with chapters spread across the range, from several creators. */
function library(n = 30): ReelSource[] {
  const r = rng(99)
  return Array.from({ length: n }, (_, i) => video(
    `v${i}.mp4`,
    Array.from({ length: 5 }, () => [30 + Math.round(r() * 120), Math.round(r() * 100) / 100] as [number, number]),
    { creator: `c${i % 5}`, tags: [`t${i % 3}`] },
  ))
}

const ramp = (from: number, to: number, total: number) => (t: number) => from + (to - from) * Math.min(1, Math.max(0, t / total))

describe('helpers', () => {
  it('is deterministic per seed', () => {
    const a = rng(5)
    const b = rng(5)
    const c = rng(6)
    const xs = [a(), a(), a()]
    expect([b(), b(), b()]).toEqual(xs)
    expect(c()).not.toBe(xs[0])
    for (const x of xs) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThan(1)
    }
  })

  it('guesses a creator from the usual file naming', () => {
    expect(guessCreator('(AZNYAN07) Across the Renamon-Verse')).toBe('aznyan07')
    expect(guessCreator('[Bastati] Blobber')).toBe('bastati')
    expect(guessCreator('Just a title')).toBeNull()
  })

  it('snaps to the nearest cut point in reach, preferring forward on a tie', () => {
    const cuts = [1000, 5000, 9000]
    expect(snapCut(cuts, 4800)).toBe(5000)
    expect(snapCut(cuts, 7000)).toBe(9000) // 2 s back is 5000 (out of reach), 2 s forward is 9000
    expect(snapCut(cuts, 3000)).toBe(5000)
    expect(snapCut([], 1234)).toBe(1234)
    expect(snapCut([100_000], 1234)).toBe(1234)
  })

  it('rates a window from the speed curve', () => {
    const v = video('a', [[60, 0.2], [60, 0.8]])
    expect(windowIntensity(v, 0, 60_000)).toBeCloseTo(0.2, 2)
    expect(windowIntensity(v, 60_000, 120_000)).toBeCloseTo(0.8, 2)
    expect(windowIntensity(v, 30_000, 90_000)).toBeCloseTo(0.5, 2)
  })

  it('cuts soon at the next stroke bottom', () => {
    const v = video('a', [[60, 0.5]], { strokeMs: 1000 })
    expect(cutSoon(v, 10)).toBeCloseTo(10.35)
    // Nothing within reach: now.
    expect(cutSoon({ cuts: [] }, 10)).toBe(10)
  })

  it('counts the usable pool, leaving out breaks and stubs', () => {
    const pool = [video('a', [[60, 0.5], [5, 0.5], [30, 0]]), video('b', [[40, 0.3]])]
    expect(poolSize(pool, 20)).toEqual({ chapters: 2, videos: 2 })
  })
})

describe('windows', () => {
  const v = video('a', [[40, 0.3], [300, 0.5], [10, 0.6]])
  v.curve = v.curve.map((s, k) => (k >= 30 && k < 42 ? speedFor(0.95) : s)) // a dense stretch at 150–210 s

  it('plays a chapter whole when it fits, with its ends on cut points', () => {
    const w = chooseWindow(v, v.chapters[0], 120_000, 20_000, 0.3)!
    expect(w.startMs).toBeLessThanOrEqual(1500)
    expect(w.endMs).toBeGreaterThanOrEqual(39_000)
    expect(v.cuts).toContain(w.startMs)
    expect(v.cuts).toContain(w.endMs)
  })

  it('trims a long chapter to its densest stretch for a high target', () => {
    const w = chooseWindow(v, v.chapters[1], 60_000, 20_000, 0.95)!
    expect(w.endMs - w.startMs).toBeGreaterThan(55_000)
    expect(w.endMs - w.startMs).toBeLessThan(66_000)
    expect(w.startMs).toBeGreaterThanOrEqual(145_000)
    expect(w.endMs).toBeLessThanOrEqual(216_000)
    expect(w.intensity).toBeGreaterThan(0.9)
  })

  it('trims to the calm part for a low target', () => {
    const w = chooseWindow(v, v.chapters[1], 60_000, 20_000, 0.5)!
    expect(w.intensity).toBeCloseTo(0.5, 1)
  })

  it('stretches a short chapter to the minimum, inside the video', () => {
    const w = chooseWindow(v, v.chapters[2], 120_000, 20_000, 0.6)!
    expect(w.endMs - w.startMs).toBeGreaterThanOrEqual(15_000)
    expect(w.endMs).toBeLessThanOrEqual(v.durationMs - 1500)
  })
})

describe('your own clips', () => {
  const pool = library(12)
  const clip = (id: string, videoName: string, start: number, end: number, label = id) => ({ id, videoName, start, end, label })
  const mean = (xs: number[]) => xs.reduce((n, x) => n + x, 0) / xs.length

  it('rates a clip from the script over its stretch, as a chapter is rated, and keys it by its own id', () => {
    const v = pool[0]
    const ch = v.chapters[1]
    const { pool: mine, own } = withOwnClips(pool, [clip('a', v.video, ch.start / 1000, ch.end / 1000, 'Best bit')], 'mine')
    expect(own).toEqual({ usable: 1, noVideo: 0, short: 0 })
    expect(mine.map(s => s.video)).toEqual([v.video])
    const [c] = mine[0].chapters
    expect(c).toMatchObject({ source: 'mine', name: 'Best bit', key: `${v.video}~a`, start: ch.start, end: ch.end })
    expect(c.intensity).toBeCloseTo(ch.intensity, 2)
    expect(c.speed).toBeCloseTo(ch.speed, 2)
    // The rest is the video's own: where to cut, its curve, who made it.
    expect(mine[0]).toMatchObject({ cuts: v.cuts, curve: v.curve, creator: v.creator })
  })

  it('leaves out clips whose video is missing, and stubs', () => {
    const { pool: mine, own } = withOwnClips(pool, [
      clip('gone', 'not-here.mp4', 0, 60),
      clip('stub', pool[1].video, 10, 15),
      clip('past', pool[1].video, 99_999, 100_100),
      clip('ok', pool[1].video, 10, 50),
    ], 'mine', 20)
    expect(own).toEqual({ usable: 1, noVideo: 1, short: 2 })
    expect(mine.map(s => s.video)).toEqual([pool[1].video])
    expect(mine[0].chapters.map(c => c.key)).toEqual([`${pool[1].video}~ok`])
  })

  it('both: adds your clips, drops a chapter one mostly covers, and the other chapters keep their keys', () => {
    const v = pool[2]
    const ch = v.chapters[2]
    const { pool: both } = withOwnClips(pool, [clip('x', v.video, ch.start / 1000 + 2, ch.end / 1000 - 2)], 'both')
    expect(both).toHaveLength(pool.length)
    const src = both.find(s => s.video === v.video)!
    expect(src.chapters.map(c => c.key)).toEqual([`${v.video}#0`, `${v.video}#1`, `${v.video}~x`, `${v.video}#3`, `${v.video}#4`])
    // Videos without a clip are left as they were; chapters alone ignore the clips.
    expect(both[0]).toBe(pool[0])
    expect(withOwnClips(pool, [clip('x', v.video, 0, 60)], 'chapters').pool).toBe(pool)
  })

  it('plans a reel of your clips: each as you saved it, none twice, the video spacing and the arc kept', () => {
    // Three clips in each of ten videos, from a chapter's start: 15 s (shorter than the shortest clip), 45 s, 75 s.
    const clips = pool.slice(0, 10).flatMap(s => s.chapters.slice(0, 3).map((ch, i) =>
      clip(`${s.video}-${i}`, s.video, ch.start / 1000 + 1, Math.min(ch.end / 1000, ch.start / 1000 + 16 + i * 30))))
    const { pool: mine } = withOwnClips(pool, clips, 'mine', 20)
    const total = 12 * 60
    const { clips: reel } = planReel(mine, { from: 0, to: total, target: ramp(0.1, 0.9, total) }, { seed: 3, minSec: 20, maxSec: 180, spacing: 4 })
    expect(reel.length).toBeGreaterThan(5)
    const saved = new Map(mine.flatMap(s => s.chapters).map(c => [c.key, c]))
    for (const c of reel) {
      expect(c.source).toBe('mine')
      const own = saved.get(c.key)!
      // Ends a stroke or so from A and B at most; never stretched out to the shortest length.
      expect(Math.abs(c.start * 1000 - own.start)).toBeLessThanOrEqual(1500)
      expect(Math.abs(c.end * 1000 - own.end)).toBeLessThanOrEqual(1500)
    }
    expect(new Set(reel.map(c => c.key)).size).toBe(reel.length)
    for (let i = 0; i < reel.length; i++) {
      for (let j = i + 1; j < Math.min(reel.length, i + 5); j++)
        expect(reel[j].video).not.toBe(reel[i].video)
    }
    const gentle = mean(reel.filter(c => c.at < total / 3).map(c => c.intensity))
    const hard = mean(reel.filter(c => c.at >= (total * 2) / 3).map(c => c.intensity))
    expect(gentle).toBeLessThan(hard)
  })

  it('both: your clips play alongside chapters', () => {
    const v = pool[3]
    const ch = v.chapters.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a))
    const { pool: both } = withOwnClips(pool, [clip('fav', v.video, ch.start / 1000, ch.end / 1000)], 'both')
    const level = both.find(s => s.video === v.video)!.chapters.find(c => c.source === 'mine')!.intensity
    const { clips: reel } = planReel(both, { from: 0, to: 600, target: () => level }, { seed: 1 })
    expect(reel.some(c => c.key === `${v.video}~fav`)).toBe(true)
    expect(reel.some(c => c.source !== 'mine')).toBe(true)
    expect(candidates(both).filter(c => c.ch.source === 'mine')).toHaveLength(1)
  })

  it('both: one of your clips wins a close call against a chapter', () => {
    const a = video('a.mp4', [[60, 0.5]])
    const b = video('b.mp4', [[60, 0.5]])
    const { pool: both } = withOwnClips([a, b], [clip('fav', 'b.mp4', 0, 60)], 'both')
    let wins = 0
    for (let seed = 1; seed <= 40; seed++) {
      const { clips } = planReel(both, { from: 0, to: 60, target: () => 0.5 }, { seed, minSec: 20, maxSec: 60 })
      if (clips[0].key === 'b.mp4~fav')
        wins++
    }
    // A coin toss without the nudge; with it, nearly always.
    expect(wins).toBeGreaterThan(34)
  })
})

describe('planning', () => {
  const pool = library()
  const total = 30 * 60
  const req = { from: 0, to: total, target: ramp(0.1, 0.9, total) }

  function check(clips: ReelClip[], minSec = 20, maxSec = 180) {
    for (const c of clips) {
      // Snapping can move each end a few seconds either way.
      expect(clipSeconds(c)).toBeGreaterThanOrEqual(minSec * 0.75 - 1)
      expect(clipSeconds(c)).toBeLessThanOrEqual(maxSec + 9)
    }
  }

  it('fills the programme back to back', () => {
    const { clips, shortfall } = planReel(pool, req, { seed: 1 })
    expect(shortfall).toBe(false)
    expect(clips[0].at).toBe(0)
    for (let i = 1; i < clips.length; i++)
      expect(clips[i].at).toBeCloseTo(clips[i - 1].at + clipSeconds(clips[i - 1]))
    const end = clips[clips.length - 1].at + clipSeconds(clips[clips.length - 1])
    expect(end).toBeGreaterThan(total - 15)
    check(clips)
  })

  it('follows the arc: gentle first, hardest last', () => {
    const { clips } = planReel(pool, req, { seed: 1 })
    const err = clips.reduce((n, c) => n + Math.abs(c.intensity - c.target), 0) / clips.length
    expect(err).toBeLessThan(0.08)
    const firstThird = clips.filter(c => c.at < total / 3)
    const lastThird = clips.filter(c => c.at >= (total * 2) / 3)
    const mean = (cs: ReelClip[]) => cs.reduce((n, c) => n + c.intensity, 0) / cs.length
    expect(mean(lastThird)).toBeGreaterThan(mean(firstThird) + 0.3)
  })

  it('is deterministic for a seed, and different for another', () => {
    const a = planReel(pool, req, { seed: 42 }).clips.map(c => c.key)
    const b = planReel(pool, req, { seed: 42 }).clips.map(c => c.key)
    const c = planReel(pool, req, { seed: 43 }).clips.map(c => c.key)
    expect(b).toEqual(a)
    expect(c).not.toEqual(a)
  })

  it('never plays a chapter twice, nor a video again too soon', () => {
    const { clips } = planReel(pool, req, { seed: 3, spacing: 6 })
    expect(new Set(clips.map(c => c.key)).size).toBe(clips.length)
    for (let i = 0; i < clips.length; i++) {
      for (let j = Math.max(0, i - 6); j < i; j++)
        expect(clips[j].video).not.toBe(clips[i].video)
    }
  })

  it('spreads across creators', () => {
    const { clips } = planReel(pool, req, { seed: 3 })
    let same = 0
    for (let i = 1; i < clips.length; i++) {
      if (clips[i].creator === clips[i - 1].creator)
        same++
    }
    // Five creators, a fifth by chance; the nudge should keep well under that.
    expect(same / (clips.length - 1)).toBeLessThan(0.2)
  })

  it('keeps clip lengths within bounds', () => {
    check(planReel(pool, req, { seed: 2, minSec: 30, maxSec: 60 }).clips, 30, 60)
  })

  it('shuffled: any order and varied lengths, no chapter twice, the arc left out', () => {
    const flat = { from: 0, to: total, target: () => 1 }
    const { clips, shortfall } = planReel(pool, flat, { seed: 5, shuffle: true, minSec: 30, maxSec: 120 })
    expect(shortfall).toBe(false)
    check(clips, 30, 120)
    expect(new Set(clips.map(c => c.key)).size).toBe(clips.length)
    // Lengths spread over the range rather than all near one.
    const lens = clips.map(clipSeconds).sort((a, b) => a - b)
    expect(lens[lens.length - 1] - lens[0]).toBeGreaterThan(40)
    // Not the hardest ones only, as the arc's plateau at full would pick.
    const mean = clips.reduce((n, c) => n + c.intensity, 0) / clips.length
    expect(mean).toBeLessThan(0.75)
    expect(new Set(clips.map(c => c.video)).size).toBeGreaterThan(clips.length * 0.6)
  })

  it('does not straddle a change in the arc when it can help it', () => {
    const step = (t: number) => (t < 600 ? 0.2 : 0.8)
    const { clips } = planReel(pool, { from: 0, to: 1200, target: step, breaks: [600] }, { seed: 4 })
    const straddling = clips.filter(c => c.at < 590 && c.at + clipSeconds(c) > 610)
    expect(straddling.length).toBeLessThanOrEqual(1)
    const after = clips.filter(c => c.at >= 600)
    expect(after.every(c => c.target > 0.6)).toBe(true)
  })

  it('leaves out excluded chapters and what already played', () => {
    const first = planReel(pool, req, { seed: 5 }).clips
    const banned = new Set(first.slice(0, 5).map(c => c.key))
    const again = planReel(pool, req, { seed: 5, exclude: banned }).clips
    expect(again.some(c => banned.has(c.key))).toBe(false)
    const after = planReel(pool, { ...req, from: 600 }, { seed: 5, history: first.slice(0, 3) }).clips
    expect(after.some(c => first.slice(0, 3).some(h => h.key === c.key))).toBe(false)
  })

  it('keeps locked clips, in order, re-timed into the new plan', () => {
    const first = planReel(pool, req, { seed: 6 }).clips
    const locked = [first[4], first[9]].map(c => ({ ...c, locked: true }))
    const next = planReel(pool, req, { seed: 7, fixed: locked }).clips
    const at = locked.map(l => next.findIndex(c => c.id === l.id))
    expect(at[0]).toBeGreaterThanOrEqual(0)
    expect(at[1]).toBeGreaterThan(at[0])
    // Roughly where it was: the plan works around it rather than pushing it to the end.
    expect(Math.abs(next[at[0]].at - locked[0].at)).toBeLessThan(200)
  })

  it('reports a shortfall and repeats rather than stopping when the pool is tiny', () => {
    const tiny = [video('a', [[60, 0.3], [60, 0.6]]), video('b', [[60, 0.5]])]
    const { clips, shortfall } = planReel(tiny, { from: 0, to: 900, target: () => 0.5 }, { seed: 1 })
    expect(shortfall).toBe(true)
    expect(clips.length).toBeGreaterThan(3)
    for (let i = 1; i < clips.length; i++)
      expect(clips[i].key).not.toBe(clips[i - 1].key)
  })

  it('returns nothing from an empty pool', () => {
    expect(planReel([], req, { seed: 1 }).clips).toEqual([])
  })

  it('cuts on stroke bottoms', () => {
    const { clips } = planReel(pool, req, { seed: 8 })
    const byVideo = new Map(pool.map(p => [p.video, p]))
    for (const c of clips) {
      const cuts = byVideo.get(c.video)!.cuts
      expect(cuts).toContain(Math.round(c.start * 1000))
      expect(cuts).toContain(Math.round(c.end * 1000))
    }
  })
})

describe('short videos', () => {
  // Loops just under ten seconds, as a lot of libraries hold.
  const loops = Array.from({ length: 40 }, (_, i) => video(`loop${i}.mp4`, [[6 + (i % 4), 0.2 + (i % 8) * 0.1]], { creator: `c${i % 7}` }))
  const total = 600
  const req = { from: 0, to: total, target: ramp(0.2, 0.9, total), breaks: [300] }

  it('play whole when shorter than the shortest clip, rather than not at all', () => {
    expect(poolSize(loops, 10)).toEqual({ chapters: 40, videos: 40 })
    const c = candidates([loops[3]], 10)
    expect(c).toHaveLength(1)
    expect(c[0].key).toBe('loop3.mp4#whole')
    const src = loops[3]
    const w = chooseWindow(src, c[0].ch, 180_000, 10_000, 0.5)!
    // Not stretched, not snapped a third of the way in: nearly all of it.
    expect(w.startMs).toBeLessThanOrEqual(1000)
    expect(w.endMs).toBeGreaterThanOrEqual(src.durationMs - 1500)
    expect(w.endMs).toBeLessThanOrEqual(src.durationMs - endGuardMs(src.durationMs))
    // A long video keeps its full guard at the end.
    expect(endGuardMs(9000)).toBeLessThan(500)
    expect(endGuardMs(600_000)).toBe(1500)
  })

  it('are a whole of what moves, past an idle intro, and a loop too short to be one is left out', () => {
    const intro = video('intro.mp4', [[5, 0], [4, 0.6]])
    const [c] = candidates([intro], 10)
    expect(c.ch.start).toBe(5000)
    expect(c.ch.intensity).toBeCloseTo(0.6)
    expect(candidates([video('blip.mp4', [[2, 0.5]])], 10)).toEqual([])
    // Longer than the shortest clip: its chapters as usual.
    expect(candidates([video('long.mp4', [[30, 0.5], [30, 0.7]])], 10).map(x => x.key)).toEqual(['long.mp4#0', 'long.mp4#1'])
  })

  it('make a reel of 5 s clips that keeps moving: back to back, no video twice running, each a whole loop or a 5–10 s stretch', () => {
    const mixed = [...loops, ...library(10)]
    const t0 = performance.now()
    const { clips, shortfall } = planReel(mixed, req, { seed: 3, minSec: 5, maxSec: 10 })
    expect(performance.now() - t0).toBeLessThan(2000)
    expect(shortfall).toBe(false)
    expect(clips.length).toBeGreaterThan(55)
    for (let i = 1; i < clips.length; i++) {
      expect(clips[i].at).toBeCloseTo(clips[i - 1].at + clipSeconds(clips[i - 1]), 6)
      expect(clips[i].video).not.toBe(clips[i - 1].video)
    }
    for (const c of clips) {
      expect(clipSeconds(c)).toBeGreaterThanOrEqual(3.5)
      expect(clipSeconds(c)).toBeLessThanOrEqual(10.5)
    }
    // Loops longer than the 5 s shortest clip are chapters like any other, and play (nearly) whole.
    const looped = clips.filter(c => c.video.startsWith('loop'))
    expect(looped.length).toBeGreaterThan(20)
    const byVideo = new Map(mixed.map(v => [v.video, v]))
    for (const c of looped)
      expect(clipSeconds(c)).toBeGreaterThan(byVideo.get(c.video)!.durationMs / 1000 - 2)
  })
})

describe('pools by time', () => {
  const pool = library(30)
  const total = 1200
  const req = { from: 0, to: total, target: ramp(0.2, 0.9, total), breaks: [600] }
  const early = new Set(pool.slice(0, 10).map(s => s.video))
  const late = new Set(pool.slice(10, 20).map(s => s.video))

  it('take each stretch\'s clips from its own pool', () => {
    const { clips } = planReel(pool, req, { seed: 2, poolAt: t => (t < 600 ? early : late) })
    for (const c of clips) {
      const mid = c.at + clipSeconds(c) / 2
      // A clip across the change comes from the side most of it is on.
      if (Math.abs(mid - 600) > 90)
        expect((mid < 600 ? early : late).has(c.video)).toBe(true)
    }
    expect(clips.some(c => late.has(c.video))).toBe(true)
  })

  it('repeat from a small pool before borrowing from the rest', () => {
    const one = new Set([pool[0].video])
    const { clips, shortfall } = planReel(pool, { ...req, to: 900 }, { seed: 2, poolAt: () => one })
    expect(shortfall).toBe(true)
    expect(clips.length).toBeGreaterThan(5)
    expect(clips.every(c => c.video === pool[0].video)).toBe(true)
    // A pool with nothing in it borrows rather than stopping.
    const none = planReel(pool, req, { seed: 2, poolAt: () => new Set(['nope.mp4']) })
    expect(none.clips.length).toBeGreaterThan(5)
  })
})

describe('changing a plan', () => {
  const pool = library()

  it('retimes from a clip on, keeping gaps', () => {
    const { clips } = planReel(pool, { from: 0, to: 600, target: () => 0.5 }, { seed: 1 })
    const moved = retime(clips, 2, clips[2].at + 7)
    expect(moved[1].at).toBe(clips[1].at)
    expect(moved[2].at).toBeCloseTo(clips[2].at + 7)
    expect(moved[3].at).toBeCloseTo(clips[3].at + 7)
  })

  it('lengthens a clip inside its video, on a cut point', () => {
    const v = video('a', [[60, 0.5], [120, 0.5]])
    const clip = planReel([v], { from: 0, to: 40, target: () => 0.5 }, { seed: 1, minSec: 20, maxSec: 40 }).clips[0]
    const longer = lengthen(clip, v, 60)
    expect(longer.end - clip.end).toBeGreaterThan(55)
    expect(v.cuts).toContain(Math.round(longer.end * 1000))
    // At the end of the video there is nothing more to give.
    const atEnd = { ...clip, end: (v.durationMs - 1500) / 1000 }
    expect(lengthen(atEnd, v, 60)).toBe(atEnd)
  })
})

describe('stretches never to play', () => {
  const total = 900
  const req = { from: 0, to: total, target: ramp(0.2, 0.9, total) }
  /** How much of a clip (seconds) lies in its video's banned stretches. */
  const inBan = (pool: ReelSource[], c: ReelClip) => {
    const banned = pool.find(s => s.video === c.video)?.banned ?? []
    return banned.reduce((n, [x, y]) => n + Math.max(0, Math.min(c.end * 1000, y) - Math.max(c.start * 1000, x)), 0) / 1000
  }

  it('never plays into a banned intro, even when the piece left is shorter than the shortest clip', () => {
    // Every video: a 60 s intro, 25 s worth playing, then credits. With a 40 s
    // minimum the 25 s would be stretched into what follows, which is banned.
    const pool = Array.from({ length: 12 }, (_, i) => {
      const v = video(`v${i}.mp4`, [[60, 0.3], [25, 0.2 + (i % 8) * 0.1], [60, 0.4]], { creator: `c${i % 4}` })
      const banned: [number, number][] = [[0, 60_000], [85_000, 145_000]]
      return { ...v, chapters: [{ ...v.chapters[1], key: `${v.video}#1` }], banned }
    })
    const w = chooseWindow(pool[0], pool[0].chapters[0], 120_000, 40_000, 0.5)!
    expect(w).not.toBeNull()
    expect(w.startMs).toBeGreaterThanOrEqual(60_000)
    expect(w.endMs).toBeLessThanOrEqual(85_000)
    for (const shuffle of [false, true]) {
      const { clips } = planReel(pool, req, { seed: 5, minSec: 40, maxSec: 120, shuffle })
      expect(clips.length).toBeGreaterThan(6)
      for (const c of clips)
        expect(inBan(pool, c)).toBeLessThanOrEqual(0.5)
    }
  })

  it('refuses a window that could only be had across a ban', () => {
    const v = video('a', [[100, 0.5]])
    // The start and the end are free, the middle is not: no window of the whole chapter.
    expect(chooseWindow({ ...v, banned: [[40_000, 60_000]] }, v.chapters[0], 120_000, 20_000, 0.5)).toBeNull()
    // The same chapter with nothing banned plays.
    expect(chooseWindow(v, v.chapters[0], 120_000, 20_000, 0.5)).not.toBeNull()
  })

  it('leaves one of your own clips as saved', () => {
    const v = video('a', [[100, 0.5]])
    const own = { ...v.chapters[0], start: 30_000, end: 70_000, source: 'mine' as const, key: 'a~1' }
    const w = chooseWindow({ ...v, banned: [[25_000, 35_000]] }, own, 120_000, 20_000, 0.5)!
    expect(Math.abs(w.startMs - 30_000)).toBeLessThanOrEqual(1500)
  })

  it('stops "keep longer" at the next banned stretch', () => {
    const v = video('a', [[60, 0.5], [120, 0.5]])
    const clip = planReel([v], { from: 0, to: 40, target: () => 0.5 }, { seed: 1, minSec: 20, maxSec: 40 }).clips[0]
    const wall = Math.round(clip.end * 1000) + 20_000
    const longer = lengthen(clip, { ...v, banned: [[wall, wall + 30_000]] }, 60)
    expect(longer.end * 1000).toBeLessThanOrEqual(wall)
    expect(longer.end - clip.end).toBeGreaterThan(15)
    expect(v.cuts).toContain(Math.round(longer.end * 1000))
    // Right up against one: no room at all.
    const tight = Math.round(clip.end * 1000)
    expect(lengthen(clip, { ...v, banned: [[tight, tight + 30_000]] }, 60)).toBe(clip)
    // A ban behind the clip is no wall.
    expect(lengthen(clip, { ...v, banned: [[0, 1000]] }, 60).end - clip.end).toBeGreaterThan(55)
  })

  it('plays a short video whole from what is left, or not at all', () => {
    // 9 s loops; the last third of each is banned and cut out of its one chapter.
    const loops = Array.from({ length: 12 }, (_, i) => {
      const v = video(`loop${i}.mp4`, [[9, 0.3 + (i % 6) * 0.1]], { creator: `c${i % 5}`, strokeMs: 400 })
      const banned: [number, number][] = [[6000, 9000]]
      return { ...v, chapters: [{ ...v.chapters[0], end: 6000 }], banned }
    })
    const c = candidates(loops, 10)
    expect(c).toHaveLength(12)
    expect(c[0].key).toBe('loop0.mp4#whole')
    const { clips } = planReel(loops, { from: 0, to: 60, target: () => 0.5 }, { seed: 2, minSec: 10, maxSec: 20, spacing: 2 })
    expect(clips.length).toBeGreaterThan(5)
    for (const clip of clips) {
      expect(clip.end).toBeLessThanOrEqual(6.5)
      expect(inBan(loops, clip)).toBeLessThanOrEqual(0.5)
    }
    // Nearly all of it banned: nothing worth a clip.
    const gone = loops.map(v => ({ ...v, chapters: [{ ...v.chapters[0], end: 1500 }], banned: [[1500, 9000]] as [number, number][] }))
    expect(candidates(gone, 10)).toEqual([])
  })
})

describe('with the run shape of a template', () => {
  const pool = library(60)

  it('takes calmer clips in the retreats of an edged phase', () => {
    const tpl = TEMPLATES.find(t => t.id === 'tpl-edging')!
    const shape = runShape(tpl.phases, [], tpl.phases.map(p => (p.edges > 1 ? { at: [], restSec: 35 } : null)), 0)
    const { clips } = planReel(pool, { from: 0, to: shape.total, target: t => shapeAt(shape, t), breaks: shapeBreaks(shape) }, { seed: 11 })
    const b = shape.bounds[2]
    const inEdge = clips.filter(c => c.at >= b.start && c.at < b.end)
    const retreats = inEdge.filter(c => shape.segs[2].some(s => s.kind === 'retreat' && c.at >= b.start + s.t0 - 1 && c.at < b.start + s.t1))
    const holds = inEdge.filter(c => shape.segs[2].some(s => s.kind === 'hold' && c.at >= b.start + s.t0 - 1 && c.at < b.start + s.t1))
    expect(retreats.length).toBeGreaterThan(0)
    expect(holds.length).toBeGreaterThan(0)
    const mean = (cs: ReelClip[]) => cs.reduce((n, c) => n + c.intensity, 0) / cs.length
    expect(mean(retreats)).toBeLessThan(mean(holds) - 0.15)
  })
})

// The owner's library, read-only, when this machine has it.
const DIR = 'X:/the/funscripts'
describe.skipIf(!existsSync(DIR))('on real scripts', () => {
  it('indexes and plans a sensible reel', () => {
    const files = readdirSync(DIR)
      .filter(f => /\.funscript$/i.test(f) && !/\.(?:pitch|roll|twist|surge|sway|vib|pump|suck|valve)\.funscript$/i.test(f))
      .slice(0, 80)
    const pool: ReelSource[] = []
    for (const f of files) {
      const p = parseFunscriptContent(readFileSync(`${DIR}/${f}`, 'utf8'), f, f)
      const axis = p.axes.find(a => a.channel === 'L0') ?? p.axes[0]
      if (!axis || axis.actions.length < 8)
        continue
      const rec = indexScript(axis.actions, p.rawMetadata ?? null)
      for (const c of rec.chapters) {
        expect(c.end).toBeGreaterThan(c.start)
        expect(c.intensity).toBeGreaterThanOrEqual(0)
        expect(c.intensity).toBeLessThanOrEqual(1)
      }
      pool.push({ video: f, ...rec, creator: rec.creator ?? guessCreator(f) })
    }
    expect(pool.length).toBeGreaterThan(40)
    const tpl = TEMPLATES[1]
    const shape = runShape(tpl.phases)
    const { clips } = planReel(pool, { from: 0, to: shape.total, target: t => shapeAt(shape, t), breaks: shapeBreaks(shape) }, { seed: 1 })
    expect(clips.length).toBeGreaterThan(10)
    const err = clips.reduce((n, c) => n + Math.abs(c.intensity - c.target), 0) / clips.length
    expect(err).toBeLessThan(0.1)
    // The chapter's own rating and the curve's agree on the same scale.
    const sample = pool[0]
    const ch = sample.chapters.find(c => c.kind !== 'break')!
    expect(Math.abs(windowIntensity(sample, ch.start, ch.end) - meanSpeedToIntensity(ch.speed))).toBeLessThan(0.1)
  }, 60_000)
})
