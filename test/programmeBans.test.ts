import type { ProgrammeBans } from '../src/lib/programmeBans'
import type { ReelChapter, ReelSource } from '../src/lib/reel'
import { describe, expect, it } from 'vitest'
import { CURVE_MS } from '../src/lib/chapterIndex'
import {
  applyBans,
  bannedMs,
  banRange,
  banVideo,
  clipBanned,
  EMPTY_BANS,
  isBannedVideo,
  MAX_BANNED_VIDEOS,
  normaliseBans,
  renameBanned,
  restoreRanges,
  unbanRange,
  unbanVideo,
} from '../src/lib/programmeBans'
import { candidates } from '../src/lib/reel'
import { meanSpeedToIntensity, SCRIPT_SPEED_CEIL, SCRIPT_SPEED_FLOOR } from '../src/lib/scriptIntensity'

const speedFor = (v: number) => SCRIPT_SPEED_FLOOR + v * (SCRIPT_SPEED_CEIL - SCRIPT_SPEED_FLOOR)

/** A video of chapters (seconds, intensity), a flat speed curve inside each. */
function video(name: string, parts: [number, number][]): ReelSource {
  const chapters: ReelChapter[] = []
  const curve: number[] = []
  let t = 0
  for (const [sec, v] of parts) {
    const start = t
    t += sec * 1000
    chapters.push({ start, end: t, intensity: v, speed: speedFor(v), spm: 60, kind: 'medium', name: `ch${chapters.length}`, source: 'auto' })
  }
  for (let k = 0; k < Math.ceil(t / CURVE_MS); k++) {
    const mid = k * CURVE_MS + CURVE_MS / 2
    curve.push(speedFor((chapters.find(c => mid < c.end) ?? chapters[chapters.length - 1]).intensity))
  }
  const cuts: number[] = []
  for (let c = 350; c < t; c += 700)
    cuts.push(c)
  return { video: name, durationMs: t, chapters, cuts, curve, creator: null, tags: [] }
}

const range = (b: ProgrammeBans, v: string, a: number, z: number, label = '') => banRange(b, v, a, z, label, 1).bans

describe('the never-use list', () => {
  it('reads what is left of a broken copy', () => {
    expect(normaliseBans(null)).toEqual(EMPTY_BANS)
    expect(normaliseBans('x')).toEqual(EMPTY_BANS)
    expect(normaliseBans({ videos: 'no', ranges: 7 })).toEqual(EMPTY_BANS)
    const b = normaliseBans({
      videos: [{ video: 'a.mp4', at: 5 }, { video: 'a.mp4', at: 6 }, { video: '' }, null, 3, { video: 'b.mp4', at: 'x' }],
      ranges: [
        { id: 'r1', video: 'c.mp4', start: 10, end: 20, label: 'Intro', at: 1 },
        { id: 'r1', video: 'c.mp4', start: 30, end: 40, label: 'Again', at: 1 },
        { id: 'r2', video: 'c.mp4', start: 20, end: 10 },
        { id: 'r3', video: 'a.mp4', start: 0, end: 5 },
        { video: 'c.mp4', start: -4, end: Number.NaN },
        { video: 'd.mp4', start: -4, end: 9, label: 12 },
        null,
      ],
    })
    expect(b.videos).toEqual([{ video: 'a.mp4', at: 5 }, { video: 'b.mp4', at: 0 }])
    // A backwards one, one of a video banned whole, and a broken one are gone; a repeated id gets another.
    expect(b.ranges.map(r => [r.video, r.start, r.end, r.label])).toEqual([['c.mp4', 10, 20, 'Intro'], ['c.mp4', 30, 40, 'Again'], ['d.mp4', 0, 9, '']])
    expect(new Set(b.ranges.map(r => r.id)).size).toBe(3)
    expect(b.ranges[0].id).toBe('r1')
  })

  it('keeps to its limits, the newest staying', () => {
    const many = { videos: Array.from({ length: MAX_BANNED_VIDEOS + 5 }, (_, i) => ({ video: `v${i}`, at: i })), ranges: [] }
    const b = normaliseBans(many)
    expect(b.videos).toHaveLength(MAX_BANNED_VIDEOS)
    expect(b.videos[0].video).toBe('v5')
  })

  it('bans a stretch, and makes one of those that overlap or touch', () => {
    let b = range(EMPTY_BANS, 'a.mp4', 10, 20, 'Intro')
    b = range(b, 'a.mp4', 40, 50)
    b = range(b, 'b.mp4', 15, 25)
    expect(b.ranges).toHaveLength(3)
    // Overlaps the first and touches the second: all three are one.
    const res = banRange(b, 'a.mp4', 18, 40, 'Middle', 9)
    expect(res.absorbed.map(r => [r.start, r.end])).toEqual([[10, 20], [40, 50]])
    expect(res.bans.ranges.filter(r => r.video === 'a.mp4').map(r => [r.start, r.end, r.label, r.id])).toEqual([[10, 50, 'Middle', res.id]])
    expect(res.bans.ranges.some(r => r.video === 'b.mp4')).toBe(true)
    expect(bannedMs(res.bans, 'a.mp4')).toEqual([[10_000, 50_000]])
    // Backwards is the same stretch; one already covered changes nothing.
    expect(banRange(EMPTY_BANS, 'a.mp4', 20, 10, '', 1).bans.ranges[0]).toMatchObject({ start: 10, end: 20 })
    const again = banRange(res.bans, 'a.mp4', 12, 30, '', 10)
    expect(again.id).toBe('')
    expect(again.bans).toBe(res.bans)
    expect(banRange(b, 'a.mp4', 5, 5, '', 1).bans).toBe(b)
  })

  it('undoes a ban exactly: the stretch goes, what it swallowed comes back', () => {
    let b = range(EMPTY_BANS, 'a.mp4', 10, 20, 'Intro')
    b = range(b, 'a.mp4', 40, 50, 'Credits')
    const res = banRange(b, 'a.mp4', 18, 42, 'Middle', 9)
    const back = restoreRanges(unbanRange(res.bans, res.id), res.absorbed)
    expect(back.ranges.map(r => [r.start, r.end, r.label]).sort()).toEqual([[10, 20, 'Intro'], [40, 50, 'Credits']])
    expect(new Set(back.ranges.map(r => r.id))).toEqual(new Set(b.ranges.map(r => r.id)))
    // Putting back twice adds nothing; nor to a video banned whole since.
    expect(restoreRanges(back, res.absorbed)).toBe(back)
    expect(restoreRanges(banVideo(unbanRange(res.bans, res.id), 'a.mp4', 1), res.absorbed).ranges).toEqual([])
  })

  it('bans a video once, its stretches covered by it', () => {
    let b = range(EMPTY_BANS, 'a.mp4', 10, 20)
    b = range(b, 'b.mp4', 10, 20)
    const c = banVideo(b, 'a.mp4', 7)
    expect(isBannedVideo(c, 'a.mp4')).toBe(true)
    expect(c.ranges.map(r => r.video)).toEqual(['b.mp4'])
    expect(banVideo(c, 'a.mp4', 8)).toBe(c)
    // A stretch of a video banned whole is not kept beside it.
    expect(banRange(c, 'a.mp4', 1, 2, '', 1).bans).toBe(c)
    expect(isBannedVideo(unbanVideo(c, 'a.mp4'), 'a.mp4')).toBe(false)
    expect(unbanVideo(c, 'nope.mp4')).toBe(c)
    expect(unbanRange(c, 'nope')).toBe(c)
  })

  it('goes with a renamed video', () => {
    let b = banVideo(EMPTY_BANS, 'old.mp4', 1)
    b = range(b, 'part.mp4', 10, 20, 'Intro')
    b = range(b, 'other.mp4', 1, 2)
    const c = renameBanned(renameBanned(b, 'old.mp4', 'new.mp4'), 'part.mp4', 'part2.mp4')
    expect(c.videos.map(v => v.video)).toEqual(['new.mp4'])
    expect(c.ranges.map(r => [r.video, r.start, r.label])).toEqual([['part2.mp4', 10, 'Intro'], ['other.mp4', 1, '']])
    // Onto a name that is banned whole: one ban, no stretches beside it.
    const d = renameBanned(banVideo(c, 'x.mp4', 2), 'part2.mp4', 'x.mp4')
    expect(d.videos.map(v => v.video)).toEqual(['new.mp4', 'x.mp4'])
    expect(d.ranges.map(r => r.video)).toEqual(['other.mp4'])
    expect(renameBanned(renameBanned(d, 'x.mp4', 'new.mp4'), 'a', 'a').videos.map(v => v.video)).toEqual(['new.mp4'])
    expect(renameBanned(b, 'unknown.mp4', 'y.mp4')).toBe(b)
  })

  it('knows a planned clip a ban now hits', () => {
    let b = banVideo(EMPTY_BANS, 'gone.mp4', 1)
    b = range(b, 'a.mp4', 0, 30)
    expect(clipBanned(b, { video: 'gone.mp4', start: 100, end: 130 })).toBe(true)
    expect(clipBanned(b, { video: 'a.mp4', start: 20, end: 60 })).toBe(true)
    // A cut that snapped a little past the edge is not a replay.
    expect(clipBanned(b, { video: 'a.mp4', start: 29.6, end: 60 })).toBe(false)
    expect(clipBanned(b, { video: 'a.mp4', start: 30, end: 60 })).toBe(false)
    expect(clipBanned(b, { video: 'b.mp4', start: 0, end: 30 })).toBe(false)
    // One of your own: only when half of it is banned.
    expect(clipBanned(b, { video: 'a.mp4', start: 20, end: 60, source: 'mine' })).toBe(false)
    expect(clipBanned(b, { video: 'a.mp4', start: 10, end: 40, source: 'mine' })).toBe(true)
  })
})

describe('bans applied to the reel\'s pool', () => {
  const pool = () => [
    video('a.mp4', [[60, 0.2], [60, 0.8], [60, 0.5]]),
    video('b.mp4', [[60, 0.3], [60, 0.6]]),
    video('c.mp4', [[90, 0.4]]),
  ]

  it('passes everything through when nothing is banned, or nothing here is', () => {
    const p = pool()
    expect(applyBans(p, EMPTY_BANS, 20)).toBe(p)
    expect(applyBans(p, banVideo(EMPTY_BANS, 'elsewhere.mp4', 1), 20)).toBe(p)
  })

  it('drops a banned video and leaves the others as they are', () => {
    const p = pool()
    const out = applyBans(p, banVideo(EMPTY_BANS, 'b.mp4', 1), 20)
    expect(out.map(s => s.video)).toEqual(['a.mp4', 'c.mp4'])
    expect(out[0]).toBe(p[0])
    expect(out[1]).toBe(p[2])
  })

  it('cuts a chapter down to its longest piece outside the ban, rated again, under the same key', () => {
    const p = pool()
    // The intro: all of chapter 0 and the first 20 s of chapter 1.
    const out = applyBans(p, range(EMPTY_BANS, 'a.mp4', 0, 80), 20)
    expect(out[1]).toBe(p[1])
    const a = out[0]
    expect(a.banned).toEqual([[0, 80_000]])
    expect(a.chapters.map(c => [c.name, c.start, c.end, c.key])).toEqual([
      ['ch1', 80_000, 120_000, 'a.mp4#1'],
      ['ch2', 120_000, 180_000, 'a.mp4#2'],
    ])
    // Keys are the ones the untouched pool gives: what played before the ban is still known.
    const before = new Map(candidates(p, 20).map(c => [c.ch.name + c.src.video, c.key]))
    for (const c of candidates(out, 20))
      expect(c.key).toBe(before.get(c.ch.name + c.src.video))
    expect(a.chapters[0].intensity).toBeCloseTo(0.8, 5)
  })

  it('rates the piece that is left, not the chapter it came from', () => {
    // One chapter, calm for a minute then hard for a minute.
    const src = video('mix.mp4', [[60, 0.2], [60, 0.9]])
    const one: ReelSource = { ...src, chapters: [{ ...src.chapters[0], end: 120_000, intensity: 0.55, speed: speedFor(0.55) }] }
    const out = applyBans([one], range(EMPTY_BANS, 'mix.mp4', 50, 120), 20)[0]
    expect(out.chapters).toHaveLength(1)
    expect([out.chapters[0].start, out.chapters[0].end]).toEqual([0, 50_000])
    expect(out.chapters[0].intensity).toBeCloseTo(meanSpeedToIntensity(speedFor(0.2)), 5)
    expect(out.chapters[0].speed).toBeCloseTo(speedFor(0.2), 5)
    // A ban in the middle: the longer side stays, one chapter stays one.
    const mid = applyBans([one], range(EMPTY_BANS, 'mix.mp4', 30, 50), 20)[0]
    expect(mid.chapters.map(c => [c.start, c.end, c.key])).toEqual([[50_000, 120_000, 'mix.mp4#0']])
  })

  it('leaves a stub too short to play out of the candidates', () => {
    const p = pool()
    const out = applyBans(p, range(EMPTY_BANS, 'c.mp4', 5, 90), 20)
    expect(out[2].chapters.map(c => [c.start, c.end])).toEqual([[0, 5000]])
    expect(candidates(out, 20).some(c => c.src.video === 'c.mp4')).toBe(false)
    // All of it banned: nothing of it at all.
    expect(applyBans(p, range(EMPTY_BANS, 'c.mp4', 0, 90), 20)[2].chapters).toEqual([])
  })

  it('drops one of your own clips half covered, and keeps one barely touched exactly as saved', () => {
    const src = video('a.mp4', [[60, 0.2], [60, 0.8]])
    const mine = (start: number, end: number, id: string): ReelChapter => ({ start, end, intensity: 0.5, speed: 2, spm: 60, kind: 'medium', name: id, source: 'mine', key: `a.mp4~${id}` })
    const half = mine(20_000, 60_000, 'half')
    const edge = mine(35_000, 100_000, 'edge')
    const withMine: ReelSource = { ...src, chapters: [...src.chapters, half, edge] }
    const out = applyBans([withMine], range(EMPTY_BANS, 'a.mp4', 0, 40), 20)[0]
    expect(out.chapters.find(c => c.name === 'half')).toBeUndefined()
    expect(out.chapters.find(c => c.name === 'edge')).toBe(out.chapters.find(c => c.key === 'a.mp4~edge'))
    expect(out.chapters.find(c => c.name === 'edge')).toEqual(edge)
  })

  it('keeps a short video, which plays whole, to the one piece the bans leave', () => {
    // 12 s, shorter than the shortest clip: its two chapters play as one.
    const short = video('loop.mp4', [[6, 0.5], [6, 0.7]])
    const tail = applyBans([short], range(EMPTY_BANS, 'loop.mp4', 8, 12), 20)
    const c = candidates(tail, 20)
    expect(c).toHaveLength(1)
    expect(c[0].key).toBe('loop.mp4#whole')
    expect([c[0].ch.start, c[0].ch.end]).toEqual([0, 8000])
    // Too little left to be worth a clip: not at all.
    expect(candidates(applyBans([short], range(EMPTY_BANS, 'loop.mp4', 1, 11), 20), 20)).toEqual([])
  })
})
