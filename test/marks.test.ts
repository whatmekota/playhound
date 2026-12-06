import type { MarkSource } from '~/lib/marks'
import { describe, expect, it } from 'vitest'
import { collectMarks, leadStart, markId, markRows, markWhen } from '~/lib/marks'

const T = 1_700_000_000_000

const videos: MarkSource[] = [
  { videoName: 'a.mp4', finishEvents: [{ at: 300, ts: T }, { at: 120, ts: T + 5_000 }], edgeEvents: [{ at: 40, ts: T + 1_000 }] },
  { videoName: 'b.mp4', finishEvents: [{ at: 20, ts: T + 2_000 }] },
  // Older data: no edges kept at all.
  { videoName: 'c.mp4', finishEvents: [] },
]

describe('collectMarks', () => {
  it('lists every finish across the library, newest first', () => {
    const marks = collectMarks(videos, 'finish')
    expect(marks.map(m => [m.videoName, m.at])).toEqual([['a.mp4', 120], ['b.mp4', 20], ['a.mp4', 300]])
    expect(marks[0]).toMatchObject({ id: markId('finish', T + 5_000), kind: 'finish', ts: T + 5_000 })
  })

  it('lists edges on their own, and copes with videos that have none', () => {
    expect(collectMarks(videos, 'edge').map(m => [m.videoName, m.at])).toEqual([['a.mp4', 40]])
  })

  it('keeps a mark without a place in the video, with no position', () => {
    const marks = collectMarks([{ videoName: 'a.mp4', finishEvents: [{ ts: T }, { at: null, ts: T + 1 }, { at: Number.NaN, ts: T + 2 }, { at: -3, ts: T + 3 }] }], 'finish')
    expect(marks).toHaveLength(4)
    expect(marks.every(m => m.at === null)).toBe(true)
  })

  it('drops what cannot be dated, and the same mark twice', () => {
    const marks = collectMarks([
      { videoName: 'a.mp4', finishEvents: [{ at: 1, ts: Number.NaN }, { at: 2, ts: T }, { at: 2, ts: T }] },
      null as unknown as MarkSource,
      { videoName: '', finishEvents: [{ at: 3, ts: T + 1 }] },
    ], 'finish')
    expect(marks.map(m => m.at)).toEqual([2])
  })
})

describe('leadStart', () => {
  it('starts the lead before the mark, never before the start of the video', () => {
    expect(leadStart(300, 30)).toBe(270)
    expect(leadStart(20, 30)).toBe(0)
    expect(leadStart(30, 30)).toBe(0)
    expect(leadStart(0, 10)).toBe(0)
  })

  it('has nowhere to start without a position, and ignores a nonsense lead', () => {
    expect(leadStart(null, 30)).toBeNull()
    expect(leadStart(100, -5)).toBe(100)
    expect(leadStart(100, Number.NaN)).toBe(100)
  })
})

describe('markRows', () => {
  const library = new Map([['a.mp4', { name: 'a.mp4' }]])
  const entryOf = (n: string) => library.get(n) ?? null

  it('plays a library video from the lead, and says when the video is gone', () => {
    const rows = markRows(collectMarks(videos, 'finish'), { entryOf, lead: 30 })
    expect(rows.map(r => [r.mark.videoName, r.state, r.startAt])).toEqual([
      ['a.mp4', 'ready', 90],
      ['b.mp4', 'missing', null],
      ['a.mp4', 'ready', 270],
    ])
    expect(rows[1].entry).toBeNull()
  })

  it('plays the video that is loaded even when the library does not have it', () => {
    const rows = markRows(collectMarks(videos, 'finish'), { entryOf, lead: 10, loaded: 'b.mp4' })
    expect(rows[1]).toMatchObject({ state: 'ready', startAt: 10, entry: null })
  })

  it('cannot play a mark without a position, whatever the library has', () => {
    const rows = markRows(collectMarks([{ videoName: 'a.mp4', edgeEvents: [{ at: null, ts: T }] }], 'edge'), { entryOf, lead: 30, loaded: 'a.mp4' })
    expect(rows[0]).toMatchObject({ state: 'no-time', startAt: null })
    expect(rows[0].entry).toEqual({ name: 'a.mp4' })
  })
})

describe('markWhen', () => {
  const now = new Date(2026, 11, 7, 22, 0).getTime()

  it('says today and yesterday, and a date before that', () => {
    expect(markWhen(new Date(2026, 11, 7, 0, 5).getTime(), now)).toMatch(/^Today, /)
    expect(markWhen(new Date(2026, 11, 6, 23, 59).getTime(), now)).toMatch(/^Yesterday, /)
    const older = markWhen(new Date(2026, 10, 30, 12, 0).getTime(), now)
    expect(older).not.toMatch(/Today|Yesterday|2026/)
    expect(markWhen(new Date(2025, 10, 30, 12, 0).getTime(), now)).toMatch(/2025/)
  })
})
